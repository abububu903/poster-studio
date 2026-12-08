/* ===== 导出与存档：PNG 栅格化 + 自包含 JSON 存档（阶段⑤-A） ===== */
(function (PS) {
  'use strict';

  var XHTML = 'http://www.w3.org/1999/xhtml';

  /* 编辑器专属节点：导出时整棵剪掉（像素编辑盒、选择框与手柄、裁剪层、吸附参考线） */
  function skipNode(n) {
    if (n.nodeType !== 1) return false;
    var cls = typeof n.className === 'string' ? n.className : '';
    return cls.indexOf('px-') === 0 || cls.indexOf('sel-') === 0 ||
      cls.indexOf('ps-handle') >= 0 || cls.indexOf('crop') >= 0 || cls.indexOf('guide') >= 0;
  }

  /* 把 src 节点的计算样式逐条抄到克隆节点上：
     导出图不依赖外部 CSS，也不依赖页面当前的编辑器态样式 */
  function copyStyle(src, dst) {
    var cs = window.getComputedStyle(src);
    var buf = [];
    for (var i = 0; i < cs.length; i++) {
      var p = cs[i];
      /* 这些属性会干扰栅格化或无意义地膨胀体积 */
      if (p === 'd' || p.indexOf('-webkit-app-region') === 0 || p.indexOf('scrollbar') === 0) continue;
      var v = cs.getPropertyValue(p);
      if (!v) continue;
      if (p === 'visibility' && v === 'visible') continue;
      buf.push(p + ':' + v);
    }
    dst.setAttribute('style', buf.join(';'));
  }

  function cloneWithStyle(src) {
    if (skipNode(src)) return null;
    var dst;
    if (src.nodeType === 3) {                       /* 文本节点原样带上 */
      dst = document.createTextNode(src.nodeValue);
      return dst;
    }
    dst = src.cloneNode(false);
    copyStyle(src, dst);
    dst.removeAttribute('contenteditable');
    dst.removeAttribute('data-editing');
    dst.removeAttribute('spellcheck');
    var kids = src.childNodes;
    for (var i = 0; i < kids.length; i++) {
      var c = cloneWithStyle(kids[i]);
      if (c) dst.appendChild(c);
    }
    return dst;
  }

  /* 离屏重建一份画布内容：不走当前 DOM，避免缩放/选择框/编辑态混进来。
     .el 的计算样式里已带 position:absolute + transform，所以直接挂到根节点即可 */
  function buildExportRoot() {
    var c = PS.state.canvas;
    var root = document.createElement('div');
    root.setAttribute('xmlns', XHTML);
    root.style.cssText = 'position:relative;left:0;top:0;width:' + c.width + 'px;height:' + c.height +
      'px;background:' + c.background + ';overflow:hidden;';
    var nodes = document.getElementById('el-layer').children;
    for (var i = 0; i < nodes.length; i++) {
      var cl = cloneWithStyle(nodes[i]);
      if (cl) root.appendChild(cl);
    }
    return root;
  }

  function svgToImage(svg) {
    return new Promise(function (resolve, reject) {
      var im = new Image();
      im.onload = function () { resolve(im); };
      im.onerror = function (e) { reject(new Error('SVG 栅格化失败')); };
      im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    });
  }

  function toSvgString(root) {
    var c = PS.state.canvas;
    var xml = new XMLSerializer().serializeToString(root);
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + c.width + '" height="' + c.height +
      '" viewBox="0 0 ' + c.width + ' ' + c.height + '">' +
      '<foreignObject x="0" y="0" width="100%" height="100%">' + xml + '</foreignObject></svg>';
  }

  function stamp() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }

  function download(url, filename) {
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  function busy(on, text) {
    var b = document.getElementById('btn-export');
    if (!b) return;
    b.disabled = !!on;
    var span = b.querySelector('span');
    if (span) span.textContent = on ? (text || '导出中…') : '导出';
  }

  function hint(text) {
    PS.view.hud(text, window.innerWidth / 2, window.innerHeight / 2);
    setTimeout(function () { PS.view.hud(''); }, 2600);
  }

  /* 栅格化面积上限：超过浏览器 canvas 限制时 toDataURL 会静默给空白图，
     所以宁可提前拒绝，也不要产出一张全白海报 */
  var MAX_PIXELS = 40 * 1000 * 1000;

  PS.exporter = {
    /* DOM 栅格化导出 PNG：scale=1/2；返回 Promise<dataURL|null> */
    png: function (scale) {
      scale = scale || 1;
      if (PS.pixel && PS.pixel.isActive()) {
        hint('像素编辑中，先 Enter 应用或 Esc 取消再导出');
        return Promise.resolve(null);
      }
      var size = PS.state.canvas;
      if (size.width * scale * size.height * scale > MAX_PIXELS) {
        if (scale > 1) {
          hint('画布太大，2× 超出栅格化上限，已改用 1×');
          scale = 1;
        } else {
          hint('画布尺寸超出上限（' + Math.round(MAX_PIXELS / 1e6) + 'M 像素），请改小画布再导出');
          return Promise.resolve(null);
        }
      }
      if (PS.crop && PS.crop.isActive()) PS.crop.cancel();
      if (PS.text.editingId()) PS.text.end();
      PS.view.renderAll();
      var c = PS.state.canvas;
      busy(true);
      return new Promise(function (resolve, reject) {
        /* 等图片解码完，否则 foreignObject 里的 img 是空图 */
        var imgs = Array.prototype.slice.call(document.querySelectorAll('#el-layer img'));
        Promise.all(imgs.map(function (im) {
          if (im.complete) return Promise.resolve();
          return new Promise(function (r) {
            im.addEventListener('load', r, { once: true });
            im.addEventListener('error', r, { once: true });
          });
        })).then(resolve, resolve);
      }).then(function () {
        var svg = toSvgString(buildExportRoot());
        return svgToImage(svg);
      }).then(function (im) {
        var cv = document.createElement('canvas');
        cv.width = Math.round(c.width * scale);
        cv.height = Math.round(c.height * scale);
        var g = cv.getContext('2d');
        if (scale !== 1) g.setTransform(scale, 0, 0, scale, 0, 0);
        g.drawImage(im, 0, 0);
        var url = cv.toDataURL('image/png');
        download(url, 'poster-' + c.width + 'x' + c.height + (scale > 1 ? '@' + scale + 'x' : '') + '-' + stamp() + '.png');
        busy(false);
        return url;
      }).catch(function (e) {
        busy(false);
        console.warn('export failed:', e);
        PS.view.hud('导出失败：' + e.message, window.innerWidth / 2, window.innerHeight / 2);
        setTimeout(function () { PS.view.hud(''); }, 2600);
        return null;
      });
    }
  };

  /* ---- 自包含 JSON 存档：图片已是 dataURL，直接整体落文件 ---- */
  PS.archive = {
    save: function () {
      var c = PS.state.canvas;
      var blob = new Blob([PS.serialize()], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      download(url, 'poster-' + c.width + 'x' + c.height + '-' + stamp() + '.json');
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    },

    /* 存档始终是内联式（图片全在文件里），换机器也能打开；
       读回来后由 load 把大图交给图片池，后续历史与自动保存只存引用 */
    open: function (file) {
      if (!file) return;
      /* 换整包内容之前先收掉就地编辑模式（文字/像素/裁剪），否则模式状态
         挂在即将被替换的元素上，全局快捷键会全灭（见 js/app.js 的 closeModes） */
      PS.closeModes();
      var fr = new FileReader();
      fr.onload = function () {
        PS.blobsOpen(function () {
          var text = String(fr.result);
          /* 引用式存档（含图片池里已有的图）需要等图片就位再渲染，故走回调 */
          PS.load(text, function (ok) {
            if (!ok) {
              PS.view.hud('存档打不开：文件不是本工具导出的 JSON', window.innerWidth / 2, window.innerHeight / 2);
              setTimeout(function () { PS.view.hud(''); }, 2600);
              return;
            }
            PS.view.renderAll();
            PS.view.fitZoom();
            PS.history.reset();
            PS.select(null);
            /* 同「新建」：整包 state 换掉了，静态的「画布」格得自己回刷 */
            PS.canvasPanel.sync();
            PS.blobs.flush(function () {
              /* 打开存档是用户明确要换掉整包内容的动作：接管指纹并立刻落盘，
                 不接管的话下一次自动保存会把自己的新内容判成冲突写进副本 */
              PS.claimAndSave();
            });
          });
        });
      };
      fr.readAsText(file, 'utf-8');
    }
  };

  document.addEventListener('DOMContentLoaded', function () {
    var fi = document.getElementById('file-json');
    document.getElementById('btn-export').addEventListener('click', function () {
      /* 倍率选择器已按用户要求撤掉：导出固定 1×（png 的 scale 参数留着，需要时再挂别的入口） */
      PS.exporter.png(1);
    });
    document.getElementById('btn-save-json').addEventListener('click', function () { PS.archive.save(); });
    document.getElementById('btn-open-json').addEventListener('click', function () { fi.click(); });
    fi.addEventListener('change', function () {
      var f = fi.files[0];
      fi.value = '';
      if (f) PS.archive.open(f);
    });
  });
})(window.PS = window.PS || {});
