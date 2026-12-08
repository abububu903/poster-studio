/* ===== 全局快捷键 ===== */
(function (PS) {
  'use strict';

  /* 鼠标点过的按钮会把焦点留在自己身上：点一下「矩形」插入，接着敲空格或回车，
     浏览器又把那个按钮激活一次，画布上凭空多出一个元素。鼠标点完就把焦点交还文档。
     e.detail 为 0 的是键盘 Tab+Enter 激活的，那种不动——否则键盘用户会丢焦点位置。 */
  function initButtonFocus() {
    document.addEventListener('click', function (e) {
      if (e.detail <= 0) return;
      var b = e.target.closest && e.target.closest('button');
      if (b) b.blur();
    }, true);
  }

  function initKeyboard() {
    initButtonFocus();
    document.addEventListener('keydown', function (e) {
      /* 像素编辑模式：Enter 应用 / Esc 取消，其余按键屏蔽 */
      if (PS.pixel && PS.pixel.isActive()) {
        if (e.key === 'Escape') { e.preventDefault(); PS.pixel.cancel(); }
        else if (e.key === 'Enter') { e.preventDefault(); PS.pixel.confirm(); }
        return;
      }
      /* 裁剪模式：Enter 应用 / Esc 取消，其余按键屏蔽 */
      if (PS.crop && PS.crop.isActive()) {
        if (e.key === 'Escape') { e.preventDefault(); PS.crop.cancel(); }
        else if (e.key === 'Enter') { e.preventDefault(); PS.crop.confirm(); }
        return;
      }
      /* 文字编辑态：Escape 退出编辑，其余快捷键交给 contenteditable 原生处理 */
      if (PS.text.editingId()) {
        if (e.key === 'Escape') { e.preventDefault(); PS.text.end(); }
        return;
      }
      var meta = e.metaKey || e.ctrlKey;
      var key = (e.key || '').toLowerCase();

      /* 输入框内：只有 ⌘Z/C/V/D/Y 才抢走焦点并执行全局操作；
         其余按键（Backspace 删数字、方向键移光标等）一律留在框内，不外泄到画布 */
      if (PS.commands.isTyping(e.target)) {
        if (!meta) return;
        if (['z', 'c', 'v', 'd', 'y'].indexOf(key) < 0) return;
        PS.commands.releaseNonTextFocus(e);
      }

      if (meta && key === 'z' && !e.shiftKey) { e.preventDefault(); PS.history.undo(); return; }
      if (meta && ((key === 'z' && e.shiftKey) || key === 'y')) { e.preventDefault(); PS.history.redo(); return; }
      if (meta && key === 'c') { if (PS.commands.copy()) e.preventDefault(); return; }
      if (meta && key === 'x') { if (PS.commands.cut()) e.preventDefault(); return; }
      if (meta && key === 'a') { e.preventDefault(); PS.selectAll(); return; }
      if (meta && key === 'v') { if (PS.commands.paste()) e.preventDefault(); return; }
      if (meta && key === 'd') {
        e.preventDefault();
        PS.commands.duplicateSelected();
        return;
      }
      if (meta && e.shiftKey && key === 'r') { e.preventDefault(); PS.commands.insertRect(); return; }
      if (meta && e.shiftKey && key === 't') { e.preventDefault(); PS.commands.insertText(); return; }
      if (meta && key === 'g') {
        e.preventDefault();
        if (e.shiftKey) PS.ungroup(); else PS.group();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && PS.selIds.length) { e.preventDefault(); PS.commands.deleteSelected(); return; }
      /* 形状面板开着（含双击进来的「替换为」态）：Esc 先收面板，不取消选中 */
      if (e.key === 'Escape' && PS.shapePanel && PS.shapePanel.isOpen()) { PS.shapePanel.close(); return; }
      if (e.key === 'Escape') { PS.select(null); return; }

      /* 缩放：⌘= / ⌘- 一档一档走，⌘0 回 1:1，⇧1 适应窗口。
         适应特意用不带 ⌘ 的 ⇧1 —— ⌘1 在 Chrome 里是「跳到第一个标签页」，抢不动 */
      if (meta && (key === '=' || key === '+')) { e.preventDefault(); PS.view.zoomIn(); return; }
      if (meta && key === '-') { e.preventDefault(); PS.view.zoomOut(); return; }
      if (meta && key === '0') { e.preventDefault(); PS.view.zoom1to1(); return; }
      if (!meta && e.shiftKey && e.code === 'Digit1') { e.preventDefault(); PS.view.zoomToFit(); return; }

      /* 空格按住是「平移画布」的起手键。焦点还在按钮上时让给按钮——
         键盘用户 Tab 到按钮按空格，那条路不能被平移抢走 */
      if (e.code === 'Space' && !meta) {
        var ae = document.activeElement;
        if (ae && (ae.tagName === 'BUTTON' || ae.tagName === 'SELECT')) return;
        e.preventDefault();
        if (!e.repeat) PS.view.setPanKey(true);
        return;
      }

      var step = e.shiftKey ? 10 : 1;
      var arrow = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].indexOf(e.key) >= 0;
      if (!arrow) PS.interaction.flushNudge();   /* 换别的操作了，先把这串微调收成一步历史 */
      if (e.key === 'ArrowLeft')  { e.preventDefault(); PS.interaction.nudge(-step, 0); }
      if (e.key === 'ArrowRight') { e.preventDefault(); PS.interaction.nudge(step, 0); }
      if (e.key === 'ArrowUp')    { e.preventDefault(); PS.interaction.nudge(0, -step); }
      if (e.key === 'ArrowDown')  { e.preventDefault(); PS.interaction.nudge(0, step); }
    });

    document.addEventListener('keyup', function (e) {
      if (e.code === 'Space') PS.view.setPanKey(false);
    });
    /* 切走窗口时 keyup 是收不到的，不清掉抓手键会一直粘着 */
    window.addEventListener('blur', function () { PS.view.setPanKey(false); });
  }

  PS.keyboard = { init: initKeyboard };

})(window.PS = window.PS || {});
