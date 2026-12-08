/* ===== 视图：DOM 渲染层（模型的一个视图） ===== */
(function (PS) {
  'use strict';

  var dom = {};
  PS.view = {
    zoom: 1,

    init: function () {
      var ids = { viewport: 'viewport', scaler: 'scaler', stage: 'stage',
                  elLayer: 'el-layer', guides: 'guides', overlay: 'overlay', hud: 'hud' };
      Object.keys(ids).forEach(function (k) { dom[k] = document.getElementById(ids[k]); });
      window.addEventListener('resize', function () { PS.view.fitZoom(); });

      /* 触控板捏合、⌘/Ctrl+滚轮：缩放画布，钉在指针底下跟手。
         不接的话 macOS 的捏合会被浏览器拿去整页缩放，侧栏和字号跟着一起变大。
         普通两指滚动不拦——那条本来就用来平移画布。 */
      dom.viewport.addEventListener('wheel', function (e) {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        var f = PS.geom.clamp(Math.pow(1.0015, -e.deltaY), 0.5, 2);
        PS.view.setZoom(PS.view.zoom * f, { x: e.clientX, y: e.clientY });
      }, { passive: false });
    },

    /* ---- 缩放 ----
       默认把「视口中心那一点」钉住：不钉的话点一次＋，画面整个往下跑，正对着看的
       细节直接跑出视野，还得重新找。传 anchor（屏幕坐标）就按那个点缩放，滚轮跟手。 */
    setZoom: function (z, anchor) {
      z = PS.geom.clamp(z, PS.LIMITS.minZoom, PS.LIMITS.maxZoom);
      var vp = dom.viewport, old = PS.view.zoom;
      var vr = vp.getBoundingClientRect();
      var ax = anchor ? anchor.x - vr.left : vp.clientWidth / 2;
      var ay = anchor ? anchor.y - vr.top : vp.clientHeight / 2;
      var sr = dom.stage.getBoundingClientRect();
      var cx = (ax - (sr.left - vr.left)) / old;   /* 锚点底下的画布坐标 */
      var cy = (ay - (sr.top - vr.top)) / old;
      PS.view.zoom = z;
      var c = PS.state.canvas;
      dom.scaler.style.width = (c.width * z) + 'px';
      dom.scaler.style.height = (c.height * z) + 'px';
      dom.stage.style.transform = 'scale(' + z + ')';
      document.getElementById('zoom-label').textContent = Math.round(z * 100) + '%';
      /* transform 同步生效后再量一次，把锚点那点画布坐标拉回原来的屏幕位置 */
      var nr = dom.stage.getBoundingClientRect();
      vp.scrollLeft += (nr.left + cx * z) - (vr.left + ax);
      vp.scrollTop += (nr.top + cy * z) - (vr.top + ay);
      PS.view.renderSelection(); /* 手柄尺寸随缩放反算 */
    },

    fitZoom: function () {
      var vp = dom.viewport, c = PS.state.canvas;
      var pad = 48;
      var z = Math.min((vp.clientWidth - pad) / c.width, (vp.clientHeight - pad) / c.height);
      PS.view.setZoom(PS.geom.clamp(z, PS.LIMITS.minZoom, 1));
    },

    /* ---- 缩放动作：侧栏按钮与快捷键共用一份实现 ---- */
    zoomIn: function () { PS.view.setZoom(PS.view.zoom * 1.25); },
    zoomOut: function () { PS.view.setZoom(PS.view.zoom / 1.25); },
    zoom1to1: function () { PS.view.setZoom(1); },
    zoomToFit: function () { PS.view.fitZoom(); },

    /* ---- 空格平移：按住空格指针变抓手，拖哪都能看，不改选中也不动元素 ---- */
    panKey: false,
    setPanKey: function (on) {
      if (PS.view.panKey === on) return;
      PS.view.panKey = on;
      document.body.classList.toggle('space-pan', on);
    },

    /* ---- 全量渲染 ---- */
    renderAll: function (refit) {
      var c = PS.state.canvas;
      dom.stage.style.width = c.width + 'px';
      dom.stage.style.height = c.height + 'px';
      dom.stage.style.background = c.background;

      dom.elLayer.innerHTML = '';
      PS.state.elements.forEach(function (el) {
        var node = document.createElement('div');
        node.className = 'el el-' + el.type;
        node.dataset.id = el.id;
        dom.elLayer.appendChild(node);
        PS.view.applyStyle(el, node);
      });
      PS.state.elements.forEach(function (el) { PS.view.measureText(el); });
      if (refit) PS.view.fitZoom();
      else PS.view.setZoom(PS.view.zoom); /* 刷新 scaler 尺寸，保持当前缩放 */
      PS.view.renderSelection();
      /* 元素节点是重建的：像素编辑的画布/焦点态、裁剪的隐藏原图都要重新贴回去 */
      if (PS.pixel && PS.pixel.refocus) PS.pixel.refocus();
      if (PS.crop && PS.crop.refocus) PS.crop.refocus();
    },

    nodeOf: function (id) {
      return dom.elLayer.querySelector('.el[data-id="' + id + '"]');
    },

    /* 插入那一下的可见回执：新元素外框闪一下。落点已经会错开，但连点两次时
       「第二下到底生效没有」还是得一眼看出来，不用去数画布上有几个块 */
    flash: function (id) {
      var n = PS.view.nodeOf(id);
      if (!n) return;
      n.classList.remove('el-flash');
      void n.offsetWidth;                 /* 逼一次重排：同一个节点连着闪要能重播 */
      n.classList.add('el-flash');
    },

    /* 单元素增量更新（拖动/改样式时避免全量重绘） */
    updateEl: function (id) {
      var el = PS.byId(id);
      if (!el) { PS.view.renderAll(); return; }
      var node = PS.view.nodeOf(id);
      if (!node) { PS.view.renderAll(); return; }
      PS.view.applyStyle(el, node);
      PS.view.measureText(el);
      PS.view.renderSelection();
    },

    /* 批量增量更新：多选拖动/方向键时选择框只重画一次 */
    updateEls: function (ids) {
      ids = ids || [];
      var pairs = [];
      for (var i = 0; i < ids.length; i++) {
        var el = PS.byId(ids[i]);
        var node = el ? PS.view.nodeOf(el.id) : null;
        if (!node) { PS.view.renderAll(); return; }
        pairs.push([el, node]);
      }
      pairs.forEach(function (p) { PS.view.applyStyle(p[0], p[1]); });
      pairs.forEach(function (p) { PS.view.measureText(p[0]); });
      PS.view.renderSelection();
    },

    transformOf: function (el) {
      return 'translate(' + el.x + 'px,' + el.y + 'px) rotate(' + el.rotation + 'deg)';
    },

    applyStyle: function (el, node) {
      node.style.width = el.w + 'px';
      node.style.transform = PS.view.transformOf(el);
      node.style.opacity = el.opacity;
      if (el.type === 'rect') {
        node.style.height = el.h + 'px';
        node.style.background = fillToCSS(el.fill);
        node.style.border = el.stroke.on ? (el.stroke.width + 'px solid ' + el.stroke.color) : 'none';
        node.style.borderRadius = el.radius + 'px';
        node.style.boxShadow = el.shadow.on
          ? (el.shadow.x + 'px ' + el.shadow.y + 'px ' + el.shadow.blur + 'px ' +
             rgba(el.shadow.color, el.shadow.opacity))
          : 'none';
      } else if (el.type === 'text') {
        var s = el.style;
        /* 只挪位置时也重走这里：文本没变就不重新清洗+重排，拖动/方向键的开销主要在它 */
        if (node.dataset.editing !== '1') {
          var key = el.html || '';
          if (node._text !== key) { node.innerHTML = PS.text.sanitize(key); node._text = key; }
        }
        node.style.height = 'auto';
        node.style.fontFamily = '"' + s.font + '", sans-serif';
        node.style.fontSize = s.size + 'px';
        node.style.color = s.color;
        node.style.fontWeight = s.bold ? '700' : '400';
        node.style.fontStyle = s.italic ? 'italic' : 'normal';
        var dec = [];
        if (s.underline) dec.push('underline');
        if (s.strike) dec.push('line-through');
        node.style.textDecoration = dec.length ? dec.join(' ') : 'none';
        node.style.textAlign = s.align;
        node.style.lineHeight = s.lineH;
        node.style.letterSpacing = s.letterSp + 'px';
        node.style.whiteSpace = 'pre-wrap';
        node.style.wordBreak = 'break-word';
        node.style.textShadow = el.shadow.on
          ? (el.shadow.x + 'px ' + el.shadow.y + 'px ' + el.shadow.blur + 'px ' +
             rgba(el.shadow.color, el.shadow.opacity))
          : 'none';
      } else if (el.type === 'image') {
        var img = node.firstElementChild;
        if (!img || img.tagName !== 'IMG') {
          node.innerHTML = '';
          img = document.createElement('img');
          img.draggable = false;
          node.appendChild(img);
        }
        if (img.getAttribute('src') !== el.src) img.src = el.src;
        node.style.height = el.h + 'px';
        node.style.border = 'none';
        node.style.borderRadius = el.radius + 'px';
        node.style.overflow = 'hidden';
        /* 图片的阴影跟着不透明像素走，不跟着盒子走：box-shadow 给透明 PNG 画出来的是方影子 */
        node.style.boxShadow = 'none';
        node.style.filter = el.shadow.on
          ? ('drop-shadow(' + el.shadow.x + 'px ' + el.shadow.y + 'px ' + el.shadow.blur + 'px ' +
             rgba(el.shadow.color, el.shadow.opacity) + ')')
          : 'none';
        /* 裁剪窗（原图像素）映射到整个元素盒：图片放大偏移使 crop 区域恰好铺满 */
        var sx = el.w / el.crop.w, sy = el.h / el.crop.h;
        img.style.position = 'absolute';
        img.style.maxWidth = 'none';
        img.style.left = (-el.crop.x * sx) + 'px';
        img.style.top = (-el.crop.y * sy) + 'px';
        img.style.width = (el.imgW * sx) + 'px';
        img.style.height = (el.imgH * sy) + 'px';
        /* 描边用内叠边框层：走 border 会挤掉内容盒，导致图片被非等比拉伸 */
        var frame = node.querySelector('.el-img-frame');   /* 像素编辑时 img 后面还有编辑器盒 */
        if (!frame || frame.className !== 'el-img-frame') {
          frame = document.createElement('div');
          frame.className = 'el-img-frame';
          node.appendChild(frame);
        }
        frame.style.border = el.stroke.on
          ? (el.stroke.width + 'px solid ' + el.stroke.color) : 'none';
        frame.style.borderRadius = el.radius + 'px';
      }
      node.classList.toggle('selected', PS.selIds.indexOf(el.id) >= 0);
    },

    /* 文字元素高度由内容决定，渲染后回测 */
    measureText: function (el) {
      var node = PS.view.nodeOf(el.id);
      if (!node || el.type !== 'text' || node.dataset.editing === '1') return;
      var h = Math.round(node.offsetHeight);
      if (h > 0 && h !== el.h) el.h = h;
    },

    /* ---- 选择框 + 手柄 ---- */
    renderSelection: function () {
      var ov = dom.overlay;
      ov.innerHTML = '';
      if (PS.crop && PS.crop.isActive()) return; /* 裁剪模式：隐藏常规选择框 */
      if (PS.pixel && PS.pixel.isActive()) return; /* 像素编辑模式：隐藏常规选择框 */
      var els = PS.selected();
      if (!els.length) return;

      var z = PS.view.zoom;
      var bw = 1.5 / z;                     /* 边框恒定 */

      /* 多选：每个元素画轮廓，不给手柄 */
      if (els.length > 1) {
        els.forEach(function (m) {
          var b = document.createElement('div');
          b.className = 'sel-box';
          b.style.width = m.w + 'px';
          b.style.height = m.h + 'px';
          b.style.transform = PS.view.transformOf(m);
          b.style.border = bw + 'px solid #2f6bff';
          ov.appendChild(b);
        });
        return;
      }

      var el = els[0];
      if (PS.text && PS.text.editingId() === el.id) return; /* 文字编辑态：隐藏选择框 */

      var hs = 10 / z;                      /* 手柄屏幕尺寸恒定 */

      var box = document.createElement('div');
      box.className = 'sel-box';
      box.style.setProperty('--hs', hs + 'px');
      box.style.width = el.w + 'px';
      box.style.height = el.h + 'px';
      box.style.transform = PS.view.transformOf(el);
      box.style.border = bw + 'px solid #2f6bff';

      var HANDLES = [
        ['nw', 0, 0, 'nwse-resize'], ['n', 50, 0, 'ns-resize'], ['ne', 100, 0, 'nesw-resize'],
        ['e', 100, 50, 'ew-resize'], ['se', 100, 100, 'nwse-resize'], ['s', 50, 100, 'ns-resize'],
        ['sw', 0, 100, 'nesw-resize'], ['w', 0, 50, 'ew-resize']
      ];
      var baseAngle = { nw: 315, n: 0, ne: 45, e: 90, se: 135, s: 180, sw: 225, w: 270 };
      var CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];

      var SKIP_FOR_TEXT = { n: 1, s: 1 }; /* 文字高度自适应：只拖宽度 */
      HANDLES.forEach(function (h) {
        if (el.type === 'text' && SKIP_FOR_TEXT[h[0]]) return;
        var d = document.createElement('div');
        d.className = 'ps-handle';
        d.dataset.handle = h[0];
        d.style.left = h[1] + '%';
        d.style.top = h[2] + '%';
        var a = ((el.rotation + baseAngle[h[0]]) % 360 + 360) % 360;
        d.style.cursor = CURSORS[Math.round(a / 45) % 4];
        box.appendChild(d);
      });

      /* 旋转手柄 + 连线 */
      var rl = document.createElement('div');
      rl.className = 'rot-line';
      rl.style.left = 'calc(50% - ' + (0.75 / z) + 'px)';
      rl.style.top = (-22 / z) + 'px';
      rl.style.width = (1.5 / z) + 'px';
      rl.style.height = (22 / z) + 'px';
      box.appendChild(rl);

      var rh = document.createElement('div');
      rh.className = 'ps-handle';
      rh.dataset.handle = 'rot';
      rh.style.left = '50%';
      rh.style.top = (-22 / z) + 'px';
      box.appendChild(rh);

      ov.appendChild(box);

      /* 渐变方向手柄：矩形 / 形状 + 渐变填充时显示 */
      var isGradEl = el.type === 'rect' || (el.type === 'image' && el.shape);
      var elFill = (el.type === 'image' && el.shape) ? el.shape.fill : el.fill;
      if (isGradEl && elFill && typeof elFill === 'object' && elFill.type === 'linear') {
        var rad = (elFill.angle || 0) * Math.PI / 180;
        var gDist = Math.max(el.h * 0.5, 30) + 18;
        var gdx = Math.sin(rad) * gDist;
        var gdy = -Math.cos(rad) * gDist;
        var ecx = el.x + el.w / 2, ecy = el.y + el.h / 2;

        var sortedStops = (elFill.stops || []).slice().sort(function (a, b) { return a.offset - b.offset; });
        var startColor = sortedStops.length ? sortedStops[0].color : '#000000';
        var endColor = sortedStops.length ? sortedStops[sortedStops.length - 1].color : '#ffffff';

        var sx = ecx - gdx, sy = ecy - gdy;
        var ex = ecx + gdx, ey = ecy + gdy;

        var gStart = document.createElement('div');
        gStart.className = 'grad-dir-handle';
        gStart.dataset.gradEnd = '0';
        gStart.style.setProperty('--hs', hs + 'px');
        gStart.style.left = sx + 'px';
        gStart.style.top = sy + 'px';
        gStart.style.background = startColor;
        ov.appendChild(gStart);

        var gEnd = document.createElement('div');
        gEnd.className = 'grad-dir-handle';
        gEnd.dataset.gradEnd = '1';
        gEnd.style.setProperty('--hs', hs + 'px');
        gEnd.style.left = ex + 'px';
        gEnd.style.top = ey + 'px';
        gEnd.style.background = endColor;
        ov.appendChild(gEnd);
      }
    },

    /* ---- 吸附参考线 ---- */
    showGuides: function (lines) {
      dom.guides.innerHTML = '';
      (lines || []).forEach(function (g) {
        var d = document.createElement('div');
        if (g.axis === 'x') { d.className = 'guide guide-v'; d.style.left = g.pos + 'px'; }
        else { d.className = 'guide guide-h'; d.style.top = g.pos + 'px'; }
        dom.guides.appendChild(d);
      });
    },

    /* ---- HUD 提示（跟随鼠标） ---- */
    hud: function (text, clientX, clientY) {
      if (!text) { dom.hud.hidden = true; return; }
      var wr = document.getElementById('workspace').getBoundingClientRect();
      dom.hud.hidden = false;
      dom.hud.textContent = text;
      dom.hud.style.left = (clientX - wr.left + 14) + 'px';
      dom.hud.style.top = (clientY - wr.top + 16) + 'px';
    }
  };

  function rgba(hex, alpha) {
    var m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return 'rgba(0,0,0,' + alpha + ')';
    var n = parseInt(m[1], 16);
    return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')';
  }
  PS.rgba = rgba;

  /* 填充值→CSS：字符串（纯色，含 8 位 hex 带 alpha），对象转 linear-gradient */
  function fillToCSS(fill) {
    if (!fill) return 'transparent';
    if (typeof fill === 'string') {
      var m8 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(fill);
      if (m8) {
        var r = parseInt(m8[1], 16), g = parseInt(m8[2], 16), b = parseInt(m8[3], 16);
        var a = parseInt(m8[4], 16) / 255;
        return 'rgba(' + r + ',' + g + ',' + b + ',' + (Math.round(a * 100) / 100) + ')';
      }
      return fill;
    }
    if (fill.type === 'linear' && Array.isArray(fill.stops) && fill.stops.length) {
      var parts = fill.stops.slice().sort(function (a, b) { return a.offset - b.offset; }).map(function (s) {
        return s.color + ' ' + Math.round(s.offset * 100) + '%';
      });
      return 'linear-gradient(' + (fill.angle || 0) + 'deg, ' + parts.join(', ') + ')';
    }
    return 'transparent';
  }
  PS.fillToCSS = fillToCSS;
})(window.PS = window.PS || {});
