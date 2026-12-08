/* ===== 数据模型：单一事实源（C-lite 架构核心） ===== */
(function (PS) {
  'use strict';

  /* ---- 微型事件总线 ---- */
  var handlers = {};
  PS.bus = {
    on: function (k, f) { (handlers[k] = handlers[k] || []).push(f); },
    emit: function (k, data) { (handlers[k] || []).forEach(function (f) { f(data); }); }
  };

  /* ---- 常量 ---- */
  PS.STORAGE_KEY = 'poster-studio.project.v1';
  /* 多标签页写入仲裁（见 js/app.js 的 writeProject）：
     谁最后写了主存档就在指纹 key 上留一枚标记，写之前先比一次。 */
  PS.WRITE_MARK = 'poster-studio.write-mark';
  PS.CONFLICT_PREFIX = 'poster-studio.conflict-';
  PS.LIMITS = { minSize: 8, maxZoom: 8, minZoom: 0.05, historyDepth: 50 };

  PS.SIZE_PRESETS = [
    { label: '自定义', w: 0, h: 0 },
    { label: '海报', w: 1000, h: 1500 },
    { label: '小程序推送图', w: 520, h: 416 }
  ];

  /* 常用那两项：一台机器上必然在，不需要读本机清单。
     其余族名不再写死——「本机（N）」那一组才是入口，见 js/local-fonts.js */
  PS.FONTS = [
    { label: '苹方', css: 'PingFang SC' },
    { label: '雅黑', css: 'Microsoft YaHei' }
  ];

  /* ---- 本页身份与写入指纹 ---- */
  /* tabId 放 sessionStorage 而不是内存：同一个标签页刷新后身份不变（否则「刷新」
     会被当成另一个标签页，白白报冲突）；新标签页天然拿到不同的一枚。
     sessionStorage 拿不到时退化成本页内存里的一枚——重载后会当成新页，
     那种情况由 bootMark 兜住（见 decideWrite），不会误判成冲突。 */
  var TAB_KEY = 'poster-studio.tab-id';
  var tabCache = null;
  PS.tabId = function () {
    if (tabCache) return tabCache;
    var v = null;
    try { v = sessionStorage.getItem(TAB_KEY); } catch (e) { v = null; }
    if (!v) {
      v = 't' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
      /* 写不进去就算了：本页内稳定就够了，别为了持久化多引一层异常处理 */
      try { sessionStorage.setItem(TAB_KEY, v); } catch (e) {}
    }
    tabCache = v;
    return v;
  };

  PS.readWriteMark = function () {
    try {
      var v = localStorage.getItem(PS.WRITE_MARK);
      return typeof v === 'string' && v ? v : null;
    } catch (e) { return null; }
  };

  var mseq = 0;
  PS.nextMark = function () {
    mseq += 1;
    return PS.tabId() + ':' + mseq;
  };

  /* 写主存档之前问一次：'write' 照常写，'conflict' 这次改动别碰主存档。
     current —— 磁盘上现在的指纹；mine —— 本页上次写的那枚；
     atBoot —— 本页开机时读到的指纹（没有就是 null）。
     纯函数，好测；localStorage 的读写留给调用方，坏了也不算错。 */
  PS.decideWrite = function (current, mine, atBoot) {
    /* 磁盘没指纹（老用户的存档、或指纹 key 被清掉）：算本页首次写，正常写并补上 */
    if (typeof current !== 'string' || !current) return 'write';
    /* 就是本页写的：接着写 */
    if (current === mine) return 'write';
    /* 本页开机之后磁盘没动过：那是上个（已经关掉的）标签页留的指纹，
       接管它。少了这一条，「关页隔一天再打开」这种最常见的路径会被判成冲突。 */
    if (atBoot && current === atBoot) return 'write';
    return 'conflict';
  };

  /* ---- 状态 ---- */
  function defaultState() {
    return {
      version: 1,
      canvas: { width: 1000, height: 1500, background: '#FFFFFF' },
      elements: []
    };
  }
  PS.state = defaultState();
  PS.newState = function () { PS.state = defaultState(); };

  PS.sel = null;    /* 单选时的元素 id（多选/未选为 null；视图态，不进序列化） */
  PS.selIds = [];   /* 选中元素 id 集合（视图态，不进序列化） */
  PS.selected = function () {
    return PS.selIds.map(PS.byId).filter(Boolean);
  };

  /* ---- 元素工厂 ---- */
  var seq = 0;
  function uid() { seq += 1; return 'el' + Date.now().toString(36) + '_' + seq; }
  PS.newId = uid;

  /* 图片字节本体的 key（见 js/blobs.js）：同一份数据在历史快照里只存一次，
     内容一变就换新 key，绝不复用旧 key（否则缓存/模板里的旧图会被悄悄替换） */
  var bseq = 0;
  function blobId() { bseq += 1; return 'b' + Date.now().toString(36) + '_' + bseq; }
  PS.newBlobId = blobId;

  /* 插入落点：先试画布正中，压着已有元素就一格一格朝右下让开。
     落点固定在同一处的话，连插两个就叠成一坨，用户分不清「第二下到底生效没有」。
     调用方自己给了 x/y 的一律不抢（拖拽落点、粘贴副本、模板套用、存档恢复）。 */
  PS.insertSpot = function (w, h, at) {
    var c = PS.state.canvas;
    /* at：拖放松手那一点（画布坐标），元素中心对准它；不给就画布正中 */
    var x = Math.round((at ? at.x : c.width / 2) - w / 2);
    var y = Math.round((at ? at.y : c.height / 2) - h / 2);
    for (var i = 0; i < 10 && overlapsAny(x, y, w, h); i++) { x += 32; y += 32; }
    return { x: x, y: y };
  };

  function overlapsAny(x, y, w, h) {
    return PS.state.elements.some(function (o) {
      return x < o.x + o.w && o.x < x + w && y < o.y + o.h && o.y < y + h;
    });
  }

  function autoPlace(el, props) {
    if (props && (props.x != null || props.y != null)) return el;
    var s = PS.insertSpot(el.w, el.h);
    el.x = s.x; el.y = s.y;
    return el;
  }

  PS.makeRect = function (props) {
    var c = PS.state.canvas;
    var w = 320, h = 200;
    var el = {
      id: uid(), type: 'rect',
      x: Math.round(c.width / 2 - w / 2), y: Math.round(c.height / 2 - h / 2),
      w: w, h: h, rotation: 0, opacity: 1,
      fill: '#DCE6FF',
      stroke: { on: false, color: '#2F6BFF', width: 2 },
      radius: 12,
      shadow: { on: false, color: '#000000', opacity: 0.25, blur: 16, x: 0, y: 6 }
    };
    Object.assign(el, props || {});
    return autoPlace(el, props);
  };

  PS.makeText = function (props) {
    var c = PS.state.canvas;
    var w = 400;
    var el = {
      id: uid(), type: 'text',
      x: Math.round(c.width / 2 - w / 2), y: Math.round(c.height / 2 - 40),
      w: w, h: 50, rotation: 0, opacity: 1,
      html: '输入文字',
      style: {
        font: 'PingFang SC', size: 36, color: '#333333',
        bold: false, italic: false, underline: false, strike: false,
        align: 'left', lineH: 1.4, letterSp: 0
      },
      shadow: { on: false, color: '#000000', opacity: 0.25, blur: 8, x: 0, y: 3 }
    };
    Object.assign(el, props || {});
    return autoPlace(el, props);
  };

  PS.makeImage = function (props) {
    var c = PS.state.canvas;
    var el = {
      id: uid(), type: 'image',
      x: Math.round(c.width / 2 - 150), y: Math.round(c.height / 2 - 100),
      w: 300, h: 200, rotation: 0, opacity: 1,
      src: '', srcId: blobId(), imgW: 1, imgH: 1,
      crop: null, /* 裁剪窗（原图像素）；null 时初始化为全图 */
      stroke: { on: false, color: '#FFFFFF', width: 4 },
      radius: 0,
      shadow: { on: false, color: '#000000', opacity: 0.25, blur: 16, x: 0, y: 6 }
    };
    Object.assign(el, props || {});
    if (!el.crop) el.crop = { x: 0, y: 0, w: el.imgW, h: el.imgH };
    return autoPlace(el, props);
  };

  /* 换图片字节体的唯一入口：内容变了就换 srcId，让旧快照/旧模板继续指向旧图 */
  PS.setSrc = function (el, src) {
    el.src = src;
    el.srcId = blobId();
    return el;
  };

  /* ---- 元素集合操作 ---- */
  PS.add = function (el) { PS.state.elements.push(el); return el; };
  PS.byId = function (id) {
    for (var i = 0; i < PS.state.elements.length; i++)
      if (PS.state.elements[i].id === id) return PS.state.elements[i];
    return null;
  };
  PS.remove = function (id) {
    var a = PS.state.elements, i = a.findIndex(function (e) { return e.id === id; });
    if (i >= 0) a.splice(i, 1);
  };
  PS.reorder = function (id, dir) {
    var a = PS.state.elements, i = a.findIndex(function (e) { return e.id === id; });
    if (i < 0) return;
    var el = a.splice(i, 1)[0];
    if (dir === 'front') a.push(el);
    else if (dir === 'back') a.unshift(el);
    else if (dir === 'up') a.splice(Math.min(i + 1, a.length), 0, el);
    else if (dir === 'down') a.splice(Math.max(i - 1, 0), 0, el);
  };
  /* 单元素层级动作的完整一步：属性面板四个按钮与右键菜单共用，
     少写一句 renderAll 就会出现「数据变了画面没变」 */
  PS.moveLayer = function (id, dir) {
    PS.reorder(id, dir);
    PS.view.renderAll();
    PS.history.commit();
  };

  /* 整组层级调整：保持选中元素之间的相对顺序（数组序=自下而上） */
  PS.reorderMany = function (ids, dir) {
    var a = PS.state.elements;
    var isSel = function (e) { return ids.indexOf(e.id) >= 0; };
    var sel = a.filter(isSel);
    if (!sel.length) return;
    if (dir === 'front') {
      sel.forEach(function (e) { a.splice(a.indexOf(e), 1); a.push(e); });
    } else if (dir === 'back') {
      sel.slice().reverse().forEach(function (e) { a.splice(a.indexOf(e), 1); a.unshift(e); });
    } else if (dir === 'up') {
      sel.slice().reverse().forEach(function (e) {
        var i = a.indexOf(e), j = i + 1;
        while (j < a.length && isSel(a[j])) j++;
        if (j < a.length) { a.splice(i, 1); a.splice(j, 0, e); }
      });
    } else if (dir === 'down') {
      sel.forEach(function (e) {
        var i = a.indexOf(e), j = i - 1;
        while (j >= 0 && isSel(a[j])) j--;
        if (j >= 0) { a.splice(i, 1); a.splice(j, 0, e); }
      });
    }
  };
  PS.others = function (id) {
    return PS.state.elements.filter(function (e) { return e.id !== id; });
  };
  PS.dup = function (id) {
    var el = PS.byId(id);
    if (!el) return null;
    var copy = JSON.parse(JSON.stringify(el));
    copy.id = uid();
    delete copy.g;      /* 单件复制出来是独立元素，不跟着原组走 */
    delete copy.tpl;    /* 副本不带模板印记，它不该写回原模板（见 templates.js 的 tagTpl） */
    copy.x += 20; copy.y += 20;
    PS.add(copy);
    return copy;
  };

  /* ---- 编组：元素上的可选 g 字段（组 id），模型仍是扁平数组 ----
     点选任一成员即整组选中，移动/层级/删除/撤销全部复用多选通道；
     不做嵌套，也不引入 group 容器对象。 */
  function gid() { seq += 1; return 'g' + Date.now().toString(36) + '_' + seq; }
  PS.newGroupId = gid;

  PS.idsOfGroup = function (g) {
    return PS.state.elements.filter(function (e) { return e.g === g; })
      .map(function (e) { return e.id; });
  };

  /* 全选：⌘A 与画布空白处右键菜单共用这一处判据 */
  PS.selectAll = function () {
    PS.setSelection(PS.state.elements.map(function (e) { return e.id; }));
  };

  /* 把 id 集合按组撑满：只要有一个成员在组里，整组成员都进来（保持层级序） */
  PS.expandGroups = function (ids) {
    var want = {}, out = [];
    ids.forEach(function (id) {
      var e = PS.byId(id);
      if (!e) return;
      want[id] = 1;
      if (e.g) PS.idsOfGroup(e.g).forEach(function (m) { want[m] = 1; });
    });
    PS.state.elements.forEach(function (e) { if (want[e.id]) out.push(e.id); });
    return out;
  };

  /* 复制/套模板产生的副本必须换新的组 id，否则两份副本会互相连着选 */
  PS.regroupCopies = function (els) {
    var map = {};
    els.forEach(function (e) {
      if (!e.g) return;
      if (!map[e.g]) map[e.g] = gid();
      e.g = map[e.g];
    });
    return els;
  };

  PS.group = function () {
    var els = PS.selected();
    if (els.length < 2) return false;
    var g = gid();
    els.forEach(function (e) { e.g = g; });
    PS.history.commit();
    PS.bus.emit('inspector-refresh');
    return true;
  };

  PS.ungroup = function () {
    var els = PS.selected();
    if (!els.length) return false;
    els.forEach(function (e) { delete e.g; });
    PS.history.commit();
    PS.bus.emit('inspector-refresh');
    return true;
  };

  /* 选中元素所属的组数（0=没编组，1 且成员全在选中里=已是一个完整组） */
  PS.selGroupInfo = function () {
    var els = PS.selected();
    var gs = {};
    els.forEach(function (e) { if (e.g) gs[e.g] = (gs[e.g] || 0) + 1; });
    var keys = Object.keys(gs);
    return {
      count: keys.length,
      id: keys[0] || null,
      whole: keys.length === 1 && gs[keys[0]] === els.length &&
        PS.idsOfGroup(keys[0]).length === els.length
    };
  };

  /* ---- 序列化 / 反序列化 ----
     serialize()         —— 图片全部内联：导出存档用，文件自包含、能在别的机器打开
     serializeCompact()  —— 图片换成 {"$b":srcId} 引用：历史快照与 localStorage 用
     两者产出都能被 load() 读回（引用式必须靠图片池解析，内联式不依赖） */
  PS.serialize = function () { return JSON.stringify(PS.state); };

  /* 「引用这次没解析出来」的图片：src 是空的，但 srcId 还在，本体躺在 IndexedDB 里。
     这种元素写成空串等于亲手把指针抹掉（下次开页就真找不回来了），保留 {"$b":srcId}。 */
  function unresolvedRef(el) {
    if (!el || el.type !== 'image' || el.src || !el.srcId) return null;
    return Object.assign({}, el, { src: { $b: el.srcId } });
  }

  /* 元素数组 → 引用式副本（同时把字节本体交给图片池）。不改原对象。 */
  PS.refsOf = function (els) {
    return els.map(function (el) {
      if (el.type !== 'image' || !PS.blobs.refable(el.src)) return unresolvedRef(el) || el;
      var id = el.srcId || (el.srcId = PS.newBlobId());
      PS.blobs.put(id, el.src);
      return Object.assign({}, el, { src: { $b: id } });
    });
  };

  function inlineWithRefs(s) {
    var out = Object.assign({}, s);
    out.elements = (s.elements || []).map(function (el) { return unresolvedRef(el) || el; });
    return JSON.stringify(out);
  }

  /* 引用式副本 → 内联（就地改元素）。返回图片池里还没有的 srcId 列表。
     取不到时 el.src 要置成空串（渲染/导出都要字符串），引用对象就此被覆盖掉，
     所以哪些元素在等哪张图必须另记一份，否则 prefetch 回来再跑一遍本函数也补不回来。 */
  var unresolved = [];
  PS.fillRefs = function (els) {
    var missing = [];
    unresolved = [];
    els.forEach(function (el) {
      if (!el || el.type !== 'image') return;
      var ref = typeof el.src === 'object' && el.src ? el.src : null;
      var id = ref && ref.$b ? ref.$b
        : (!el.src && el.srcId ? el.srcId : null);
      /* 第二个分支救的是老存档：src 曾被置空写进过 localStorage */
      if (!id) return;
      var data = PS.blobs.get(id);
      if (data === null) {
        missing.push(id);
        unresolved.push([el, id]);
        el.src = '';
        return;
      }
      el.src = data;
      el.srcId = id;
    });
    return missing;
  };

  /* prefetch 完成后补上面没取到的引用，返回仍然缺图的数量 */  PS.resolveRefs = function () {
    var lost = 0;
    unresolved.forEach(function (p) {
      var data = PS.blobs.get(p[1]);
      if (data === null) { lost += 1; return; }
      p[0].src = data;
      p[0].srcId = p[1];
    });
    unresolved = [];
    return lost;
  };

  /* 画布上「本该有图却是空的」元素数：图片池打不开时给用户提示用 */
  PS.lostImages = function () {
    return (PS.state.elements || []).filter(function (el) { return el.type === 'image' && !el.src; }).length;
  };

  /* 图片池回收（GC）用：所有「以后还可能被解析出来」的 srcId。
     漏算一个就是丢图，所以宁可算多也不算少：
     画布元素 + 撤销/重做栈的每一份快照 + 自动存档 + 模板（localStorage 与内存两份都算）
     + 冲突副本（poster-studio.conflict-*）。 */
  PS.liveBlobIds = function () {
    var set = {};
    (PS.state.elements || []).forEach(function (el) {
      if (el.srcId) set[el.srcId] = 1;
      if (el.src && typeof el.src === 'object' && el.src.$b) set[el.src.$b] = 1;
    });
    function scan(text) {
      if (!text) return;
      var re = /"\$b":"([^"]+)"/g, m;
      while ((m = re.exec(text))) set[m[1]] = 1;
    }
    if (PS.history && PS.history.snapshotText) scan(PS.history.snapshotText());
    try { scan(localStorage.getItem(PS.STORAGE_KEY)); } catch (e) {}
    try { scan(localStorage.getItem(PS.TPL_STORAGE_KEY)); } catch (e) {}
    /* 冲突副本里躺着的是「另一个标签页没处写」的改动：漏扫等于把它救回来的图
       再丢一次（7 天后当孤儿回收）。按前缀扫全部副本，不只扫本页的——
       本页关掉之后那份副本没人再写，但里面的引用还得活着等人来取。 */
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(PS.CONFLICT_PREFIX) === 0) scan(localStorage.getItem(k));
      }
    } catch (e) {}
    if (PS.tpl && PS.tpl.liveIds) {
      PS.tpl.liveIds().forEach(function (id) { set[id] = 1; });
    }
    return set;
  };

  function compactOf(s) {
    var out = Object.assign({}, s);
    out.elements = PS.refsOf(s.elements || []);
    return JSON.stringify(out);
  }

  PS.serializeCompact = function () {
    /* 图片池没落成持久存储时不能写引用：那种引用重启后解析不出来，等于丢图。
       唯一例外是上面那种「本来就有引用、只是这次读不出来」的元素——
       字节已经在 IndexedDB 里，留着引用比写空串强。 */
    if (!PS.blobs.durable()) return inlineWithRefs(PS.state);
    return compactOf(PS.state);
  };

  /* json 可以是内联式或引用式；cb 在图片全部就位后调用（没有缺失时是同步调用） */
  PS.load = function (json, cb) {
    var s;
    try { s = JSON.parse(json); }
    catch (e) { console.warn('load failed:', e); if (cb) cb(false); return false; }
    if (!s || !s.canvas || !Array.isArray(s.elements)) {
      console.warn('load failed: bad shape');
      if (cb) cb(false);
      return false;
    }
    var missing = PS.fillRefs(s.elements);
    PS.state = s;
    /* 矢量形状的 src 是派生数据，旧存档里那份可能是改生成规则之前留下的，补一次 */
    if (PS.shape && PS.shape.syncAll) PS.shape.syncAll();
    if (!missing.length) { if (cb) cb(true); return true; }
    if (!PS.blobs.durable()) {
      /* 图片池没打开，引用一定解析不出来。这里不吭声的话，用户看到的是
         画布上一块空白 + 顶上写着「已自动保存」，完全没线索往存储上想。 */
      console.warn('[海报工坊] 图片池（IndexedDB）打不开，' + missing.length +
        ' 张图片这次显示为空（存档里的引用保留着，存储恢复后会自己回来）');
      if (cb) cb(true);
      return true;
    }
    PS.blobs.prefetch(missing, function () {
      var lost = PS.resolveRefs();
      if (lost) console.warn('[海报工坊] ' + lost + ' 张图片的本体不在图片池里，画布上会显示为空图');
      if (cb) cb(true);
    });
    return true;
  };

  /* 元素数组（模板记录用）：先就地解析，缺失的从图片池补齐后再回调 */
  PS.loadEls = function (els, cb) {
    var missing = PS.fillRefs(els);
    if (!missing.length) { cb(); return; }
    PS.blobs.prefetch(missing, function () { PS.resolveRefs(); cb(); });
  };

  /* ---- 几何工具 ---- */
  PS.geom = {
    center: function (el) { return { x: el.x + el.w / 2, y: el.y + el.h / 2 }; },
    rad: function (deg) { return deg * Math.PI / 180; },
    /* 局部单位轴（元素自身 x/y 方向）旋转到世界坐标 */
    axes: function (deg) {
      var t = PS.geom.rad(deg);
      return { u: { x: Math.cos(t), y: Math.sin(t) }, v: { x: -Math.sin(t), y: Math.cos(t) } };
    },
    clamp: function (v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  };
})(window.PS = window.PS || {});
