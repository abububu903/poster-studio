/* ===== 像素编辑：马赛克 / 模糊 / 复制图章 / 换色（吸色按容差替换） ===== */
(function (PS) {
  'use strict';

  var active = null;
  /* active = { el, canvas, ctx, s{x,y}, C{x,y}, box, cursor, srcMark,
     tool, size, block, stampSrc, strokeSrc, off, last,
     base(ImageData 换色基准)|null, mask(canvas|null), maskCtx,
     rc{srcs:[{r,g,b}], tol, target{r,g,b}, scopeAll, hits} } */

  function hexToRgb(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return { r: 255, g: 255, b: 255 };
    var n = parseInt(m[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  function rgbToHex(c) {
    return '#' + [c.r, c.g, c.b].map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join('');
  }
  PS.pixelColor = { hexToRgb: hexToRgb, rgbToHex: rgbToHex };

  /* ---------- 坐标：舞台 → 编辑器画布（canvas 空间 = 裁剪区像素，左上角为 0） ---------- */
  function stagePt(e) {
    var r = document.getElementById('stage').getBoundingClientRect();
    return { x: (e.clientX - r.left) / PS.view.zoom, y: (e.clientY - r.top) / PS.view.zoom };
  }
  function toCanvasPt(p) {
    var el = active.el, A = PS.geom.axes(el.rotation);
    var vx = p.x - active.C.x, vy = p.y - active.C.y;
    var lx = vx * A.u.x + vy * A.u.y + el.w / 2;
    var ly = vx * A.v.x + vy * A.v.y + el.h / 2;
    /* 不要再加 el.crop.x/y：编辑器画布左上角就是裁剪区左上角，
       加了会把所有涂抹整体偏移 crop 原点，crop.y 大时直接画到画布外（表现为"无反应"） */
    return { x: lx / active.s.x, y: ly / active.s.y };
  }
  function canvasToLocal(cx, cy) {   /* 画布像素 → 编辑器盒内显示坐标 */
    return { x: cx * active.s.x, y: cy * active.s.y };
  }

  /* ---------- 笔刷 ---------- */
  function regionOf(cx, cy, r, pad) {
    var W = active.canvas.width, H = active.canvas.height;
    var x0 = Math.max(0, Math.floor(cx - r - (pad || 0)));
    var y0 = Math.max(0, Math.floor(cy - r - (pad || 0)));
    var x1 = Math.min(W, Math.ceil(cx + r + (pad || 0)));
    var y1 = Math.min(H, Math.ceil(cy + r + (pad || 0)));
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  }

  function paintMosaic(cx, cy, r) {
    var b = active.block;
    var gx0 = Math.floor((cx - r) / b), gy0 = Math.floor((cy - r) / b);
    var gx1 = Math.floor((cx + r) / b), gy1 = Math.floor((cy + r) / b);
    var reg = regionOf(cx, cy, r + b, 0);
    if (!reg.w || !reg.h) return;
    var img = active.ctx.getImageData(reg.x, reg.y, reg.w, reg.h);
    var d = img.data;
    for (var gy = gy0; gy <= gy1; gy++) {
      for (var gx = gx0; gx <= gx1; gx++) {
        var bcx = gx * b + b / 2, bcy = gy * b + b / 2;
        if ((bcx - cx) * (bcx - cx) + (bcy - cy) * (bcy - cy) > r * r) continue;
        var bx = gx * b - reg.x, by = gy * b - reg.y;
        var bw = Math.min(b, reg.w - bx), bh = Math.min(b, reg.h - by);
        if (bw <= 0 || bh <= 0) continue;
        var sr = 0, sg = 0, sb = 0, sa = 0, n = 0;
        for (var yy = 0; yy < bh; yy++) {
          var row = ((by + yy) * reg.w + bx) * 4;
          for (var xx = 0; xx < bw; xx++) {
            var o = row + xx * 4;
            sr += d[o]; sg += d[o + 1]; sb += d[o + 2]; sa += d[o + 3]; n++;
          }
        }
        if (!n) continue;
        sr = sr / n; sg = sg / n; sb = sb / n; sa = sa / n;
        for (yy = 0; yy < bh; yy++) {
          row = ((by + yy) * reg.w + bx) * 4;
          for (xx = 0; xx < bw; xx++) {
            o = row + xx * 4;
            d[o] = sr; d[o + 1] = sg; d[o + 2] = sb; d[o + 3] = sa;
          }
        }
      }
    }
    active.ctx.putImageData(img, reg.x, reg.y);
  }

  function paintBlur(cx, cy, r) {
    var k = Math.max(2, Math.round(active.size / 6));   /* 模糊半径随笔刷 */
    var reg = regionOf(cx, cy, r, k);
    if (!reg.w || !reg.h) return;
    var img = active.ctx.getImageData(reg.x, reg.y, reg.w, reg.h);
    var src = new Uint8ClampedArray(img.data);
    var d = img.data, W = reg.w, H = reg.h;
    var tmp = new Float32Array(W * H * 4);
    var x, y, c, a, b, n, o;
    var P = new Float32Array((W + 1) * 4), Q = new Float32Array((H + 1) * 4);
    for (y = 0; y < H; y++) {                      /* 水平：行前缀和 */
      for (c = 0; c < 4; c++) P[c] = 0;
      for (x = 0; x < W; x++) {
        o = (y * W + x) * 4;
        for (c = 0; c < 4; c++) P[(x + 1) * 4 + c] = P[x * 4 + c] + src[o + c];
      }
      for (x = 0; x < W; x++) {
        a = Math.max(0, x - k); b = Math.min(W, x + k + 1); n = b - a;
        o = (y * W + x) * 4;
        for (c = 0; c < 4; c++) tmp[o + c] = (P[b * 4 + c] - P[a * 4 + c]) / n;
      }
    }
    for (x = 0; x < W; x++) {                      /* 垂直：列前缀和 */
      for (c = 0; c < 4; c++) Q[c] = 0;
      for (y = 0; y < H; y++) {
        o = (y * W + x) * 4;
        for (c = 0; c < 4; c++) Q[(y + 1) * 4 + c] = Q[y * 4 + c] + tmp[o + c];
      }
      for (y = 0; y < H; y++) {
        a = Math.max(0, y - k); b = Math.min(H, y + k + 1); n = b - a;
        o = (y * W + x) * 4;
        for (c = 0; c < 4; c++) d[o + c] = (Q[b * 4 + c] - Q[a * 4 + c]) / n;
      }
    }
    /* 只写回笔刷圆内，避免方形痕迹 */
    var out = active.ctx.getImageData(reg.x, reg.y, reg.w, reg.h);
    var od = out.data;
    for (y = 0; y < H; y++) {
      for (x = 0; x < W; x++) {
        var dx = reg.x + x - cx, dy = reg.y + y - cy;
        if (dx * dx + dy * dy > r * r) continue;
        o = (y * W + x) * 4;
        od[o] = d[o]; od[o + 1] = d[o + 1]; od[o + 2] = d[o + 2]; od[o + 3] = d[o + 3];
      }
    }
    active.ctx.putImageData(out, reg.x, reg.y);
  }

  function paintStamp(cx, cy, r) {
    if (!active.stampSrc || !active.strokeSrc) return;
    var sx = Math.round(cx + active.off.x - r), sy = Math.round(cy + active.off.y - r);
    var dx = Math.round(cx - r), dy = Math.round(cy - r);
    var d = 2 * r;
    var ctx = active.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(active.strokeSrc, sx, sy, d, d, dx, dy, d, d);
    ctx.restore();
  }

  function paintAt(p) {
    var r = active.size / 2;
    if (active.tool === 'mosaic') paintMosaic(p.x, p.y, r);
    else if (active.tool === 'blur') paintBlur(p.x, p.y, r);
    else if (active.tool === 'stamp') paintStamp(p.x, p.y, r);
  }

  function paintLine(from, to, fn) {
    var paint = fn || paintAt;
    var r = active.size / 2;
    var step = Math.max(1, r / 3);
    var dist = Math.hypot(to.x - from.x, to.y - from.y);
    var n = Math.max(1, Math.ceil(dist / step));
    for (var i = 1; i <= n; i++) {
      paint({ x: from.x + (to.x - from.x) * i / n, y: from.y + (to.y - from.y) * i / n });
    }
  }

  /* 笔画攒到一帧里画：每个指针事件都 getImageData/putImageData 会把力气花在
     还没上屏的中间帧上。coalesced 的原始点全部补回来，轨迹不丢。 */
  function makeBatcher(seg) {
    var queue = [], raf = 0;
    function flush() {
      raf = 0;
      var pts = queue; queue = [];
      if (!active) return;
      for (var i = 0; i < pts.length; i++) seg(pts[i - 1] || active.last, pts[i]);
      if (pts.length) active.last = pts[pts.length - 1];
    }
    return {
      push: function (ev) {
        var co = ev.getCoalescedEvents && ev.getCoalescedEvents();
        var list = (co && co.length) ? co : [ev];
        for (var i = 0; i < list.length; i++) queue.push(toCanvasPt(stagePt(list[i])));
        if (!raf) raf = requestAnimationFrame(flush);
      },
      drain: function () { if (!raf) return; cancelAnimationFrame(raf); raf = 0; flush(); }
    };
  }

  /* ---------- 换色：点击吸色 → 按容差把相近像素替换成目标色（可限定涂抹区） ---------- */
  function rcInit() {
    return { srcs: [], tol: 26, target: { r: 255, g: 255, b: 255 }, scopeAll: true, hits: 0 };
  }
  function snapshotBase() {
    active.base = active.ctx.getImageData(0, 0, active.canvas.width, active.canvas.height);
  }
  function ensureBase() { if (!active.base) snapshotBase(); }

  function makeMask() {
    var W = active.canvas.width, H = active.canvas.height;
    function cv() {
      var c = document.createElement('canvas');
      c.width = W; c.height = H;
      return c;
    }
    active.mask = cv();
    active.maskCtx = active.mask.getContext('2d');
    active.edge = cv(); active.edgeCtx = active.edge.getContext('2d');
    active.tint = cv(); active.tintCtx = active.tint.getContext('2d');
    /* 圈定区域必须画给用户看：否则涂抹"没有反应"，也不知道笔刷作用在哪里 */
    var view = cv();
    view.className = 'px-mask';
    active.maskView = view;
    active.maskViewCtx = view.getContext('2d');
    active.box.insertBefore(view, active.cursor);
    syncMaskView();
  }
  function clearMask() {
    if (!active.mask) return;
    active.maskCtx.clearRect(0, 0, active.mask.width, active.mask.height);
    syncMaskView();
    rcRender();
  }
  function maskShown() {
    return active.tool === 'recolor' && !active.rc.scopeAll && !!active.mask;
  }
  /* 掩码 → 蓝色半透明填充 + 白色内描边（由二值掩码整体重画，不会留下叠加痕迹） */
  function syncMaskView() {
    if (!active || !active.mask) return;
    var show = maskShown();
    active.maskView.style.display = show ? 'block' : 'none';
    if (!show) return;
    var m = active.mask, W = m.width, H = m.height, k = 3;
    var ec = active.edgeCtx;
    ec.globalCompositeOperation = 'source-over';
    ec.clearRect(0, 0, W, H);
    ec.drawImage(m, 0, 0);
    ec.globalCompositeOperation = 'destination-out';
    ec.drawImage(m, k, 0); ec.drawImage(m, -k, 0); ec.drawImage(m, 0, k); ec.drawImage(m, 0, -k);
    ec.globalCompositeOperation = 'source-over';
    var tc = active.tintCtx;
    tc.globalCompositeOperation = 'source-over';
    tc.clearRect(0, 0, W, H);
    tc.drawImage(m, 0, 0);
    tc.globalCompositeOperation = 'source-in';
    tc.fillStyle = '#2f6bff';
    tc.fillRect(0, 0, W, H);
    tc.globalCompositeOperation = 'source-over';
    var vc = active.maskViewCtx;
    vc.clearRect(0, 0, W, H);
    vc.globalAlpha = 0.26; vc.drawImage(active.tint, 0, 0);
    vc.globalAlpha = 0.85; vc.drawImage(active.edge, 0, 0);
    vc.globalAlpha = 1;
  }
  function paintMaskAt(p) {
    var c = active.maskCtx, r = active.size / 2;
    c.fillStyle = '#fff';
    c.beginPath(); c.arc(p.x, p.y, r, 0, Math.PI * 2); c.fill();
  }

  var rcPending = false;
  function rcRenderLater() {
    if (rcPending) return;
    rcPending = true;
    requestAnimationFrame(function () {
      rcPending = false;
      rcRender();
      syncMaskView();
    });
  }

  /* 由「换色前基准 + 涂抹掩码 + 源色/容差/目标色」重算显示，并统计命中像素 */
  function rcRender() {
    if (!active || active.tool !== 'recolor') return;
    ensureBase();
    var W = active.canvas.width, H = active.canvas.height;
    var src = active.base.data, rc = active.rc;
    var out = active.ctx.createImageData(W, H), d = out.data;
    var maskData = null;
    if (!rc.scopeAll && active.mask) maskData = active.maskCtx.getImageData(0, 0, W, H).data;
    var n = rc.srcs.length;
    var t2 = Math.pow(rc.tol / 100 * 180, 2);      /* 命中色距上限（平方） */
    var s2 = t2 * 0.45;                            /* 羽化下限：容差内软过渡防硬边 */
    var span = t2 - s2 || 1;
    var tr = rc.target.r, tg = rc.target.g, tb = rc.target.b;
    var hits = 0;
    for (var i = 0, L = src.length; i < L; i += 4) {
      var pr = src[i], pg = src[i + 1], pb = src[i + 2];
      d[i + 3] = src[i + 3];
      if (maskData && maskData[i + 3] < 128) {     /* 圈定外：原样透出 */
        d[i] = pr; d[i + 1] = pg; d[i + 2] = pb;
        continue;
      }
      var a = 0;
      if (n) {
        var best = 1e9;
        for (var k = 0; k < n; k++) {
          var s = rc.srcs[k];
          var dr = pr - s.r, dg = pg - s.g, db = pb - s.b;
          var dd = dr * dr + dg * dg + db * db;
          if (dd < best) best = dd;
          if (!best) break;
        }
        if (best <= t2) a = best <= s2 ? 1 : (t2 - best) / span;
      }
      if (a > 0.02) hits++;
      d[i] = pr + (tr - pr) * a;
      d[i + 1] = pg + (tg - pg) * a;
      d[i + 2] = pb + (tb - pb) * a;
    }
    active.ctx.putImageData(out, 0, 0);
    rc.hits = hits;
    PS.bus.emit('pixel-rc', rcState());
  }

  function rcPick(p, clientPt) {
    ensureBase();
    var W = active.canvas.width, H = active.canvas.height;
    var x = Math.round(p.x), y = Math.round(p.y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    var o = (y * W + x) * 4, bd = active.base.data;
    var c = { r: bd[o], g: bd[o + 1], b: bd[o + 2] };
    var same = active.rc.srcs.some(function (s) {
      var dr = s.r - c.r, dg = s.g - c.g, db = s.b - c.b;
      return dr * dr + dg * dg + db * db < 64;    /* 距 <8 视为同一色，避免重复取样 */
    });
    if (same) { PS.view.hud('该处颜色已在源色里', clientPt.x, clientPt.y); setTimeout(function(){PS.view.hud('');}, 1200); return; }
    if (active.rc.srcs.length >= 6) active.rc.srcs.shift();   /* 最多 6 个源色 */
    active.rc.srcs.push(c);
    rcRender();
    PS.view.hud('已取色 ' + rgbToHex(c) + '（命中 ' + active.rc.hits + ' px）', clientPt.x, clientPt.y);
    setTimeout(function () { PS.view.hud(''); }, 1600);
  }

  function rcState() {
    if (!active) return null;
    var rc = active.rc;
    return {
      srcs: rc.srcs.map(rgbToHex), tol: rc.tol, target: rgbToHex(rc.target),
      scopeAll: rc.scopeAll, hits: rc.hits, hasMask: !!active.mask
    };
  }

  /* ---------- 取色放大镜：鼠标旁显示放大像素 + 色值（挂在 body 上，不受画布缩放影响） ---------- */
  var PICK_N = 11, PICK_Z = 8;      /* 采样 11×11 原始像素，每像素放大 8 倍 */
  function ensurePicker() {
    if (active.picker) return active.picker;
    var w = document.createElement('div');
    w.className = 'px-picker';
    var c = document.createElement('canvas');
    c.width = c.height = PICK_N * PICK_Z;
    c.className = 'px-picker-zoom';
    var info = document.createElement('div');
    info.className = 'px-picker-info';
    var sw = document.createElement('i');
    var hex = document.createElement('span');
    sw.className = 'px-picker-sw';
    hex.className = 'px-picker-hex';
    info.appendChild(sw); info.appendChild(hex);
    w.appendChild(c); w.appendChild(info);
    document.body.appendChild(w);
    active.picker = w; active.pickerCv = c; active.pickerSw = sw; active.pickerHex = hex;
    return w;
  }
  function hidePicker() {
    if (active && active.picker) active.picker.style.display = 'none';
  }
  function putBlock(d, stride, cx, cy, r, g, b) {
    for (var j = 0; j < PICK_Z; j++) {
      var row = ((cy * PICK_Z + j) * stride + cx * PICK_Z) * 4;
      for (var i = 0; i < PICK_Z; i++) {
        var o = row + i * 4;
        d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255;
      }
    }
  }
  function updatePicker(e) {
    ensureBase();
    var p = toCanvasPt(stagePt(e));
    var W = active.canvas.width, H = active.canvas.height, bd = active.base.data;
    var half = (PICK_N - 1) / 2;
    var cx0 = PS.geom.clamp(Math.round(p.x), 0, W - 1);
    var cy0 = PS.geom.clamp(Math.round(p.y), 0, H - 1);
    var w = ensurePicker();
    var cv = active.pickerCv, ctx = cv.getContext('2d', { willReadFrequently: true });
    var img = ctx.createImageData(cv.width, cv.height), d = img.data;
    for (var yy = 0; yy < PICK_N; yy++) {
      for (var xx = 0; xx < PICK_N; xx++) {
        var sx = PS.geom.clamp(cx0 + xx - half, 0, W - 1);
        var sy = PS.geom.clamp(cy0 + yy - half, 0, H - 1);
        var o = (sy * W + sx) * 4;
        if (bd[o + 3] < 128) {           /* 透明处画棋盘，避免误读成黑色 */
          var g0 = ((xx + yy) % 2) ? 210 : 240;
          putBlock(d, cv.width, xx, yy, g0, g0, g0);
        } else {
          putBlock(d, cv.width, xx, yy, bd[o], bd[o + 1], bd[o + 2]);
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    /* 中心格：正中央那一像素就是点击要取的颜色 */
    var co = (cy0 * W + cx0) * 4;
    var center = { r: bd[co], g: bd[co + 1], b: bd[co + 2], a: bd[co + 3] };
    var cHex = center.a < 128 ? '透明' : rgbToHex(center);
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.55)';
    ctx.strokeRect(half * PICK_Z - 1.5, half * PICK_Z - 1.5, PICK_Z + 3, PICK_Z + 3);
    ctx.lineWidth = 1.5; ctx.strokeStyle = '#2f6bff';
    ctx.strokeRect(half * PICK_Z - 1.5, half * PICK_Z - 1.5, PICK_Z + 3, PICK_Z + 3);
    w.style.display = 'block';
    if (center.a < 128) {
      w.classList.add('is-transparent');
      active.pickerSw.style.background = 'transparent';
    } else {
      w.classList.remove('is-transparent');
      active.pickerSw.style.background = cHex;
    }
    active.pickerHex.textContent = cHex;
    var pw = w.offsetWidth || 100, ph = w.offsetHeight || 118;
    var x = e.clientX + 22, y = e.clientY + 16;
    if (x + pw > window.innerWidth - 6) x = e.clientX - 22 - pw;
    if (y + ph > window.innerHeight - 6) y = e.clientY - 16 - ph;
    w.style.left = x + 'px';
    w.style.top = y + 'px';
  }

  /* ---------- UI ---------- */
  function buildUI() {
    var el = active.el;
    var node = PS.view.nodeOf(el.id);
    var box = document.createElement('div');
    box.className = 'px-box';
    box.style.width = el.w + 'px';
    box.style.height = el.h + 'px';

    var cv = document.createElement('canvas');
    cv.width = el.crop.w; cv.height = el.crop.h;
    cv.className = 'px-canvas';
    box.appendChild(cv);
    active.canvas = cv;
    active.ctx = cv.getContext('2d', { willReadFrequently: true });
    var imgNode = node && node.querySelector('img');
    if (imgNode) active.ctx.drawImage(imgNode, el.crop.x, el.crop.y, el.crop.w, el.crop.h, 0, 0, el.crop.w, el.crop.h);

    var cursor = document.createElement('div');
    cursor.className = 'px-cursor';
    cursor.style.display = 'none';
    box.appendChild(cursor);
    active.cursor = cursor;
    active.imgNode = imgNode || null;

    /* 编辑器画布挂进元素本身：圆角裁切、透明度、阴影、描边全部沿用原样式，
       于是"画布里看到的就是那张原图"，而不是一个裸矩形 */
    if (node) {
      var frame = node.querySelector('.el-img-frame');
      if (frame) node.insertBefore(box, frame); else node.appendChild(box);
      if (imgNode) imgNode.style.visibility = 'hidden';
    } else {
      box.style.transform = PS.view.transformOf(el);
      document.getElementById('stage').appendChild(box);
    }
    active.box = box;

    box.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      var p = toCanvasPt(stagePt(e));
      if (active.tool === 'stamp' && e.altKey) {
        active.stampSrc = p;
        showSrcMark();
        PS.view.hud('取样完成，涂抹即可复制此处像素', e.clientX, e.clientY);
        setTimeout(function () { PS.view.hud(''); }, 1400);
        return;
      }
      if (active.tool === 'recolor') {
        /* 圈定模式下 Alt+点击仍可取色，否则要先取消勾选才能取色，会走进死胡同 */
        if (e.altKey || active.rc.scopeAll) rcPick(p, { x: e.clientX, y: e.clientY });
        else startMask(p);
        return;
      }
      if (active.tool === 'stamp') {
        if (!active.stampSrc) {
          var m = '图章：先按住 Alt 点击一处作为取样点，再涂抹';
          PS.view.hud(m, e.clientX, e.clientY);
          setTimeout(function () { PS.view.hud(''); }, 2200);
          return;
        }
        active.strokeSrc = snapshot();
        active.off = { x: active.stampSrc.x - p.x, y: active.stampSrc.y - p.y };
      }
      active.last = p;
      paintAt(p);
      var batch = makeBatcher(function (from, to) { paintLine(from, to); });
      var move = function (ev) { batch.push(ev); moveCursor(ev); };
      var up = function () { endStroke(); };
      function endStroke() {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        batch.drain();          /* 最后一帧的笔画必须落在画布上，否则提交时丢尾巴 */
        if (!active) return;
        active.strokeSrc = null;
        active.endStroke = null;
      }
      if (active) active.endStroke = endStroke;
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    });
    box.addEventListener('pointermove', moveCursor);
    box.addEventListener('pointerleave', function () {
      cursor.style.display = 'none';
      hidePicker();
    });
  }

  function snapshot() {
    var c = document.createElement('canvas');
    c.width = active.canvas.width; c.height = active.canvas.height;
    c.getContext('2d').drawImage(active.canvas, 0, 0);
    return c;
  }

  function moveCursor(e) {
    var picking = active.tool === 'recolor' && active.rc.scopeAll;
    if (picking) {
      active.cursor.style.display = 'none';   /* 吸色用十字光标 + 放大镜 */
      updatePicker(e);
      return;
    }
    hidePicker();
    var p = toCanvasPt(stagePt(e));
    var l = canvasToLocal(p.x, p.y);
    var d = active.size * active.s.x;
    active.cursor.style.display = 'block';
    active.cursor.style.width = d + 'px';
    active.cursor.style.height = d + 'px';
    active.cursor.style.left = (l.x - d / 2) + 'px';
    active.cursor.style.top = (l.y - d / 2) + 'px';
    active.cursor.style.borderWidth = (1 / PS.view.zoom) + 'px';
  }

  function showSrcMark() {
    if (active.srcMark) active.srcMark.parentNode.removeChild(active.srcMark);
    var l = canvasToLocal(active.stampSrc.x, active.stampSrc.y);
    var m = document.createElement('div');
    m.className = 'px-srcmark';
    m.style.left = l.x + 'px';
    m.style.top = l.y + 'px';
    active.box.appendChild(m);
    active.srcMark = m;
  }

  /* 涂抹圈定：在掩码画布上涂白，掩码外的像素不参与换色 */
  function startMask(p0) {
    if (!active.mask) makeMask();
    ensureBase();
    paintMaskAt(p0);
    rcRenderLater();
    var batch = makeBatcher(function (from, to) { paintLine(from, to, paintMaskSeg); });
    var move = function (ev) { batch.push(ev); moveCursor(ev); rcRenderLater(); };
    var up = function () {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      batch.drain();
      rcRender();
      syncMaskView();
    };
    active.last = p0;
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  }
  function paintMaskSeg(p) { paintMaskAt(p); }

  /* ---------- 焦点模式：编辑期间隐藏其他元素，只留正在编辑的那张图 ---------- */
  function attachBox() {
    if (!active || !active.box) return;      /* begin 阶段盒子还没建，交给 buildUI */
    var node = PS.view.nodeOf(active.el.id);
    if (!node || active.box.parentNode === node) return;
    var frame = node.querySelector('.el-img-frame');
    if (frame) node.insertBefore(active.box, frame); else node.appendChild(active.box);
    var img = node.querySelector('img');
    if (img) img.style.visibility = 'hidden';
    active.imgNode = img || null;
  }
  function focusOn(el) {
    var nodes = document.querySelectorAll('#el-layer .el');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.dataset.id === el.id) continue;      /* 被编辑的元素保留（画布就是它的显示层） */
      if (n.style.visibility !== 'hidden') n.style.visibility = 'hidden';
    }
    document.body.classList.add('pixel-editing');
    attachBox();
  }
  function focusOff() {
    var nodes = document.querySelectorAll('#el-layer .el');
    for (var i = 0; i < nodes.length; i++) nodes[i].style.visibility = '';
    document.body.classList.remove('pixel-editing');
  }
  function teardown() {
    PS.view.hud('');
    /* 笔画在途时被取消（Esc / 撤销 / 导出）：先解掉 move/up，
       否则下一次 pointermove 会读到已释放的 active */
    if (active && active.endStroke) active.endStroke();
    if (active && active.picker && active.picker.parentNode) active.picker.parentNode.removeChild(active.picker);
    if (active && active.box && active.box.parentNode) active.box.parentNode.removeChild(active.box);
    if (active) focusOff();
    active = null;
  }

  function syncCursor() {
    if (!active || !active.box) return;
    active.box.style.cursor =
      (active.tool === 'recolor' && active.rc.scopeAll) ? 'crosshair' : 'none';
  }

  PS.pixel = {
    isActive: function () { return !!active; },
    /* 元素节点被重建后（renderAll）把画布与焦点态贴回去 */
    refocus: function () { if (active) focusOn(active.el); },
    editingId: function () { return active ? active.el.id : null; },
    state: function () {
      return active ? { tool: active.tool, size: active.size, block: active.block, hasSrc: !!active.stampSrc } : null;
    },

    set: function (patch) {
      if (!active) return;
      if (patch.tool != null && patch.tool !== active.tool) {
        if (active.tool === 'recolor') snapshotBase();   /* 离开换色：预览固化为新基准 */
        active.tool = patch.tool;
        if (patch.tool === 'recolor') ensureBase();
        if (active.cursor) active.cursor.style.display = 'none';
        hidePicker();
        syncCursor();
        if (patch.tool === 'recolor') rcRender();
        syncMaskView();
      }
      if (patch.size != null) active.size = patch.size;
      if (patch.block != null) active.block = patch.block;
    },

    /* 换色面板的后门：读状态 / 改参数 / 应用 / 撤销 / 清掩码 */
    rc: {
      state: rcState,
      set: function (patch) {
        if (!active) return;
        var r = active.rc, need = false;
        if (patch.tol != null) { r.tol = patch.tol; need = true; }
        if (patch.target) { r.target = hexToRgb(patch.target); need = true; }
        if (patch.scopeAll != null && patch.scopeAll !== r.scopeAll) { r.scopeAll = patch.scopeAll; need = true; }
        if (patch.clearSrcs) { r.srcs = []; need = true; }
        if (patch.removeSrc != null) { r.srcs.splice(patch.removeSrc, 1); need = true; }
        if (patch.clearMask) { clearMask(); need = false; }
        syncCursor();
        hidePicker();
        syncMaskView();
        if (need && active.tool === 'recolor') rcRender();
      },
      apply: function () {
        if (!active || active.tool !== 'recolor') return;
        snapshotBase();
      },
      revert: function () {
        if (!active || !active.base) return;
        active.ctx.putImageData(active.base, 0, 0);
        active.rc.hits = 0;
        PS.bus.emit('pixel-rc', rcState());
      }
    },

    begin: function (id) {
      var el = PS.byId(id);
      if (!el || el.type !== 'image' || active) return;
      if (PS.crop && PS.crop.isActive()) PS.crop.cancel();
      if (PS.text.editingId()) PS.text.end();
      var pre = PS.view.nodeOf(id);
      var preImg = pre && pre.querySelector('img');
      /* 图未解码就开编辑只会得到一张空画布：等 load 完成再自动进入，不静默失败 */
      if (preImg && (!preImg.complete || !preImg.naturalWidth)) {
        PS.selectSingle(id);
        var pr = pre.getBoundingClientRect();
        PS.view.hud('图片仍在加载，加载完成后自动进入像素编辑', pr.left + pr.width / 2, pr.top);
        setTimeout(function () { PS.view.hud(''); }, 1800);
        preImg.addEventListener('load', function () {
          if (!active) PS.pixel.begin(id);
        }, { once: true });
        return;
      }
      if (PS.image.reconcile(el)) PS.view.applyStyle(el, PS.view.nodeOf(id));
      var s = { x: el.w / el.crop.w, y: el.h / el.crop.h };
      /* 笔刷按裁剪分辨率给默认值：小图上的一 dab 在高倍图里只有几屏幕像素 */
      var defSize = Math.round(PS.geom.clamp(el.crop.w / 10, 16, 200));
      active = {
        el: el,
        s: s,
        C: { x: el.x + el.w / 2, y: el.y + el.h / 2 },
        tool: 'mosaic', size: defSize,
        block: Math.round(PS.geom.clamp(defSize / 4, 3, 40)),
        stampSrc: null, strokeSrc: null, off: null, last: null,
        base: null, mask: null, maskCtx: null, rc: rcInit()
      };
      focusOn(el);
      PS.view.renderSelection();
      buildUI();
      syncCursor();
      PS.bus.emit('pixel-start');
    },

    confirm: function () {
      if (!active) return;
      var el = active.el;
      var jpeg = el.src.indexOf('data:image/jpeg') === 0;
      /* 编辑结果按 1:1 贴回整图：imgW/imgH 与 crop 全部保持不变，
         既不丢裁剪外的像素，也不会让元素显示比例跳变 */
      var node = PS.view.nodeOf(el.id);
      var im = node && node.querySelector('img');
      var out = active.canvas;
      if (im && im.naturalWidth === el.imgW && im.naturalHeight === el.imgH &&
          (el.crop.x || el.crop.y || el.crop.w !== el.imgW || el.crop.h !== el.imgH)) {
        var full = document.createElement('canvas');
        full.width = el.imgW; full.height = el.imgH;
        var fc = full.getContext('2d');
        fc.drawImage(im, 0, 0, el.imgW, el.imgH);
        fc.drawImage(active.canvas, el.crop.x, el.crop.y);
        out = full;
      }
      PS.setSrc(el, out.toDataURL(jpeg ? 'image/jpeg' : 'image/png', 0.92));
      delete el.shape;   /* 像素写回后已是位图，留着"换主色"会把这些修改冲掉 */
      teardown();
      PS.view.renderAll();
      PS.history.commit();
      PS.selectSingle(el.id);  /* 退出后回到该图，属性面板接着可用（整组选中会停在多选表单） */
      PS.bus.emit('pixel-end');
      PS.bus.emit('inspector-refresh');
    },

    cancel: function () {
      if (!active) return;
      var el = active.el;
      teardown();
      PS.view.renderAll();
      PS.selectSingle(el.id);  /* 取消后同样恢复选中，不残留"半退出"状态 */
      PS.bus.emit('pixel-end');
    }
  };
})(window.PS = window.PS || {});
