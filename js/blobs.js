/* ===== 图片数据池：把图片字节从「历史快照 + localStorage」里挪出来 =====
   规则：内存中 el.src 始终是完整 dataURL（渲染、导出、像素编辑路径完全不变），
   只有在写历史快照和 localStorage 时把长 dataURL 换成 {"$b":srcId} 引用，
   字节本体按 srcId 存在 IndexedDB（内存留一份 LRU 缓存）。

   带来两个结果：
   1) 一张图在整个会话的 50 层快照里只有一份字节（旧做法是每层各存一份全量副本）；
   2) localStorage 只存结构，容量不再是天花板。
   IndexedDB 打不开时（部分浏览器禁 file:// 用 IDB）PS.blobs.durable() 为 false，
   调用方自动退回内联序列化，绝不写出无法解析的引用。 */
(function (PS) {
  'use strict';

  var DB_NAME = 'poster-studio', STORE = 'blobs', DB_VERSION = 1;
  var db = null, dbBroken = false, pendingWrites = 0, opening = null;
  var cache = new Map();          /* srcId -> dataURL；Map 迭代序即插入序，用作淘汰顺序 */
  var cacheBytes = 0;
  var MAX_CACHE = 64 * 1024 * 1024;
  var failed = [];                /* 写盘失败过、还没补上的 srcId */

  /* 短于这个长度的 dataURL（形状/素材生成的内联 SVG）不值得进池，直接内联 */
  var MIN_INLINE = 4096;
  PS.BLOB_MIN_INLINE = MIN_INLINE;

  /* 多个模块都要等池子打开，回调排队，只建一次连接 */
  function open(cb) {
    if (db || dbBroken) { cb(!dbBroken); return; }
    if (opening) { opening.push(cb); return; }
    opening = [cb];
    function ready(ok) {
      dbBroken = !ok;
      var list = opening; opening = null;
      list.forEach(function (f) { f(ok); });
    }
    var req;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); }
    catch (e) { ready(false); return; }
    req.onupgradeneeded = function () {
      var d = req.result;
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = function () { db = req.result; ready(true); };
    req.onerror = function () {
      console.warn('[海报工坊] 图片池不可用，改用内联存储（体积受限，但不会丢图）:', req.error);
      ready(false);
    };
    req.onblocked = function () { ready(false); };
  }
  PS.blobsOpen = open;

  function store(mode) {
    return db.transaction(STORE, mode).objectStore(STORE);
  }

  /* 事务 oncomplete 才算落盘：put 请求成功但事务最后回滚的话，字节其实没存进去，
     这时如果按请求返回就减计数，flush 会提前写引用、引用指向空本体。
     pending 也只在这里归零，保证 flush 等的是「事务完成」。 */
  function write(id, data) {
    if (!db) return;
    pendingWrites += 1;
    var tx;
    try { tx = db.transaction(STORE, 'readwrite'); }
    catch (e) { pendingWrites -= 1; markFailed(id); console.warn('图片写入失败:', e); return; }
    tx.oncomplete = function () { pendingWrites -= 1; clearFailed(id); };
    tx.onabort = function () {
      pendingWrites -= 1;
      markFailed(id);
      console.warn('[海报工坊] 图片写入事务被回滚:', id);
    };
    try { tx.objectStore(STORE).put({ id: id, data: data }); }
    catch (e) { /* onabort 会接手善后，这里不能重复减计数 */ }
  }

  /* 写失败过的图必须允许重写：put 的缓存判重只看「内存里有没有这份字节」，
     而回滚只把事务弄丢、内存缓存还留着 —— 于是后面每次序列化都被判成空转，
     引用一直指向空本体，重开就是静默丢一张图（界面上还写着「已自动保存」）。
     不设重试封顶：自动保存本来就是「用户改了一笔才写一次」，欠着的图顺手补一遍，
     成本受编辑频率限制；而封顶会在几秒钟内把次数烧光，配额只是抖一下的场合反而永远补不上。 */
  function markFailed(id) {
    if (failed.indexOf(id) < 0) failed.push(id);
    if (PS.bus) PS.bus.emit('blob-write-failed');   /* 让上层再排一次存档，重试的机会在下次序列化里 */
  }
  function clearFailed(id) {
    var at = failed.indexOf(id);
    if (at < 0) return;
    failed.splice(at, 1);
    /* 补写成功了也要重落一盘：否则状态条会停在警告上，而下一次保存本来就是
       带引用的那次，用户看到的最后一句话是错的。只在「曾经失败、这次成功」时发，
       正常写入不发，所以不会来回滚。 */
    if (PS.bus) PS.bus.emit('blob-write-recovered');
  }
  function owedRetry(id) { return failed.indexOf(id) >= 0; }

  /* 缓存字节超上限时按最早插入的顺序淘汰；当前画布里在用的图不淘汰，
     避免拖一次滑块就把正显示的图片赶出缓存 */
  function trim() {
    if (cacheBytes <= MAX_CACHE) return;
    var live = {};
    (PS.state.elements || []).forEach(function (el) { if (el.srcId) live[el.srcId] = 1; });
    var it = cache.keys();
    for (var k = it.next(); !k.done; k = it.next()) {
      if (cacheBytes <= MAX_CACHE) break;
      var id = k.value;
      if (live[id]) continue;
      drop(id);
    }
  }
  function drop(id) {
    var v = cache.get(id);
    if (v === undefined) return;
    cacheBytes -= v.length;
    cache.delete(id);
  }

  /* ---- 孤儿回收 ----
     删掉的图片、改过像素的上一版、被替换的模板图，字节会留在池子里没人引用。
     两个条件同时满足才删：
       1) 不在「还可能被解析出来的引用」集合里（由 PS.liveBlobIds() 给出）；
       2) 出生时间距今超过 GC_AGE —— srcId 本身就带着生成时刻（b<时间戳36>_<序号>），
          不用另存 mtime。留这段余量是给另一个标签页、以及刚导入还没落盘的存档。 */
  var GC_AGE = 7 * 24 * 3600 * 1000;
  var GC_EVERY = 24 * 3600 * 1000;
  var GC_AT = 'poster-studio.blobs.lastGc';

  function bornAt(id) {
    var m = /^b([0-9a-z]+)_/i.exec(id || '');
    if (!m) return Infinity;              /* 认不出出生时间的 key 一律不碰 */
    var t = parseInt(m[1], 36);
    return isNaN(t) ? Infinity : t;
  }

  function remember(id, data) {
    if (!cache.has(id)) cacheBytes += data.length;
    else cacheBytes += data.length - cache.get(id).length;
    cache.set(id, data);
    trim();
  }

  PS.blobs = {
    /* dataURL 是否值得走引用（短内联 SVG 不进池） */
    refable: function (src) {
      return typeof src === 'string' && src.length > MIN_INLINE && src.indexOf('data:') === 0;
    },

    put: function (id, data) {
      /* 已经在缓存里且字节还是同一份（引用字符串相等）通常是空转：
         每次序列化都会把画布上的图重新 put 一遍，没有这道判断就一直重写几 MB。
         唯一例外是这条曾经写失败过（见 markFailed），那必须重写。 */
      if (cache.get(id) === data && !owedRetry(id)) return;
      remember(id, data);
      if (db) write(id, data);
    },

    /* 从 IndexedDB 读出来的字节只进缓存、不再写回去 */
    adopt: function (id, data) {
      if (cache.get(id) === data) return;
      remember(id, data);
    },

    get: function (id) {
      var v = cache.get(id);
      if (v !== undefined) {           /* 命中后移到队尾，让常用图片留在缓存里 */
        cache.delete(id); cache.set(id, v);
      }
      return v === undefined ? null : v;
    },

    /* 批量取缺失的字节本体（内存没有再查 IndexedDB）；全部就绪后回调 */
    prefetch: function (ids, cb) {
      var need = [];
      ids.forEach(function (id) { if (!cache.has(id) && db) need.push(id); });
      if (!need.length || !db) { cb(); return; }
      var tx = store('readonly');
      var done = 0, waiting = need.length;
      need.forEach(function (id) {
        var req = tx.get(id);
        req.onsuccess = function () {
          if (req.result) PS.blobs.adopt(id, req.result.data);
          if (++done === waiting) { cb(); return; }
        };
        req.onerror = function () { if (++done === waiting) cb(); };
      });
    },

    /* 等所有图片落盘完成再写 localStorage：防止引用已写、本体还没写就关了标签页 */
    flush: function (cb) {
      if (!db || !pendingWrites) { cb(); return; }
      var since = Date.now();
      var iv = setInterval(function () {
        if (!pendingWrites || Date.now() - since > 3000) { clearInterval(iv); cb(); }
      }, 30);
    },

    /* false 时调用方必须退回内联序列化，否则引用无法解析 */
    durable: function () { return !!db && !dbBroken; },

    /* 有图片还在写盘：此时写引用不安全（页面被杀 => 引用指向空本体） */
    hasPending: function () { return pendingWrites > 0; },

    /* 写失败过、还没补上的引用：存档写着 {"$b":id} 但本体不在盘上，重开就是丢图。
       调用方（状态条）要把这个数量说出来，别继续显示「已自动保存」。 */
    failedIds: function () { return failed.slice(); },

    /* 开发期体检：池子里存了多少图、多少字节，还有多少写入在途 */
    stats: function () {
      return { count: cache.size, bytes: cacheBytes, pending: pendingWrites,
        durable: PS.blobs.durable(), failed: failed.length };
    },

    clear: function (cb) {
      cache.clear(); cacheBytes = 0;
      failed.length = 0;
      if (!db) { cb(); return; }
      var req = store('readwrite').clear();
      req.onsuccess = req.onerror = function () { cb(); };
    },

    /* 24 小时内只跑一次，扫描本身要遍历整个池子 */
    gcDue: function () {
      var last = 0;
      try { last = parseInt(localStorage.getItem(GC_AT) || '0', 10) || 0; } catch (e) { return false; }
      return Date.now() - last > GC_EVERY;
    },
    markGc: function () {
      try { localStorage.setItem(GC_AT, String(Date.now())); } catch (e) {}
    },

    /* liveIds 是 {srcId: 1} 的表；回调给出回收统计，池子不可用时回调 null */
    gc: function (liveIds, cb) {
      cb = cb || function () {};
      if (!db || !liveIds) { cb(null); return; }
      var cutoff = Date.now() - GC_AGE;
      var orphans = [], bytes = 0, checked = 0;
      var req = store('readonly').openCursor();
      req.onerror = function () { cb(null); };
      req.onsuccess = function () {
        var cur = req.result;
        if (cur) {
          var v = cur.value || {};
          checked += 1;
          if (!liveIds[v.id] && bornAt(v.id) < cutoff) {
            orphans.push(v.id);
            bytes += (v.data || '').length;
          }
          cur.continue();
          return;
        }
        sweep();
      };

      function sweep() {
        if (!orphans.length) { cb({ checked: checked, removed: 0, bytes: 0 }); return; }
        var tx = store('readwrite');
        var left = orphans.length, removed = 0;
        function fin() {
          if (--left > 0) return;
          cb({ checked: checked, removed: removed, bytes: bytes });
        }
        orphans.forEach(function (id) {
          drop(id);                       /* 内存缓存一起清，否则下次 get 又拿到旧的 */
          var r = tx['delete'](id);
          r.onsuccess = function () { removed += 1; fin(); };
          r.onerror = fin;
        });
      }
    }
  };
})(window.PS = window.PS || {});
