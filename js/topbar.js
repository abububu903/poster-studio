/* ===== 顶栏：撤销重做 / 新建 / 缩放 ===== */
(function (PS) {
  'use strict';

  /* 只用到 id 取元素，表单控件都在 js/ui.js */
  var $ = PS.ui.$;

  /* ---------- 顶栏 / 缩放 ---------- */
  function initTopbar() {
    $('btn-undo').addEventListener('click', function () { PS.history.undo(); });
    $('btn-redo').addEventListener('click', function () { PS.history.redo(); });
    /* 「文件」下拉：三个动作收在一处，条目本身的 id 和监听不变，这里只管开合 */
    var menuBtn = $('btn-file-menu'), menu = $('file-menu-list');
    function setMenu(on) { menu.hidden = !on; menuBtn.classList.toggle('is-open', on); }
    menuBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      setMenu(menu.hidden);
    });
    menu.addEventListener('click', function () { setMenu(false); });
    /* 下拉跟侧栏面板不一样：点到别处就该收起，这是菜单的常识 */
    document.addEventListener('pointerdown', function (e) {
      if (!menu.hidden && !(e.target.closest && e.target.closest('#file-menu'))) setMenu(false);
    }, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !menu.hidden) setMenu(false);
    });
    $('btn-new').addEventListener('click', function () {
      if (!confirm('新建将清空当前画布（自动存档会被覆盖）。确定？')) return;
      /* 先收尾就地编辑模式：状态挂在马上要被清掉的元素上时，
         keyboard 会一直走「模式进行中」分支提前 return，撤销/删除/复制这些快捷键全灭 */
      PS.closeModes();
      PS.newState();
      PS.sel = null;
      PS.selIds = [];
      PS.history.reset();
      PS.view.renderAll();
      /* 「画布」那格是静态标记，不吃 renderInspector / emit('selection')：
         换掉整包 state 后不点一下它，色板和宽高还挂着上一个项目 */
      PS.canvasPanel.sync();
      PS.bus.emit('selection');
      /* 确认文案承诺了「自动存档会被覆盖」，那就立刻覆盖并接管指纹：
         等到下次编辑才落盘的话，中间关页重开还是老项目 */
      PS.claimAndSave();
    });
    /* 缩放动作的实现都在 PS.view 里，快捷键（⌘= / ⌘- / ⌘0 / ⇧1）走同一份 */
    $('zoom-in').addEventListener('click', function () { PS.view.zoomIn(); });
    $('zoom-out').addEventListener('click', function () { PS.view.zoomOut(); });
    $('zoom-1to1').addEventListener('click', function () { PS.view.zoom1to1(); });
    $('zoom-fit').addEventListener('click', function () { PS.view.zoomToFit(); });

    PS.bus.on('history', function () {
      $('btn-undo').disabled = !PS.history.canUndo();
      $('btn-redo').disabled = !PS.history.canRedo();
    });
  }

  PS.topbar = { init: initTopbar };

})(window.PS = window.PS || {});
