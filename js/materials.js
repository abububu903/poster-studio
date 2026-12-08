/* ===== 素材库：内置位图素材（元素 / 背景 / 标题），图片本体在 js/materials-data.js ===== */
(function (PS) {
  'use strict';

  var CATS = ['元素', '背景', '标题'];
  var items = null;          /* 载入后才有；null 表示还没就绪 */
  var waiting = null;        /* 数据加载期间的回调队列 */

  /* 图片本体 700 KB，同步挂在首屏会让每次开屏都解析它，
     所以只在第一次打开素材面板时注入 <script>。用脚本注入而不是 fetch 是为了兼容 file:// 直接打开。 */

  function adopt() {
    var seed = window.PS_MATERIAL_SEED;
    if (!Array.isArray(seed)) return false;
    items = seed.filter(function (it) {
      return it && it.src && it.name && CATS.indexOf(it.cat) >= 0;
    });
    return true;
  }

  function ensureData(cb) {
    if (items) { cb(true); return; }
    if (adopt()) { cb(true); return; }
    if (waiting) { waiting.push(cb); return; }
    waiting = [cb];
    function finish(ok) {
      var queue = waiting; waiting = null;
      queue.forEach(function (f) { f(ok); });
    }
    var s = document.createElement('script');
    s.src = 'js/materials-data.js';
    s.onload = function () { finish(adopt()); };
    s.onerror = function () {
      console.warn('内置素材加载失败（js/materials-data.js），素材列表为空');
      finish(false);
    };
    document.head.appendChild(s);
  }

  function byId(id) {
    if (!items) return null;
    for (var i = 0; i < items.length; i++) if (items[i].id === id) return items[i];
    return null;
  }

  PS.material = {
    count: function () { return items ? items.length : 0; },

    insert: function (id) {
      var it = byId(id);
      if (!it) return null;
      /* 素材多大就插多大，跟模板一个口径，画布尺寸不动 */
      return PS.image.add(it.src, it.w, it.h, null, true);
    },

    renderList: function (host) {
      if (!items) {
        var tip = document.createElement('div');
        tip.className = 'tpl-note';
        tip.textContent = '素材加载中…';
        host.appendChild(tip);
        ensureData(function () {
          if (PS.materialPanel.render) PS.materialPanel.render();
        });
        return;
      }

      CATS.forEach(function (cat) {
        var list = items.filter(function (it) { return it.cat === cat; });
        if (!list.length) return;
        var h = document.createElement('div');
        h.className = 'tpl-sec';
        h.textContent = cat;
        host.appendChild(h);
        var g = document.createElement('div');
        g.className = 'tpl-shgrid';
        list.forEach(function (it) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'tpl-shape';
          b.title = it.name;
          var im = document.createElement('img');
          im.src = it.src;
          im.alt = it.name;
          b.appendChild(im);
          b.addEventListener('click', function () { PS.material.insert(it.id); });
          g.appendChild(b);
        });
        host.appendChild(g);
      });
    }
  };

  /* ---- 素材面板 ---- */
  var panel, list, btn;

  function render() {
    if (!list) return;
    list.innerHTML = '';
    PS.material.renderList(list);
  }

  function setOpen(on) {
    panel.hidden = !on;
    btn.classList.toggle('is-open', on);
    if (on) render();
  }

  PS.materialPanel = {
    open: function () {
      if (PS.tpl) PS.tpl.close();
      if (PS.shapePanel) PS.shapePanel.close();
      setOpen(true);
    },
    close: function () { setOpen(false); },
    toggle: function () {
      if (!panel.hidden) { setOpen(false); return; }
      PS.materialPanel.open();
    },
    render: render
  };

  document.addEventListener('DOMContentLoaded', function () {
    panel = document.getElementById('material-panel');
    list = document.getElementById('material-list');
    btn = document.getElementById('btn-material');
    if (!panel || !btn) return;
    btn.addEventListener('click', function () { PS.materialPanel.toggle(); });
    PS.ui.panelClose(panel.querySelector('.tpl-head'), function () { PS.materialPanel.close(); });
  });
})(window.PS = window.PS || {});
