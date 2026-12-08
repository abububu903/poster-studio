/* ===== 选中集操作：删除 / 复制粘贴 / 插入 / 面板底部按钮 ===== */
(function (PS) {
  'use strict';

  var $ = PS.ui.$;   /* 本模块只做操作和按钮接线，不建表单 */

  function deleteSelected() {
    if (!PS.selIds.length) return;
    /* 就地编辑进行中不删：删除要 renderAll 重建节点，正在进行的像素笔迹/裁剪窗/
       编辑中的文字会挂在已销毁的节点上，而 keyboard.js 在模式里只认 Enter/Esc，
       之后 Delete、⌘Z、⌘C 全灭，看着就像软件卡住。走这一条的有面板按钮、右键菜单、⌘Delete */
    if (PS.inPlaceMode()) return;
    PS.selIds.slice().forEach(function (id) { PS.remove(id); });
    PS.sel = null;
    PS.selIds = [];
    PS.view.renderAll();
    PS.bus.emit('selection');
    PS.history.commit();
  }

  /* ⌘D：复制整个选中集合（单元素时即旧行为） */
  function duplicateSelected() {
    if (copySelected()) pasteClipboard();
  }
  /* ---------- 面板顶部：复制 / 删除 / 编组 ---------- */
  function initInspActions() {
    /* 可见性只是第一道：按钮被收起来后仍然能被程序点到（也挡不住浏览器插件、
       以及以后有人把 hidden 判据改错），所以处理函数自己也要拒绝在就地编辑里重建节点 */
    $('btn-insp-dup').addEventListener('click', function () {
      var els = PS.selected();
      if (!els.length || PS.inPlaceMode()) return;
      if (els.length > 1) { duplicateSelected(); }
      else {
        var copy = PS.dup(els[0].id);
        PS.view.renderAll();
        PS.select(copy.id);
        PS.history.commit();
      }
    });
    $('btn-insp-del').addEventListener('click', function () { deleteSelected(); });
    $('btn-insp-group').addEventListener('click', function () {
      var els = PS.selected();
      if (!els.length || PS.inPlaceMode()) return;
      var gi = PS.selGroupInfo();
      if (gi.count) { PS.ungroup(); }
      else if (els.length >= 2) { PS.group(); }
      PS.view.renderAll();
      PS.history.commit();
    });
    PS.bus.on('selection', updateInspActions);
    /* 进/出模式时也要重算这一排的可见性：模式自己不改选中集，不会发 selection */
    ['pixel-start', 'pixel-end', 'crop-start', 'crop-end', 'text-edit'].forEach(function (k) {
      PS.bus.on(k, updateInspActions);
    });
    updateInspActions();
  }

  function updateInspActions() {
    var bar = $('insp-actions');
    var els = PS.selected();
    /* 就地编辑进行中（文字编辑 / 像素 / 裁剪）：这三个按钮都会重建元素节点，
       点下去就把正在进行的编辑挂在已销毁的节点上，而 keyboard.js 只留 Enter/Esc，
       Delete、⌘Z、⌘C、⌘V 会全灭，看起来就像软件卡住。这一排没有别的入口能踩到，
       所以编辑期间直接收起来（画布上的右键菜单和 Delete 键都不走这条路）。 */
    if (!els.length || PS.inPlaceMode()) { bar.hidden = true; return; }
    bar.hidden = false;
    var btn = $('btn-insp-group');
    var gi = PS.selGroupInfo();
    if (gi.count) {
      btn.title = '解组';
      btn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><path d="M10 7h4"/><path d="M10 17h4"/></svg>';
    } else {
      btn.title = '编组';
      btn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>';
    }
    btn.hidden = els.length < 2 && !gi.count;
  }
  /* ---------- 内部剪贴板 ---------- */
  var clipboard = null;   /* 内部元素剪贴板（序列化串） */
  var pasteCount = 0;

  /* 参数为事件目标节点（input/textarea/select/contenteditable 视为"正在输入"） */
  function isTyping(t) {
    return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }

  /* 焦点在数字/颜色/滑块输入框时，全局快捷键优先生效（先提交并让焦点离开）；
     文本类输入（未来的文字编辑）仍保留给输入框自身 */
  function releaseNonTextFocus(e) {
    var t = e.target;
    if (t && t.tagName === 'INPUT' && ['number', 'color', 'range'].indexOf(t.type) >= 0) {
      t.dispatchEvent(new Event('change', { bubbles: true }));
      t.blur();
      return true;
    }
    return false;
  }

  function copySelected() {
    var els = PS.selected();
    if (!els.length) return false;
    clipboard = JSON.stringify(els);
    pasteCount = 0;
    return true;
  }

  /* ⌘X：进剪贴板再删。就地编辑中不碰——删除要重建节点，会把编辑中的文字/裁剪窗挂在
     已销毁的节点上（同 deleteSelected 那条理由） */
  function cutSelected() {
    if (!PS.selIds.length || PS.inPlaceMode()) return false;
    if (!copySelected()) return false;
    deleteSelected();
    return true;
  }

  function pasteClipboard() {
    if (!clipboard) return false;
    var parsed = JSON.parse(clipboard);
    var src = Array.isArray(parsed) ? parsed : [parsed];
    pasteCount += 1;
    var newIds = [];
    var copies = src.map(function (item) {
      var copy = JSON.parse(JSON.stringify(item));
      copy.id = PS.newId();
      delete copy.tpl;   /* 粘贴件不带模板印记：它不该写回原模板 */
      copy.x += 20 * pasteCount;
      copy.y += 20 * pasteCount;
      return copy;
    });
    PS.regroupCopies(copies);   /* 副本换组号，否则两份副本会被一起选中 */
    copies.forEach(function (copy) {
      PS.add(copy);
      newIds.push(copy.id);
    });
    PS.view.renderAll();
    PS.setSelection(newIds);
    PS.history.commit();
    return true;
  }

  PS.clipboard = { copy: copySelected, paste: pasteClipboard, has: function () { return !!clipboard; } };
  PS.actions = {
    deleteSelected: function () { deleteSelected(); },
    duplicateSelected: function () { duplicateSelected(); }
  };
  function insertRect() {
    var el = PS.add(PS.makeRect());
    PS.view.renderAll();
    PS.select(el.id);
    PS.view.flash(el.id);
    PS.history.commit();
  }

  function insertText() {
    var el = PS.add(PS.makeText());
    PS.view.renderAll();
    PS.select(el.id);
    PS.history.commit();
    /* 不进 flash：紧接着就就地编辑，蓝框 + 整段选中已经是回执，两层 outline 会打架 */
    PS.text.begin(el.id, { selectAll: true });
  }

  PS.commands = {
    deleteSelected: deleteSelected, duplicateSelected: duplicateSelected,
    copy: copySelected, cut: cutSelected, paste: pasteClipboard,
    has: function () { return !!clipboard; },
    isTyping: isTyping, releaseNonTextFocus: releaseNonTextFocus,
    insertRect: insertRect, insertText: insertText,
    initActions: initInspActions, updateActions: updateInspActions
  };

})(window.PS = window.PS || {});
