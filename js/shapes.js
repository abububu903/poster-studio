/* ===== 形状库：单色 SVG → dataURL 图片元素；换主色=重生成 src ===== */
(function (PS) {
  'use strict';

  /* 每个形状：name 分类内展示名，vb 固有尺寸（= 图片元素 imgW/imgH），body 为 SVG 内容（fill 由外层 g 给） */
  var DEFS = {
    /* ---- 基础 ---- */
    rect:      { name: '矩形',   cat: '基础', vb: [200, 200], body: '<rect x="10" y="10" width="180" height="180"/>' },
    rrect:     { name: '圆角矩形', cat: '基础', vb: [200, 200], body: '<rect x="10" y="10" width="180" height="180" rx="32"/>' },
    circle:    { name: '圆形',   cat: '基础', vb: [200, 200], body: '<circle cx="100" cy="100" r="92"/>' },
    ellipse:   { name: '椭圆',   cat: '基础', vb: [240, 160], body: '<ellipse cx="120" cy="80" rx="112" ry="72"/>' },
    triangle:  { name: '三角形',  cat: '基础', vb: [200, 200], body: '<path d="M100 12 190 188 10 188Z"/>' },
    rtriangle: { name: '直角三角形', cat: '基础', vb: [200, 200], body: '<path d="M16 184 184 184 184 16Z"/>' },
    diamond:   { name: '菱形',   cat: '基础', vb: [200, 200], body: '<path d="M100 8 192 100 100 192 8 100Z"/>' },
    pentagon:  { name: '五边形',  cat: '基础', vb: [200, 200], body: '<path d="M100 10 190 76 156 182 44 182 10 76Z"/>' },
    hexagon:   { name: '六边形',  cat: '基础', vb: [200, 200], body: '<path d="M55 12 145 12 190 100 145 188 55 188 10 100Z"/>' },
    ring:      { name: '圆环',   cat: '基础', vb: [200, 200], body: '<path fill-rule="evenodd" d="M100 8a92 92 0 1 0 0 184 92 92 0 1 0 0-184Zm0 34a58 58 0 1 1 0 116 58 58 0 1 1 0-116Z"/>' },

    /* ---- 箭头 ---- */
    'arrow-r':    { name: '右箭头',  cat: '箭头', vb: [240, 160], body: '<path d="M12 56h132V20l84 60-84 60v-36H12Z"/>' },
    'arrow-l':    { name: '左箭头',  cat: '箭头', vb: [240, 160], body: '<path d="M228 56H96V20L12 80l84 60v-36h132Z"/>' },
    'arrow-u':    { name: '上箭头',  cat: '箭头', vb: [160, 240], body: '<path d="M56 228V96H20L80 12l60 84h-36v132Z"/>' },
    'arrow-d':    { name: '下箭头',  cat: '箭头', vb: [160, 240], body: '<path d="M56 12v132H20l60 84 60-84h-36V12Z"/>' },
    'arrow-h':    { name: '双向箭头', cat: '箭头', vb: [240, 160], body: '<path d="M64 52V16L4 80l60 64v-36h112v36l60-64-60-64v36Z"/>' },
    'arrow-curve':{ name: '弯曲箭头', cat: '箭头', vb: [200, 200], body: '<path d="M40 172c0-72 44-116 108-120V20l60 44-60 44V76c-44 4-72 36-76 96Z"/>' },
    'arrow-fat':  { name: '粗箭头',  cat: '箭头', vb: [200, 200], body: '<path d="M16 64h104V24l72 76-72 76v-40H16Z"/>' },
    chevron:   { name: '雪弗龙',  cat: '箭头', vb: [200, 200], body: '<path d="M56 12 164 100 56 188 20 152 92 100 20 48Z"/>' },

    /* ---- 装饰 ---- */
    star5:     { name: '五角星',  cat: '装饰', vb: [200, 200], body: '<path d="M100 8 123 72 190 74 136 116 156 182 100 142 44 182 64 116 10 74 77 72Z"/>' },
    star4:     { name: '四角星',  cat: '装饰', vb: [200, 200], body: '<path d="M100 4 118 82 196 100 118 118 100 196 82 118 4 100 82 82Z"/>' },
    burst:     { name: '爆炸贴',  cat: '装饰', vb: [200, 200], body: '<path d="M100 4 116 44 148 16 148 56 188 44 172 82 196 96 160 112 184 144 144 140 148 184 116 156 100 196 84 156 52 184 56 140 16 144 40 112 4 96 28 82 12 44 52 56 52 16 84 44Z"/>' },
    heart:     { name: '心形',   cat: '装饰', vb: [200, 200], body: '<path d="M100 184C40 140 8 104 8 66 8 36 30 16 58 16c18 0 32 8 42 24 10-16 24-24 42-24 28 0 50 20 50 50 0 38-32 74-92 118Z"/>' },
    cloud:     { name: '云朵',   cat: '装饰', vb: [240, 160], body: '<circle cx="70" cy="100" r="40"/><circle cx="120" cy="76" r="48"/><circle cx="176" cy="104" r="36"/><rect x="60" y="96" width="120" height="44" rx="22"/>' },
    bolt:      { name: '闪电',   cat: '装饰', vb: [200, 200], body: '<path d="M116 8 40 116h44L76 192l84-116h-48Z"/>' },
    moon:      { name: '月牙',   cat: '装饰', vb: [200, 200], body: '<path d="M138 16a88 88 0 1 0 0 168 72 72 0 0 1 0-168Z"/>' },
    plus:      { name: '加号',   cat: '装饰', vb: [200, 200], body: '<path d="M76 12h48v64h64v48h-64v64H76v-64H12V76h64Z"/>' },
    semi:      { name: '半圆',   cat: '装饰', vb: [200, 120], body: '<path d="M8 112a92 92 0 0 1 184 0Z"/>' },
    wave:      { name: '波浪',   cat: '装饰', vb: [240, 120], body: '<path d="M8 84c28-40 52-40 80 0s52 40 80 0 44-36 64-8v36H8Z"/>' },
    flower:    { name: '花朵',   cat: '装饰', vb: [200, 200], body: '<circle cx="100" cy="52" r="34"/><circle cx="148" cy="80" r="34"/><circle cx="148" cy="132" r="34"/><circle cx="100" cy="160" r="34"/><circle cx="52" cy="132" r="34"/><circle cx="52" cy="80" r="34"/><circle cx="100" cy="106" r="30"/>' },
    cross:     { name: '叉形',   cat: '装饰', vb: [200, 200], body: '<path d="M52 16 100 64 148 16 184 52 136 100 184 148 148 184 100 136 52 184 16 148 64 100 16 52Z"/>' },

    /* ---- 标签气泡 ---- */
    'bubble-r': { name: '圆角气泡', cat: '标签气泡', vb: [240, 180], body: '<path d="M24 12h192a16 16 0 0 1 16 16v96a16 16 0 0 1-16 16H96l-44 40v-40H24a16 16 0 0 1-16-16V28A16 16 0 0 1 24 12Z"/>' },
    'bubble-o': { name: '椭圆气泡', cat: '标签气泡', vb: [240, 180], body: '<ellipse cx="120" cy="80" rx="112" ry="68"/><path d="M84 138 68 176 120 150Z"/>' },
    'bubble-t': { name: '思考气泡', cat: '标签气泡', vb: [240, 180], body: '<ellipse cx="124" cy="76" rx="108" ry="64"/><circle cx="76" cy="150" r="16"/><circle cx="48" cy="172" r="10"/>' },
    tag:       { name: '标签',   cat: '标签气泡', vb: [240, 140], body: '<path fill-rule="evenodd" d="M12 70 76 12h152v116H76Zm72-16a16 16 0 1 0 0 32 16 16 0 0 0 0-32Z"/>' },
    ribbon:    { name: '缎带',   cat: '标签气泡', vb: [240, 140], body: '<path d="M36 20h168v80H36Z"/><path d="M36 36 4 60l32 24Z"/><path d="M204 36l32 24-32 24Z"/>' },
    badge:     { name: '徽章',   cat: '标签气泡', vb: [200, 200], body: '<path d="M100 4 122 22 150 12 160 40 188 44 184 72 200 96 180 118 186 146 158 154 150 182 122 174 100 194 78 174 50 182 42 154 14 146 20 118 0 96 16 72 12 44 40 40 50 12 78 22Z"/>' },
    quote:     { name: '引号',   cat: '标签气泡', vb: [200, 160], body: '<path d="M84 20C48 36 28 64 28 100c0 26 18 44 42 44s40-17 40-40c0-22-16-38-38-38-4 0-8 0-12 2 6-18 20-32 40-40Zm88 0c-36 16-56 44-56 80 0 26 18 44 42 44s40-17 40-40c0-22-16-38-38-38-4 0-8 0-12 2 6-18 20-32 40-40Z"/>' },
    bracket:   { name: '括弧',   cat: '标签气泡', vb: [120, 200], body: '<path d="M28 8h64v28H56v128h36v28H28Z"/>' },
    underline: { name: '笔刷下划线', cat: '标签气泡', vb: [240, 80], body: '<path d="M8 44c60-24 150-28 224-12l-4 24C152 44 68 50 12 68Z"/>' },
    corner:    { name: '角饰',   cat: '标签气泡', vb: [200, 200], body: '<path d="M12 12h176v28H40v148H12Z"/>' }
  };

  var CATS = ['基础', '箭头', '装饰', '标签气泡'];
  var DEFAULT_COLOR = '#2F6BFF';

  /* 非空 = 面板处于「替换为」态：点格子改的是这个元素，不在画布上新建。见 PS.shapePanel.openForReplace */
  var replaceId = null;

  function svgOf(def, fill) {
    /* preserveAspectRatio="none"：元素盒不是原比例时让画跟着盒子拉扁。
       默认值 meet 会把内容保比例居中，于是「左右拖拉形状」只有盒子在动、画不变。
       缩略图不受影响：那边是 object-fit:contain，盒子比例由 viewBox 撑住。 */
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + def.vb[0] + ' ' + def.vb[1] +
      '" width="' + def.vb[0] + '" height="' + def.vb[1] + '" preserveAspectRatio="none">';
    if (fill && typeof fill === 'object' && fill.type === 'linear' && fill.stops && fill.stops.length) {
      var angle = fill.angle || 0;
      var rad = angle * Math.PI / 180;
      var x1 = (0.5 - Math.sin(rad) * 0.5).toFixed(4);
      var y1 = (0.5 + Math.cos(rad) * 0.5).toFixed(4);
      var x2 = (0.5 + Math.sin(rad) * 0.5).toFixed(4);
      var y2 = (0.5 - Math.cos(rad) * 0.5).toFixed(4);
      svg += '<defs><linearGradient id="g" x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '">';
      fill.stops.slice().sort(function (a, b) { return a.offset - b.offset; }).forEach(function (s) {
        svg += '<stop offset="' + Math.round(s.offset * 100) + '%" stop-color="' + s.color + '"/>';
      });
      svg += '</linearGradient></defs><g fill="url(#g)">';
    } else {
      var color = (typeof fill === 'string') ? fill : DEFAULT_COLOR;
      svg += '<g fill="' + color + '">';
    }
    svg += def.body + '</g></svg>';
    return svg;
  }

  PS.shape = {
    defaultColor: DEFAULT_COLOR,
    count: function () { return Object.keys(DEFS).length; },

    src: function (id, fill) {
      var def = DEFS[id];
      if (!def) return '';
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgOf(def, fill || DEFAULT_COLOR));
    },

    /* 插入=普通图片元素 + shape 标记（换主色/渐变靠它重生成 src） */
    insert: function (id, fill) {
      var def = DEFS[id];
      if (!def) return null;
      var f = fill || DEFAULT_COLOR;
      return PS.image.add(PS.shape.src(id, f), def.vb[0], def.vb[1], { shape: { id: id, color: typeof f === 'string' ? f : DEFAULT_COLOR, fill: f } });
    },

    /* 换填充：支持纯色字符串或渐变对象，重生成 src */
    setFill: function (el, fill) {
      if (!el || !el.shape || !DEFS[el.shape.id]) return false;
      el.shape.fill = fill;
      if (typeof fill === 'string') el.shape.color = fill;
      PS.setSrc(el, PS.shape.src(el.shape.id, fill));
      return true;
    },

    /* 兼容旧接口：换主色 */
    recolor: function (el, color) {
      return PS.shape.setFill(el, color);
    },

    /* 形状的 src 是派生数据（shape.id + 填充算出来的），存档里存的是生成那一刻的串。
       老项目存的是没有 preserveAspectRatio 的版本，那些形状照样拉不动，
       所以加载时统一重生成一遍；串没变就不动，免得白换 srcId 惊动图片池。 */
    syncSrc: function (el) {
      if (!el || el.type !== 'image' || !el.shape || !DEFS[el.shape.id]) return false;
      var src = PS.shape.src(el.shape.id, el.shape.fill !== undefined ? el.shape.fill : el.shape.color);
      if (src === el.src) return false;
      PS.setSrc(el, src);
      return true;
    },

    syncAll: function () {
      var n = 0;
      (PS.state.elements || []).forEach(function (el) { if (PS.shape.syncSrc(el)) n++; });
      return n;
    },

    /* 换形状：只换轮廓，位置/尺寸/旋转/填充/透明/阴影都留着。
       固有尺寸跟着新形状走，裁剪窗必须一起重置——不同形状的 viewBox 不一样。 */
    swap: function (el, id) {
      var def = DEFS[id];
      if (!el || !el.shape || !def || el.type !== 'image') return false;
      el.shape.id = id;
      el.imgW = def.vb[0]; el.imgH = def.vb[1];
      el.crop = { x: 0, y: 0, w: def.vb[0], h: def.vb[1] };
      PS.shape.syncSrc(el);
      return true;
    },

    renderList: function (host) {
      CATS.forEach(function (cat) {
        var h = document.createElement('div');
        h.className = 'tpl-sec';
        h.textContent = cat;
        host.appendChild(h);
        var g = document.createElement('div');
        g.className = 'tpl-shgrid';
        Object.keys(DEFS).forEach(function (id) {
          var def = DEFS[id];
          if (def.cat !== cat) return;
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'tpl-shape';
          b.title = def.name;
          var im = document.createElement('img');
          im.src = PS.shape.src(id, '#5b6472');
          im.alt = def.name;
          b.appendChild(im);
          var 目标 = replaceId && PS.byId(replaceId);
          b.classList.toggle('is-current', !!(目标 && 目标.shape && 目标.shape.id === id));
          b.addEventListener('click', function () {
            var t = replaceId && PS.byId(replaceId);
            if (t && t.shape) {
              PS.shape.swap(t, id);
              PS.view.renderAll();
              PS.history.commit();
              PS.bus.emit('inspector-refresh');
            } else {
              PS.shape.insert(id);
            }
            PS.shapePanel.close();
          });
          g.appendChild(b);
        });
        host.appendChild(g);
      });
    }
  };

  /* ---- 形状面板：独立一路，入口是侧栏「形状」，与模板面板互斥 ---- */
  var panel, list, btn, head;

  function render() {
    if (!list) return;
    list.innerHTML = '';
    PS.shape.renderList(list);
  }

  function setOpen(on) {
    panel.hidden = !on;
    btn.classList.toggle('is-open', on);
    /* 标题是 .tpl-head 的第一个文本节点，× 按钮挂在它后面，只能改 nodeValue */
    if (head && head.firstChild && head.firstChild.nodeType === 3) {
      head.firstChild.nodeValue = (on && replaceId) ? '替换为' : '图形';
    }
    if (on) render();
  }

  PS.shapePanel = {
    open: function () { replaceId = null; if (PS.tpl) PS.tpl.close(); if (PS.materialPanel) PS.materialPanel.close(); setOpen(true); },
    /* 双击形状进来的：点格子换的是这个元素，不新建 */
    openForReplace: function (id) {
      var el = PS.byId(id);
      if (!el || !el.shape) return false;
      replaceId = id;
      if (PS.tpl) PS.tpl.close();
      if (PS.materialPanel) PS.materialPanel.close();
      setOpen(true);
      return true;
    },
    close: function () { replaceId = null; setOpen(false); },
    isOpen: function () { return !!panel && !panel.hidden; },
    replacing: function () { return replaceId; },
    toggle: function () {
      if (!panel.hidden) { PS.shapePanel.close(); return; }
      PS.shapePanel.open();
    }
  };

  document.addEventListener('DOMContentLoaded', function () {
    panel = document.getElementById('shape-panel');
    list = document.getElementById('shape-list');
    btn = document.getElementById('btn-shape');
    if (!panel || !btn) return;
    head = panel.querySelector('.tpl-head');
    btn.addEventListener('click', function () { PS.shapePanel.toggle(); });
    PS.ui.panelClose(head, function () { PS.shapePanel.close(); });
  });
})(window.PS = window.PS || {});
