/* ===== 图片：文件读取 / 规范化（限制存储体积）/ 插入 / 替换原图 ===== */
(function (PS) {
  'use strict';

  var MAX_SIDE = 2000;   /* 入库前最长边上限：控制 localStorage 体积 */

  /* dataURL 规范化：超限则等比缩小；png 系保持 png，其余转 jpeg 0.92 */
  function normalize(dataURL, mime, cb) {
    var img = new Image();
    img.onload = function () {
      var s = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
      if (s === 1) { cb(dataURL, img.width, img.height); return; }
      var w = Math.round(img.width * s), h = Math.round(img.height * s);
      var out = /^(image\/png|image\/gif|image\/webp)$/.test(mime) ? 'image/png' : 'image/jpeg';
      var cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      var g = cv.getContext('2d');
      if (out === 'image/jpeg') { g.fillStyle = '#FFFFFF'; g.fillRect(0, 0, w, h); }
      g.drawImage(img, 0, 0, w, h);
      cb(cv.toDataURL(out, 0.92), w, h);
    };
    img.onerror = function () { alert('无法读取该图片文件'); };
    img.src = dataURL;
  }

  function readFiles(files, cbEach) {
    Array.prototype.slice.call(files).forEach(function (f) {
      if (!f.type || f.type.indexOf('image/') !== 0) return;
      var fr = new FileReader();
      fr.onload = function () { normalize(fr.result, f.type, cbEach); };
      fr.onerror = function () { alert('读取文件失败：' + f.name); };
      fr.readAsDataURL(f);
    });
  }

  /* ---- 模型自洽：imgW/imgH 以解码后的真实尺寸为准，crop 夹进图内 ----
     历史存档里出现过 src 已被换成裁剪位图、imgW/crop 仍是原图尺寸的错配，
     表现为进入裁剪/像素编辑时图片显示跳变。返回是否改动了数据。 */
  function reconcile(el) {
    if (!el || el.type !== 'image') return false;
    var node = PS.view.nodeOf(el.id);
    var im = node && node.querySelector('img');
    var nw = im && im.naturalWidth, nh = im && im.naturalHeight;
    if (!nw || !nh) return false;
    var before = el.imgW + 'x' + el.imgH + ' ' + el.crop.x + ',' + el.crop.y + ',' + el.crop.w + ',' + el.crop.h;
    el.imgW = nw; el.imgH = nh;
    var c = el.crop;
    if (c.w === nw && c.h === nh) {              /* src 就是裁剪位图 */
      el.crop = { x: 0, y: 0, w: nw, h: nh };
    } else {
      c.w = Math.min(c.w, nw); c.h = Math.min(c.h, nh);
      c.x = Math.min(Math.max(0, c.x), nw - c.w);
      c.y = Math.min(Math.max(0, c.y), nh - c.h);
    }
    return before !== (el.imgW + 'x' + el.imgH + ' ' + el.crop.x + ',' + el.crop.y + ',' + el.crop.w + ',' + el.crop.h);
  }

  function addImage(src, imgW, imgH, props, keepSize, at) {
    var c = PS.state.canvas;
    /* 用户图片和素材按原尺寸插入；只有形状还按画布 60% 适配 */
    var fit = keepSize ? 1 : Math.min(1, (c.width * 0.6) / imgW, (c.height * 0.6) / imgH);
    var w = Math.max(PS.LIMITS.minSize, Math.round(imgW * fit));
    var h = Math.max(PS.LIMITS.minSize, Math.round(imgH * fit));
    /* 落点交给 PS.insertSpot：拖进来的落在松手那一点，其余落在画布正中，压着已有元素都朝右下错开 */
    var el = PS.add(PS.makeImage(Object.assign({
      src: src, imgW: imgW, imgH: imgH, w: w, h: h
    }, props || {}, at ? PS.insertSpot(w, h, at) : {})));
    PS.view.renderAll();
    PS.select(el.id);
    PS.view.flash(el.id);
    PS.history.commit();
    return el;
  }

  PS.image = {
    /* 三种入口共用：文件列表 → 规范化 → 插入画布。
       at（画布坐标）只有拖放入口会给，粘贴和文件选择器仍落画布正中 */
    insertFiles: function (files, at) {
      if (PS.crop && PS.crop.isActive()) return;
      readFiles(files, function (src, w, h) { addImage(src, w, h, null, true, at); });
    },

    /* 替换原图：保留位置与宽度，按新图比例定高，裁剪复位为全图 */
    replace: function (el, file) {
      if (!el || el.type !== 'image' || !file) return;
      readFiles([file], function (src, imgW, imgH) {
        PS.setSrc(el, src);
        el.imgW = imgW; el.imgH = imgH;
        el.crop = { x: 0, y: 0, w: imgW, h: imgH };
        el.h = Math.max(PS.LIMITS.minSize, Math.round(el.w * imgH / imgW));
        delete el.shape;   /* 换过原图就不再是矢量形状，留着换主色会覆盖新图 */
        PS.view.renderAll();
        PS.history.commit();
        PS.bus.emit('inspector-refresh');
      });
    },

    /* 供外部（如素材库）直接以 dataURL 插入 */
    add: addImage,

    /* 修正单个图片元素的数据错配（供裁剪/像素编辑入口即时调用） */
    reconcile: reconcile,

    /* 启动恢复后统一体检：不提交历史，只把显示与数据对齐；返回修正个数 */
    healImages: function () {
      var n = 0;
      PS.state.elements.forEach(function (el) {
        if (el.type !== 'image') return;
        var node = PS.view.nodeOf(el.id);
        var im = node && node.querySelector('img');
        if (!im) return;
        if (im.naturalWidth) {
          if (reconcile(el)) { PS.view.updateEl(el.id); n++; }
          return;
        }
        im.addEventListener('load', function () {
          if (reconcile(el)) { PS.view.updateEl(el.id); PS.bus.emit('committed'); }
        }, { once: true });
      });
      return n;
    }
  };
})(window.PS = window.PS || {});
