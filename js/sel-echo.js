/* ===== 选区回声：焦点去面板时，把「这次改动打在哪一段」画出来 =====
   Chrome 在 contenteditable 失焦时把选区折叠掉，而且不再绘制高亮（实测 getSelection()
   变空）。操作目标在 js/text.js 里已经锁死了，但用户看不见目标还是看不见——
   所以这里自己画：量未旋转的行矩形，按元素自身的旋转补回去，缩放交给 #stage 的 transform。 */
(function (PS) {
  'use strict';

  var layer = null;

  function ensureLayer() {
    if (layer && layer.isConnected) return layer;
    var stage = document.getElementById('stage');
    if (!stage) return null;
    layer = document.createElement('div');
    layer.id = 'sel-echo';
    /* 挂在 #stage 的第一个子节点：压在文字底下（跟浏览器原生高亮一样是垫在字形后面），
       不放进 #overlay 是因为 renderSelection() 每次都要清空那一层 */
    stage.insertBefore(layer, stage.firstChild);
    return layer;
  }

  function hide() {
    if (layer) layer.innerHTML = '';
  }

  /* 先在未旋转状态下量：旋转后的 getClientRects 是轴对齐包围盒，多行选区会胖成一团、
     位置也偏。同一次同步代码里改 transform 再改回来，浏览器不会在中间画帧。 */
  function measure(range, node, el) {
    var stage = document.getElementById('stage');
    if (!stage) return null;
    var sr = stage.getBoundingClientRect();
    var z = PS.view.zoom || 1;
    var tf = node.style.transform;
    node.style.transform = 'translate(' + el.x + 'px,' + el.y + 'px)';
    var rects = Array.prototype.slice.call(range.getClientRects());
    node.style.transform = tf;
    var out = rects.filter(function (r) { return r.width > 0.5 && r.height > 0.5; })
      .map(function (r) {
        return { x: (r.left - sr.left) / z, y: (r.top - sr.top) / z,
                 w: r.width / z, h: r.height / z };
      });
    if (!out.length) return null;
    /* 回声层绕元素未旋转时的画面中心转，与 .el 的 transform-origin: center 对齐 */
    return { rects: out, cx: el.x + node.offsetWidth / 2, cy: el.y + node.offsetHeight / 2 };
  }

  function draw(m, rotation) {
    var host = ensureLayer();
    if (!host) return;
    host.innerHTML = '';
    host.style.transformOrigin = m.cx + 'px ' + m.cy + 'px';
    host.style.transform = 'rotate(' + (rotation || 0) + 'deg)';
    m.rects.forEach(function (r) {
      var d = document.createElement('div');
      d.style.cssText = 'left:' + r.x + 'px;top:' + r.y + 'px;' +
        'width:' + r.w + 'px;height:' + r.h + 'px;';
      host.appendChild(d);
    });
  }

  function refresh() {
    var id = PS.text && PS.text.editingId ? PS.text.editingId() : null;
    var node = id ? PS.view.nodeOf(id) : null;
    var el = id ? PS.byId(id) : null;
    /* 焦点还在编辑区：原生高亮就在，别再叠一层 */
    if (!node || !el || document.activeElement === node) return hide();
    var range = PS.text.echoRange();
    if (!range) return hide();
    var m = measure(range, node, el);
    if (!m) return hide();
    draw(m, el.rotation);
  }

  /* 焦点进出面板、选区变动、局部样式落定时都要重算；
     缩放和窗口变化不用管——回声画在 #stage 坐标系里，跟着 stage 一起缩放 */
  PS.bus.on('text-selchange', refresh);
  PS.bus.on('text-edit', refresh);
  PS.bus.on('state-reload', hide);
  document.addEventListener('selectionchange', refresh);
  document.addEventListener('focusin', refresh);
  document.addEventListener('focusout', refresh);

  PS.selEcho = { refresh: refresh, hide: hide };
})(window.PS = window.PS || {});
