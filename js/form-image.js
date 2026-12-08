/* ===== 图片与裁剪属性面板 ===== */
(function (PS) {
  'use strict';

  /* 表单公共件与控件在 js/ui.js，这里只留本模块用到的别名 */
  var row = PS.ui.row, section = PS.ui.section, toggleBtn = PS.ui.toggleBtn, setPath = PS.ui.setPath,
    posRow = PS.ui.posRow, sizeRow = PS.ui.sizeRow, rotationRow = PS.ui.rotationRow,
    rotationRadiusRow = PS.ui.rotationRadiusRow,
    opacityRow = PS.ui.opacityRow, strokeSection = PS.ui.strokeSection,
    shadowSection = PS.ui.shadowSection, layerSection = PS.ui.layerSection;


  /* ---------- 图片元素表单 ---------- */
  function renderImageForm(body, el) {
    var set = function (keyPath, val, commit) {
      setPath(el, keyPath, val);
      PS.view.updateEl(el.id);
      if (commit) PS.history.commit();
    };

    /* 位置与尺寸 */
    var sec1 = section('位置与尺寸');
    sec1.appendChild(posRow(el, set));
    sec1.appendChild(sizeRow(el, set));
    /* 位图：旋转和圆角并一行；矢量形状自带圆角参数，只给旋转 */
    sec1.appendChild(el.shape ? rotationRow(el, set) : rotationRadiusRow(el, set));
    body.appendChild(sec1);

    /* 形状（矢量图）：填充取色器，支持纯色 + 渐变 */
    if (el.shape && PS.shape) {
      var secSh = section('图形');
      var shFillBtn = document.createElement('button');
      shFillBtn.className = 'fp-trigger';
      var shSw = document.createElement('span');
      shSw.className = 'fp-swatch';
      shFillBtn.appendChild(shSw);
      function syncShBtn() {
        var f = el.shape.fill || el.shape.color || PS.shape.defaultColor;
        shSw.style.background = PS.fillToCSS(f);
      }
      syncShBtn();
      shFillBtn.addEventListener('click', function () {
        PS.fillPicker.open(el, shFillBtn, function (v) {
          PS.shape.setFill(el, v);
          PS.view.updateEl(el.id);
          syncShBtn();
          PS.history.commit();
        });
      });
      secSh.appendChild(row('填充', shFillBtn));
      secSh.appendChild(opacityRow(el, set));
      body.appendChild(secSh);
    }

    /* 图片操作（形状元素不显示） */
    if (!el.shape) {
    var secImg = section('图片');
    var imgInfo = document.createElement('div');
    imgInfo.className = 'ip-row';
    imgInfo.innerHTML = '<span class="lab">原图</span><span style="color:#98a0ab">' +
      el.imgW + ' × ' + el.imgH + ' px</span>';
    secImg.appendChild(imgInfo);
    var imgActs = document.createElement('div');
    imgActs.className = 'ip-actions';
    var cropBtn = document.createElement('button');
    cropBtn.textContent = '裁剪';
    cropBtn.addEventListener('click', function () { PS.crop.begin(el.id); });
    var pxBtn = document.createElement('button');
    pxBtn.textContent = '编辑';
    pxBtn.addEventListener('click', function () { PS.pixel.begin(el.id); });
    var repBtn = document.createElement('button');
    repBtn.textContent = '替换';
    repBtn.addEventListener('click', function () {
      var fi = document.createElement('input');
      fi.type = 'file'; fi.accept = 'image/*';
      fi.addEventListener('change', function () {
        if (fi.files && fi.files[0]) PS.image.replace(el, fi.files[0]);
      });
      fi.click();
    });
    imgActs.appendChild(cropBtn); imgActs.appendChild(pxBtn); imgActs.appendChild(repBtn);
    secImg.appendChild(row('编辑', imgActs));
    /* 透明原来单占一个「外观」分区，就一行太碎，搬进「图片」的编辑行下面 */
    secImg.appendChild(opacityRow(el, set));
    body.appendChild(secImg);
    }

    /* 描边：形状不做。描边得烘进那张 SVG，粗细会跟着元素缩放、拉扁时横竖还不等粗，
       而且路径外半截会被 viewBox 裁掉——和矩形那种 CSS border 不是一回事，另议 */
    if (!el.shape) body.appendChild(strokeSection(el, set));

    /* 阴影：形状也要（走 filter: drop-shadow，跟不透明像素，不跟盒子） */
    body.appendChild(shadowSection(el, set));

    body.appendChild(layerSection(el));
  }

  /* ---------- 裁剪模式表单 ---------- */
  var CROP_RATIOS = [
    ['自由', 0], ['1:1', 1], ['4:3', 4 / 3], ['3:4', 3 / 4],
    ['3:2', 3 / 2], ['2:3', 2 / 3], ['16:9', 16 / 9], ['9:16', 9 / 16]
  ];

  function renderCropForm(body) {
    body.innerHTML = '';
    PS.inspector.fmtSync = null;

    var tip = document.createElement('div');
    tip.className = 'insp-empty';
    tip.style.cssText = 'padding:10px 2px;';
    tip.innerHTML = '裁剪模式：拖动裁剪窗移动位置，拖手柄调整大小，点击图像其他区域可快速挪窗。<b>Enter</b> 应用 · <b>Esc</b> 取消';
    body.appendChild(tip);

    var sec = section('比例');
    var grid = document.createElement('div');
    grid.className = 'ip-actions';
    grid.style.flexWrap = 'wrap';
    var cur = 0;
    CROP_RATIOS.forEach(function (r) {
      var b = toggleBtn(r[0], r[1] === cur, function () {
        cur = r[1];
        PS.crop.setRatio(r[1]);
        Array.prototype.forEach.call(grid.children, function (x) {
          x.style.borderColor = ''; x.style.color = ''; x.style.background = '';
        });
        b.style.borderColor = '#2f6bff'; b.style.color = '#2f6bff'; b.style.background = '#eef3ff';
      });
      if (r[1] === cur) { b.style.borderColor = '#2f6bff'; b.style.color = '#2f6bff'; b.style.background = '#eef3ff'; }
      grid.appendChild(b);
    });
    sec.appendChild(grid);
    body.appendChild(sec);

    var sec2 = section('裁剪窗');
    var info = document.createElement('div');
    info.className = 'ip-row';
    info.innerHTML = '<span class="lab">尺寸</span><span id="crop-size-info" style="color:#98a0ab">-</span>';
    sec2.appendChild(info);
    body.appendChild(sec2);

    var sec3 = document.createElement('div');
    sec3.className = 'insp-sec';
    var acts = document.createElement('div');
    acts.className = 'ip-actions';
    var okBtn = document.createElement('button');
    okBtn.textContent = '应用裁剪 (Enter)';
    okBtn.style.cssText = 'background:#2f6bff;color:#fff;border-color:#2f6bff;';
    okBtn.addEventListener('click', function () { PS.crop.confirm(); });
    var noBtn = document.createElement('button');
    noBtn.textContent = '取消 (Esc)';
    noBtn.addEventListener('click', function () { PS.crop.cancel(); });
    acts.appendChild(okBtn); acts.appendChild(noBtn);
    sec3.appendChild(acts);
    body.appendChild(sec3);
  }

  PS.formImage = { render: renderImageForm, renderCrop: renderCropForm };

})(window.PS = window.PS || {});
