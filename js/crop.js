/* ===== 图片裁剪模式：全图预览 + 裁剪窗（支持比例预设、旋转态） ===== */
(function (PS) {
  'use strict';

  var active = null;
  /* active = { el, rect{x,y,w,h}(原图像素), ratio, s{x,y}(每图像像素的显示px),
     C{x,y}(元素中心·舞台坐标), origin{x,y}(容器左上角·舞台坐标), ui{box,win} } */

  /* 舞台坐标 → 容器局部坐标（逆旋转） */
  function toLocal(px, py) {
    var A = PS.geom.axes(active.el.rotation);
    var vx = px - active.C.x, vy = py - active.C.y;
    var ol = { x: active.C.x - active.origin.x, y: active.C.y - active.origin.y };
    return { x: vx * A.u.x + vy * A.u.y + ol.x, y: vx * A.v.x + vy * A.v.y + ol.y };
  }

  /* 舞台坐标增量 → 局部增量 */
  function deltaLocal(dx, dy) {
    var A = PS.geom.axes(active.el.rotation);
    return { x: dx * A.u.x + dy * A.u.y, y: dx * A.v.x + dy * A.v.y };
  }

  function layout() {
    var r = active.rect, s = active.s, win = active.ui.win;
    win.style.left = (r.x * s.x) + 'px';
    win.style.top = (r.y * s.y) + 'px';
    win.style.width = (r.w * s.x) + 'px';
    win.style.height = (r.h * s.y) + 'px';
    PS.bus.emit('crop-update', { rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) } });
  }

  function clampRect() {
    var r = active.rect, el = active.el;
    r.w = Math.min(r.w, el.imgW); r.h = Math.min(r.h, el.imgH);
    r.x = PS.geom.clamp(r.x, 0, el.imgW - r.w);
    r.y = PS.geom.clamp(r.y, 0, el.imgH - r.h);
  }

  function buildUI() {
    var el = active.el, s = active.s;
    var box = document.createElement('div');
    box.className = 'crop-box';
    box.style.width = (el.imgW * s.x) + 'px';
    box.style.height = (el.imgH * s.y) + 'px';
    box.style.transform = 'translate(' + active.origin.x + 'px,' + active.origin.y + 'px) rotate(' + el.rotation + 'deg)';
    box.style.transformOrigin = (active.C.x - active.origin.x) + 'px ' + (active.C.y - active.origin.y) + 'px';

    var img = document.createElement('img');
    img.src = el.src;
    img.draggable = false;
    img.className = 'crop-img';
    box.appendChild(img);

    var win = document.createElement('div');
    win.className = 'crop-win';
    var hs = 10 / PS.view.zoom;
    box.style.setProperty('--hs', hs + 'px');
    ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach(function (h) {
      var d = document.createElement('div');
      d.className = 'ps-handle crop-handle';
      d.dataset.handle = h;
      d.style.left = { nw: 0, n: 50, ne: 100, e: 100, se: 100, s: 50, sw: 0, w: 0 }[h] + '%';
      d.style.top = { nw: 0, n: 0, ne: 0, e: 50, se: 100, s: 100, sw: 100, w: 50 }[h] + '%';
      win.appendChild(d);
    });
    box.appendChild(win);

    document.getElementById('stage').appendChild(box);
    active.ui = { box: box, win: win };

    /* 裁剪窗拖动 / 手柄缩放 / 空白处点击重新定位 */
    box.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      var hEl = e.target.closest('.crop-handle');
      var p0 = stagePt(e);
      var r0 = { x: active.rect.x, y: active.rect.y, w: active.rect.w, h: active.rect.h };
      var mode = hEl ? hEl.dataset.handle : (e.target === win || win.contains(e.target) ? 'move' : 'jump');
      if (mode === 'jump') {
        /* 点到图像空白：裁剪窗中心跳到该处，随后可继续拖 */
        var lp = toLocal(p0.x, p0.y);
        active.rect.x = lp.x / s.x - active.rect.w / 2;
        active.rect.y = lp.y / s.y - active.rect.h / 2;
        clampRect();
        layout();
        mode = 'move';
        r0.x = active.rect.x; r0.y = active.rect.y;
      }
      var sx = { w: -1, nw: -1, sw: -1, e: 1, ne: 1, se: 1, n: 0, s: 0 }[mode] || 0;
      var sy = { n: -1, ne: -1, nw: -1, s: 1, se: 1, sw: 1, e: 0, w: 0 }[mode] || 0;

      function onMove(ev) {
        var p = stagePt(ev);
        var dl = deltaLocal(p.x - p0.x, p.y - p0.y);
        var dx = dl.x / s.x, dy = dl.y / s.y;   /* 图像像素增量 */
        var r = active.rect;
        if (mode === 'move') {
          r.x = r0.x + dx; r.y = r0.y + dy;
          clampRect();
        } else {
          /* 锚点 = 拖动边的对边 */
          var ax = sx === 1 ? r0.x : r0.x + r0.w;   /* 锚点 x（sx=1 拖右边，锚左边） */
          var ay = sy === 1 ? r0.y : r0.y + r0.h;
          var nw = sx ? r0.w + sx * dx : r0.w;
          var nh = sy ? r0.h + sy * dy : r0.h;
          if (active.ratio) {
            if (sx && sy) {
              /* 角手柄：取变化更大的一边为准 */
              if (Math.abs(sx * dx) / r0.w >= Math.abs(sy * dy) / r0.h) nh = nw / active.ratio;
              else nw = nh * active.ratio;
            } else if (sx) nh = nw / active.ratio;
            else nw = nh * active.ratio;
            /* 无拖动的轴锚定原中心 */
            if (!sy) ay = r0.y + r0.h / 2;
            if (!sx) ax = r0.x + r0.w / 2;
          }
          var MIN = 8;
          nw = Math.max(MIN, nw); nh = Math.max(MIN, nh);
          /* 等比时越界收缩 */
          if (active.ratio) {
            var k = Math.min(1, active.el.imgW / nw, active.el.imgH / nh);
            nw *= k; nh *= k;
          }
          /* 由锚点反推 x/y；纯比例下边手柄锚垂直中心 */
          var nx, ny;
          if (sx === 1) nx = ax;
          else if (sx === -1) nx = ax - nw;
          else nx = (active.ratio ? ax - nw / 2 : r0.x);
          if (sy === 1) ny = ay;
          else if (sy === -1) ny = ay - nh;
          else ny = (active.ratio ? ay - nh / 2 : r0.y);
          r.x = nx; r.y = ny; r.w = nw; r.h = nh;
          clampRect();
          /* clamp 后如破坏比例（碰到图像边界），以不越界优先，允许比例轻微失效 */
        }
        layout();
      }
      function onUp() {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
      }
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    });
  }

  function stagePt(e) {
    var r = document.getElementById('stage').getBoundingClientRect();
    return { x: (e.clientX - r.left) / PS.view.zoom, y: (e.clientY - r.top) / PS.view.zoom };
  }

  function teardown() {
    if (active && active.ui && active.ui.box.parentNode) active.ui.box.parentNode.removeChild(active.ui.box);
    if (active) {
      var node = PS.view.nodeOf(active.el.id);
      if (node) node.style.visibility = '';
    }
    active = null;
    document.body.classList.remove('crop-editing');
  }

  PS.crop = {
    isActive: function () { return !!active; },

    /* 元素节点被重建后（改画布尺寸、插入素材都会 renderAll）：被裁的原图要重新藏起来，
       否则原图和裁剪窗叠成两层影；裁剪窗挂在 #stage 上不会被重建，只要按当前缩放重算位置。 */
    refocus: function () {
      if (!active || !active.ui) return;
      var node = PS.view.nodeOf(active.el.id);
      if (node) node.style.visibility = 'hidden';
      layout();
    },

    begin: function (id) {
      var el = PS.byId(id);
      if (!el || el.type !== 'image' || active) return;
      if (PS.text.editingId()) PS.text.end();
      if (PS.image.reconcile(el)) PS.view.updateEl(el.id);
      var s = { x: el.w / el.crop.w, y: el.h / el.crop.h };
      var rect = { x: el.crop.x, y: el.crop.y, w: el.crop.w, h: el.crop.h };
      var C = { x: el.x + el.w / 2, y: el.y + el.h / 2 };
      var origin = {
        x: C.x - (rect.x + rect.w / 2) * s.x,
        y: C.y - (rect.y + rect.h / 2) * s.y
      };
      active = { el: el, rect: rect, ratio: 0, s: s, C: C, origin: origin, ui: null };
      document.body.classList.add('crop-editing');
      var node = PS.view.nodeOf(id);
      if (node) node.style.visibility = 'hidden';
      PS.view.renderSelection();
      buildUI();
      PS.bus.emit('crop-start');   /* 先建面板，再 layout 推送初始裁剪窗尺寸 */
      layout();
    },

    setRatio: function (r) {
      if (!active) return;
      active.ratio = r || 0;
      if (active.ratio) {
        /* 以当前窗中心为基准套比例，越界收缩 */
        var rect = active.rect, el = active.el;
        var cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
        var w = rect.w, h = w / active.ratio;
        var k = Math.min(1, el.imgW / w, el.imgH / h);
        w *= k; h *= k;
        rect.w = w; rect.h = h; rect.x = cx - w / 2; rect.y = cy - h / 2;
        clampRect();
        layout();
      }
    },

    confirm: function () {
      if (!active) return;
      var el = active.el, rect = active.rect, s = active.s;
      var crop = {
        x: Math.round(rect.x), y: Math.round(rect.y),
        w: Math.max(4, Math.round(rect.w)), h: Math.max(4, Math.round(rect.h))
      };
      var w2 = crop.w * s.x, h2 = crop.h * s.y;
      /* 裁剪窗中心的舞台坐标 = 新元素中心（保持视觉位置不跳） */
      var lc = { x: (rect.x + rect.w / 2) * s.x, y: (rect.y + rect.h / 2) * s.y };
      var ol = { x: active.C.x - active.origin.x, y: active.C.y - active.origin.y };
      var d = { x: lc.x - ol.x, y: lc.y - ol.y };
      var A = PS.geom.axes(el.rotation);
      var nc = {
        x: active.C.x + d.x * A.u.x + d.y * A.v.x,
        y: active.C.y + d.x * A.u.y + d.y * A.v.y
      };
      el.crop = crop;
      el.w = Math.round(w2);
      el.h = Math.round(h2);
      el.x = Math.round(nc.x - el.w / 2);
      el.y = Math.round(nc.y - el.h / 2);
      teardown();
      PS.view.renderAll();
      PS.history.commit();
      PS.bus.emit('crop-end');
    },

    cancel: function () {
      if (!active) return;
      teardown();
      PS.view.renderAll();
      PS.bus.emit('crop-end');
    }
  };
})(window.PS = window.PS || {});
