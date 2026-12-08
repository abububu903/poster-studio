/* ===== 启动：装配 + 自动保存（结构进 localStorage，图片进 IndexedDB） ===== */
(function (PS) {
  'use strict';

  var saveTimer = null;

  /* ---- 多标签页写入仲裁（决定逻辑是纯函数 PS.decideWrite，这里只管落盘） ---- */
  var lastMark = null;                        /* 本页上次写主存档时留的指纹 */
  var bootMark = PS.readWriteMark();          /* 本页开机那一刻磁盘上的指纹 */
  var conflictTold = false;

  /* 状态条现在是纯告警位：平时的「已自动保存」不再占顶栏，所以有字才显示、没字就收起
     （空 span 也会撑出 min-width 和一条分隔线的间距）。 */
  function indicator(text) {
    var ind = document.getElementById('save-indicator');
    if (!ind) return;
    ind.textContent = text || '';
    ind.hidden = !text;
  }

  function copyKey() { return PS.CONFLICT_PREFIX + PS.tabId(); }

  /* 本页自己的副本：一旦本页重新拿下主存档（对方的改动不再压着它），这份副本就是
     冗余的了。留着不只占容量，还会让图片池回收把里面的引用当成还有人用（见 PS.liveBlobIds）。
     开局读一次就够了，之后靠这个标志，正常保存路径上不额外碰 localStorage。 */
  var ownCopyWritten = false;
  try { ownCopyWritten = !!localStorage.getItem(copyKey()); } catch (e) { ownCopyWritten = false; }

  function dropOwnCopy() {
    if (!ownCopyWritten) return;
    ownCopyWritten = false;
    try { localStorage.removeItem(copyKey()); }
    catch (e) { console.warn('[海报工坊] 冲突副本没清掉（不影响存档本身）:', e); }
  }

  function noteConflict() {
    indicator('另一个标签页也在改：本页改动已另存副本');
    if (conflictTold) return;
    conflictTold = true;
    console.warn('[海报工坊] 检测到另一个标签页同时在写主存档，本页改动改写进 ' + copyKey());
    PS.view.hud('这个项目在另一个标签页里也开着，接着写会把那边的改动整包弄丢。' +
      '本页的改动已另存为副本（没有覆盖对方）：想用这一版就导出 JSON 存成文件，' +
      '或者关掉另一个标签页后重开本页', window.innerWidth / 2, window.innerHeight / 2);
  }

  /* 落一盘存档。ways 是写法（图片可能还在往 IndexedDB 写，那种时候只有内联式自包含），
     写主存档才占指纹；写冲突副本故意不占——抢过来会把另一个标签页挤成冲突，两边一起停更。
     每种写法各自试、各自报，全失败返回 null（不能静默：用户看到的必须是失败而不是「已保存」）。 */
  function putArchive(key, ways) {
    var main = key === PS.STORAGE_KEY;
    var mark = PS.nextMark();
    for (var i = 0; i < ways.length; i++) {
      var text = ways[i] === 'inline' ? PS.serialize() : PS.serializeCompact();
      try {
        /* 先占指纹再写存档：反过来（存档写失败、磁盘留着别人的指纹）
           会让本页下一次写把自己判成冲突，改动再也进不了主存档。 */
        if (main) { localStorage.setItem(PS.WRITE_MARK, mark); lastMark = mark; }
        localStorage.setItem(key, text);
        if (main) dropOwnCopy();      /* 这页的内容已经在大存档里，副本就没用了 */
        else ownCopyWritten = true;
        return text;
      } catch (e) {
        console.warn('[海报工坊] ' + (main ? '主存档' : '冲突副本') + '按' +
          (ways[i] === 'inline' ? '内联' : '引用') + '式没写进去（' +
          Math.round(text.length / 1024) + ' KB）:', e);
      }
    }
    return null;
  }

  /* 本页该不该写主存档？另一个标签页在写就改写副本（见 PS.decideWrite 的判定表） */
  function writeProject() {
    if (PS.decideWrite(PS.readWriteMark(), lastMark, bootMark) === 'conflict') {
      if (putArchive(copyKey(), ['refs']) === null) indicator('冲突副本写不下(容量?)');
      else noteConflict();
      return;
    }
    if (putArchive(PS.STORAGE_KEY, ['refs']) === null) {
      indicator('自动保存失败(容量?)');
      return;
    }
    /* 结构写进去了，不代表图片也写进去了：写失败的图会以 {"$b":id} 的形式留在存档里，
       重开就是一张空白图。顶栏平时是空的，就靠这一个位置说话，这种时候必须说。
       只数画布上这些图：模板/素材库的字节没写进去最多是面板里那张预览空白，
       跟「你的海报丢图」不是一回事，别混在一个数字里吓用户。 */
    var onCanvas = {};
    (PS.state.elements || []).forEach(function (el) { if (el.srcId) onCanvas[el.srcId] = 1; });
    var owed = PS.blobs.failedIds().filter(function (id) { return !!onCanvas[id]; }).length;
    if (owed) {
      indicator('有 ' + owed + ' 张图片没能存进本地：先「导出 JSON」存成文件，否则重开会丢图');
      return;
    }
    indicator('');
  }

  /* 就地编辑模式（文字编辑 / 像素 / 裁剪）的共同点：状态记在某个具体元素上。
     整包换掉画布（新建、打开存档、撤销换态）之前不收尾，那份状态就挂在已销毁的元素上，
     而 keyboard.js 每种模式都提前 return 只留 Enter/Esc——Delete、⌘Z、⌘C、⌘V 会全灭，
     看起来就像软件卡住了。不做成 abort 也不回写模型：此刻模型马上就要被替换。 */
  PS.closeModes = function () {
    if (PS.text && PS.text.editingId()) PS.text.abort();
    if (PS.crop && PS.crop.isActive()) PS.crop.cancel();
    if (PS.pixel && PS.pixel.isActive()) PS.pixel.cancel();
  };

  /* 三种就地编辑是否进行中。属性面板顶部那排删除/复制/编组用它收起来
     （判据留在这一处，别在 panels/commands 各抄一份） */
  PS.inPlaceMode = function () {
    return !!(PS.text && PS.text.editingId()) ||
      !!(PS.crop && PS.crop.isActive()) ||
      !!(PS.pixel && PS.pixel.isActive());
  };

  /* 打开存档 / 新建项目：用户是明确要换掉整包内容的（顶栏确认文案也这么承诺），
     所以这里跳过冲突判定直接接管，并且立刻落盘——不然空画布要等到下次编辑才写，
     中间关页的话重开还是老项目。 */
  PS.claimAndSave = function () {
    lastMark = PS.readWriteMark();
    bootMark = null;
    writeProject();
  };

  /* 图片可能还在写盘，等它写完再落引用，否则重启后引用解析不出本体 */
  function scheduleAutosave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { PS.blobs.flush(writeProject); }, 400);
  }

  function tryRestore(done) {
    var raw = null;
    try { raw = localStorage.getItem(PS.STORAGE_KEY); } catch (e) { raw = null; }
    if (!raw) { done(false); return; }
    PS.load(raw, function (ok) {
      if (ok) console.log('[海报工坊] 已恢复上次工作，元素数:', PS.state.elements.length);
      done(ok);
    });
  }

  /* 每天一次回收孤儿图片：删掉的图、改过像素的上一版都会留下没人引用的字节。
     等启动稳定、图片也没在写盘时再做，别和首屏抢资源。 */
  function maybeGc() {
    if (!PS.blobs.durable() || !PS.blobs.gcDue()) return;
    if (PS.blobs.hasPending()) { setTimeout(maybeGc, 5000); return; }
    PS.blobs.markGc();
    PS.blobs.gc(PS.liveBlobIds(), function (r) {
      if (!r || !r.removed) return;
      console.log('[海报工坊] 图片池回收 ' + r.removed + ' 张 / ' +
        Math.round(r.bytes / 1024) + ' KB（扫描 ' + r.checked + ' 条）');
    });
  }

  function boot() {
    PS.view.init();
    PS.interaction.init();
    /* 图片池必须先打开：tryRestore 里的引用解析依赖它 */
    PS.blobsOpen(function () {
      tryRestore(function () {
        PS.panels.init();
        PS.view.renderAll();
        PS.view.fitZoom();
        PS.history.reset();
        if (PS.image.healImages()) scheduleAutosave();   /* 图片数据体检：修正后落盘 */
        /* 图片没读出来必须说清楚原因：画布上一块空白，状态条又是空的（它只在出问题时说话），
           任何人都会以为是自己把图弄丢了。不自动消失，第一次画布操作会清掉它。 */
        var lost = PS.lostImages();
        if (lost) PS.view.hud('有 ' + lost + ' 张图片没显示出来：本站的本地存储被浏览器挡住了（无痕模式常见）。' +
          '存档里的图片引用还留着，换普通窗口重开就会恢复', window.innerWidth / 2, window.innerHeight / 2);
        setTimeout(maybeGc, 3000);
      });
    });

    PS.bus.on('committed', scheduleAutosave);
    /* 图片写盘失败 → 再排一次存档，让下次序列化把字节补写回去（见 js/blobs.js 的 owedRetry）；
       补写成功 → 再排一次，让告警位清空，别停在警告上。 */
    PS.bus.on('blob-write-failed', scheduleAutosave);
    PS.bus.on('blob-write-recovered', scheduleAutosave);

    /* 关页/切走的落盘也走同一份判定：一个什么都没动的后台标签页只是被切走，
       也会整包写一次——不加这道判定它就会把主存档退回它开机时那份旧内容。
       写法选择照旧（图片还在往 IndexedDB 写时先试自包含的内联式，撞配额再退回引用式）。 */
    function emergencySave() {
      var conflict = PS.decideWrite(PS.readWriteMark(), lastMark, bootMark) === 'conflict';
      var ways = PS.blobs.hasPending() ? ['inline', 'refs'] : ['refs'];
      var text = putArchive(conflict ? copyKey() : PS.STORAGE_KEY, ways);
      if (text !== null && conflict) noteConflict();
    }
    window.addEventListener('pagehide', emergencySave);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'hidden') return;
      clearTimeout(saveTimer);
      emergencySave();                       /* 先不留悬念地存一份 */
      PS.blobs.flush(writeProject);          /* 图片落盘后再补写轻量的引用式 */
    });
  }

  /* 开发期体检入口：图片池体积 + localStorage 占用 */
  PS.storageReport = function () {
    var project = (localStorage.getItem(PS.STORAGE_KEY) || '').length;
    var r = { blobs: PS.blobs.stats(), history: PS.history.stats(), localStorage: {} };
    try {
      Object.keys(localStorage).forEach(function (k) {
        r.localStorage[k] = localStorage.getItem(k).length;
      });
    } catch (e) { r.localStorage = '不可读: ' + e.message; }
    r.project = project;
    r.gcDue = PS.blobs.gcDue();
    console.table(r.localStorage);
    console.log('[海报工坊] 图片池:', r.blobs, '历史:', r.history, '项目结构:', project,
      '字符 · 下次回收待运行:', r.gcDue);
    return r;
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window.PS = window.PS || {});
