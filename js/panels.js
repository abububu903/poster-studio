/* ===== 面板：左工具栏 / 右属性面板 / 顶栏 / 键盘 ===== */
(function (PS) {
  'use strict';

  /* 通用控件与公共分区在 js/ui.js，这里只留本模块用到的别名 */
  var $ = PS.ui.$,
    row = PS.ui.row, section = PS.ui.section, pair = PS.ui.pair,
    numInput = PS.ui.numInput, colorInput = PS.ui.colorInput, toggleBtn = PS.ui.toggleBtn,
    fontSelect = PS.ui.fontSelect, rgbToHex = PS.ui.rgbToHex, setPath = PS.ui.setPath,
    hideTip = PS.ui.hideTip,
    posRow = PS.ui.posRow, sizeRow = PS.ui.sizeRow, rotationRow = PS.ui.rotationRow,
    rotationRadiusRow = PS.ui.rotationRadiusRow,
    opacityRow = PS.ui.opacityRow, strokeSection = PS.ui.strokeSection,
    shadowSection = PS.ui.shadowSection, layerSection = PS.ui.layerSection;

  /* 拖动、方向键、画笔每帧都会发 inspector-refresh，面板整体重建跟着跑会吃掉帧预算；
     一帧最多刷一次，肉眼无差别 */
  var inspPending = false;
  function scheduleInspector() {
    if (inspPending) return;
    inspPending = true;
    requestAnimationFrame(function () {
      inspPending = false;
      renderInspector();
      PS.commands.updateActions();
    });
  }

  /* ---------- 右侧属性面板 ---------- */
  function renderInspector() {
    var body = $('insp-body');
    hideTip();          /* 锚点会被重建，悬浮说明必须一起收掉 */
    var els = PS.selected();
    /* 像素编辑中：面板只承载像素工具，刷新不能把它换成图片属性面板 */
    if (PS.pixel && PS.pixel.isActive()) {
      $('insp-title').hidden = false;
      body.innerHTML = ''; PS.formPixel.render(body); return;
    }
    body.innerHTML = '';
    PS.inspector.fmtSync = null;

    if (els.length > 1) {
      $('insp-title').hidden = false;
      renderMultiForm(body, els);
      mountTplSection(body);
      return;
    }
    var el = PS.sel && PS.byId(PS.sel);

    if (!el) {
      /* 什么都没选就没有「属性」可看：整块（标题 + 那段灰色上手提示）撤掉，
         右栏只剩顶部的画布设置和下面的「保存为整版模板 / 更新模板」。 */
      $('insp-title').hidden = true;
    } else {
      $('insp-title').hidden = false;
      if (el.type === 'rect') renderRectForm(body, el);
      else if (el.type === 'text') renderTextForm(body, el);
      else if (el.type === 'image') PS.formImage.render(body, el);
    }

    /* 「模板」分区常驻在面板底部：整版拆成多个组件后，选中态几乎总是「页内某个组件」，
       入口不能只挂在空选中那一支（用户定的口径：套用后即编辑，编辑中随时能写回）。 */
    mountTplSection(body);
  }

  /* 一块面板只挂一枚「模板」分区：挂整版还是组件由 PS.tpl.sectionKind() 定，
     两块同挂会互相抢录入行的 focus。必须先挂进面板再填内容：
     saveSection 里会给输入框 focus，节点没进文档就聚焦不上。 */
  function mountTplSection(body) {
    if (!PS.tpl || !PS.tpl.sectionKind) return;
    var tplSec = section('模板');
    body.appendChild(tplSec);
    PS.tpl.saveSection(tplSec, PS.tpl.sectionKind() === 'component');
  }

  /* ---------- 多选表单：整组坐标 + 编组/解组 + 复制/删除 ---------- */
  function renderMultiForm(body, els) {
    var bb = PS.groupBBox();
    var gi = PS.selGroupInfo();

    /* 过去这里有一段「已选中 N 个元素…拖动任一/⌥+点击/双击就地编辑」的灰字，
       按用户要求撤掉：多选要看的就只是坐标和对齐，操作方式不该占掉半屏。 */
    var sec = section('选中位置');
    var moveGroup = function (axis, v, commit) {
      var d = v - bb[axis];
      els.forEach(function (e) { e[axis] = Math.round(e[axis] + d); });
      els.forEach(function (e) { PS.view.updateEl(e.id); });
      bb = PS.groupBBox();
      if (commit) PS.history.commit();
    };
    sec.appendChild(row('坐标', pair('X', 'Y',
      numInput(Math.round(bb.x), { onSet: function (v, c) { moveGroup('x', v, c); } }),
      numInput(Math.round(bb.y), { onSet: function (v, c) { moveGroup('y', v, c); } })
    )));
    var sizerow = document.createElement('div');
    sizerow.className = 'ip-row';
    sizerow.innerHTML = '<span class="lab">范围</span><span style="color:#98a0ab">' +
      Math.round(bb.w) + ' × ' + Math.round(bb.h) + '</span>';
    sec.appendChild(sizerow);

    /* 对齐：图标条。名称只留在 title 里，面板上不占字 */
    var alignRow = document.createElement('div');
    alignRow.className = 'ip-row';
    alignRow.innerHTML = '<span class="lab">对齐</span>';
    var alignBtns = document.createElement('div');
    alignBtns.className = 'ip-align';
    [
      ['left', '左对齐', '<path d="M4 3v18"/><rect x="7.5" y="8" width="12.5" height="8" rx="1.5"/>'],
      ['hcenter', '水平居中', '<path d="M12 3v18" stroke-dasharray="2 3"/><rect x="6" y="8" width="12" height="8" rx="1.5"/>'],
      ['right', '右对齐', '<path d="M20 3v18"/><rect x="4" y="8" width="12.5" height="8" rx="1.5"/>'],
      ['top', '顶对齐', '<path d="M3 4h18"/><rect x="8" y="7.5" width="8" height="12.5" rx="1.5"/>'],
      ['vcenter', '垂直居中', '<path d="M3 12h18" stroke-dasharray="2 3"/><rect x="8" y="6" width="8" height="12" rx="1.5"/>'],
      ['bottom', '底对齐', '<path d="M3 20h18"/><rect x="8" y="4" width="8" height="12.5" rx="1.5"/>']
    ].forEach(function (a) {
      var b = document.createElement('button');
      b.type = 'button';
      b.title = a[1];
      b.dataset.align = a[0];
      b.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">' + a[2] + '</svg>';
      b.addEventListener('click', function () {
        if (PS.interaction) PS.interaction.alignSel(a[0]);
      });
      alignBtns.appendChild(b);
    });
    alignRow.appendChild(alignBtns);
    sec.appendChild(alignRow);

    body.appendChild(sec);
  }

  function renderRectForm(body, el) {
    var set = function (keyPath, val, commit, extra) {
      setPath(el, keyPath, val);
      PS.view.updateEl(el.id);
      if (extra) extra();
      if (commit) PS.history.commit();
    };

    /* 位置与尺寸 */
    var sec1 = section('位置与尺寸');
    sec1.appendChild(posRow(el, set));
    sec1.appendChild(sizeRow(el, set));
    sec1.appendChild(rotationRadiusRow(el, set));
    body.appendChild(sec1);

    /* 填充 */
    var sec2 = section('填充');
    var fillBtn = document.createElement('button');
    fillBtn.className = 'fp-trigger';
    var fillSw = document.createElement('span');
    fillSw.className = 'fp-swatch';
    fillSw.style.background = PS.fillToCSS(el.fill);
    fillBtn.appendChild(fillSw);
    fillBtn.addEventListener('click', function () {
      PS.fillPicker.open(el, fillBtn, function (v, c) { set('fill', v, c); });
    });
    sec2.appendChild(row('颜色', fillBtn));
    sec2.appendChild(opacityRow(el, set));
    body.appendChild(sec2);

    /* 描边 */
    body.appendChild(strokeSection(el, set));
    body.appendChild(shadowSection(el, set));
    body.appendChild(layerSection(el));
  }

  function renderTextForm(body, el) {
    var set = function (keyPath, val, commit) {
      /* 整框属性要重建这个元素的节点：编辑中的话先收尾（end 会把 DOM 内容写回模型），
         否则 editId 挂在已销毁的节点上，全局快捷键会被编辑态吞掉 */
      if (PS.text.editingId() === el.id) PS.text.end();
      setPath(el, keyPath, val);
      PS.view.updateEl(el.id);
      if (commit) PS.history.commit();
    };

    /* 位置与尺寸 */
    var sec1 = section('位置与尺寸');
    sec1.appendChild(posRow(el, set));
    sec1.appendChild(row('宽度', numInput(Math.round(el.w), { min: 20, onSet: function (v, c) { set('w', v, c); } })));
    var hrow = document.createElement('div');
    hrow.className = 'ip-row';
    hrow.innerHTML = '<span class="lab">高度</span><span style="color:#98a0ab">随内容自适应</span>';
    sec1.appendChild(hrow);
    sec1.appendChild(rotationRow(el, set));
    body.appendChild(sec1);

    /* 文字样式：编辑态有选区时作用于选区（局部），否则作用于整框 */
    /* 读本机字体的入口放在这一行的标题右侧（用户口径：不占正文一行、蓝字、读完文案不变）。
       常用那两项不再够用的问题由它解决，见 js/local-fonts.js */
    var sec2 = section('文字样式', PS.localFonts.button(function () {
      PS.bus.emit('inspector-refresh');
    }));
    var fontCtl = fontSelect(el.style.font, function (v, c) {
      if (PS.text.editingId() === el.id) {
        var st = PS.text.localState();
        if (st === 'local') {
          /* 与整框渲染取同一个写法（js/view.js 带 sans-serif 兜底），只改选区时字形回退
             行为才跟整框换字体一致 */
          PS.text.applyProp('font-family', '"' + v + '", sans-serif', c);
          return;
        }
        if (st === 'stale') { PS.bus.emit('inspector-refresh'); return; }
      }
      set('style.font', v, c);
    });
    fontCtl.dataset.role = 'text-font';
    /* 下拉展开同样会让编辑区失焦、选区折叠：按下瞬间先把目标锁死 */
    fontCtl.addEventListener('mousedown', function () {
      if (PS.text.editingId() === el.id) PS.text.latchSelection();
    });
    sec2.appendChild(row('字体', fontCtl));

    /* commitOnly：字号是逐字符敲的，中间值（36→80 途中的 3）不能刷进选区 */
    var sizeCtl = numInput(el.style.size, { min: 8, max: 400, commitOnly: true,
      onSet: function (v, c) {
      if (PS.text.editingId() === el.id) {
        var st = PS.text.localState();
        /* 有选区→只改选区；按下时锁过选区但已不可用→什么都不改（悄悄改到没选中的
           那段，比这次没生效更难解释），只把面板回正 */
        if (st === 'local') { PS.text.applyProp('font-size', v + 'px', c); return; }
        if (st === 'stale') { PS.bus.emit('inspector-refresh'); return; }
      }
      set('style.size', v, c);
    } });
    sizeCtl.dataset.role = 'text-size';
    /* 按下瞬间锁定选区：赶在浏览器因失焦把编辑区选区折叠之前定死这次操作的目标 */
    sizeCtl.addEventListener('mousedown', function () {
      if (PS.text.editingId() === el.id) PS.text.latchSelection();
    });
    sec2.appendChild(row('字号', sizeCtl));

    var colorCtl = colorInput(el.style.color, function (v, c) {
      if (PS.text.editingId() === el.id) {
        var st = PS.text.localState();
        /* 实时：取色器拖动过程中立即作用于选区；c=true 表示松手，撤销粒度按次算 */
        if (st === 'local') { PS.text.applyColor(v, c); return; }
        if (st === 'stale') { PS.bus.emit('inspector-refresh'); return; }
      }
      set('style.color', v, c);
    });
    colorCtl.dataset.role = 'text-color';
    /* 按下瞬间锁定选区，保证局部改色拿到的是用户拖好的范围 */
    colorCtl.addEventListener('mousedown', function () {
      if (PS.text.editingId() === el.id) PS.text.latchSelection();
    });
    sec2.appendChild(row('颜色', colorCtl));
    sec2.appendChild(opacityRow(el, set));

    /* [execCommand, 标签, 块级style键, 按钮字形] */
    var FMT = [
      ['bold', 'B', 'bold', ''],
      ['italic', 'I', 'italic', 'italic'],
      ['underline', 'U', 'underline', 'underline'],
      ['strikeThrough', 'S', 'strike', 'strike']
    ];
    var FMT_STATE = { bold: 'bold', italic: 'italic', underline: 'underline', strikeThrough: 'strike' };
    var tbRow = document.createElement('div');
    tbRow.className = 'ip-actions';
    FMT.forEach(function (f) {
      var b = toggleBtn(f[1], !!el.style[f[2]], function () {
        if (PS.text.editingId() === el.id) {
          var st = PS.text.localState();
          if (st === 'local') { PS.text.exec(f[0]); return; }
          if (st === 'stale') { PS.bus.emit('inspector-refresh'); return; }
        }
        if (PS.text.editingId() === el.id) PS.text.end();   /* 整框开关要重建节点 */
        el.style[f[2]] = !el.style[f[2]]; PS.view.updateEl(el.id); PS.history.commit(); renderInspector();
      }, f[3]);
      b.dataset.cmd = f[0];
      /* 编辑态下按住按钮不抢焦点，保持编辑节点内的选区；同时锁定选区兜底 */
      b.addEventListener('mousedown', function (e) {
        if (PS.text.editingId() === el.id) { PS.text.latchSelection(); e.preventDefault(); }
      });
      tbRow.appendChild(b);
    });
    sec2.appendChild(tbRow);

    var alRow = document.createElement('div');
    /* 对齐行下面补一行间距：它和「行距」原来贴在一起，两行按钮 + 两行数字看着是一坨 */
    alRow.className = 'ip-actions ip-actions-pad';
    [['左', 'left'], ['中', 'center'], ['右', 'right'], ['两端', 'justify']].forEach(function (a) {
      alRow.appendChild(toggleBtn(a[0], el.style.align === a[1], function () {
        if (PS.text.editingId() === el.id) PS.text.end();   /* 同上：对齐是整框属性，会重建节点 */
        el.style.align = a[1]; PS.view.updateEl(el.id); PS.history.commit(); renderInspector();
      }));
    });
    sec2.appendChild(alRow);

    sec2.appendChild(row('行距', numInput(el.style.lineH, { min: 0.5, max: 4, step: 0.05, onSet: function (v, c) { set('style.lineH', v, c); } })));
    sec2.appendChild(row('字距', numInput(el.style.letterSp, { min: -10, max: 40, step: 0.5, onSet: function (v, c) { set('style.letterSp', v, c); } })));

    /* 按钮/色块状态同步：有选区反映选区局部状态，无选区反映整框状态 */
    function syncFmtState() {
      var st = PS.text.partialState();
      FMT.forEach(function (f) {
        var b = body.querySelector('button[data-cmd="' + f[0] + '"]');
        if (!b) return;
        var on = st ? !!st[FMT_STATE[f[0]]] : !!el.style[f[2]];
        b.style.borderColor = on ? '#2f6bff' : '';
        b.style.color = on ? '#2f6bff' : '';
        b.style.background = on ? '#eef3ff' : '';
      });
      /* 用户正在这个框里打字时不覆盖：点进输入框会让编辑区选区折叠，
         进而触发一次同步，把人家刚敲进去的数字改回整框值 */
      var editing = function (i) { return i && document.activeElement !== i; };
      var ci = body.querySelector('input[data-role="text-color"]');
      if (ci && st && st.color && editing(ci)) {
        var hex = rgbToHex(st.color);
        if (hex) ci.value = hex;
      }
      var si = body.querySelector('input[data-role="text-size"]');
      if (si && st && st.fontSize && editing(si)) si.value = Math.round(st.fontSize);
      /* 字体下拉跟着选区走：不然选区是楷体、框里显示整框的宋体，用户看不出改的是哪段 */
      var fsi = body.querySelector('[data-role="text-font"] select');
      if (fsi && st && st.fontFamily && editing(fsi)) {
        var first = st.fontFamily.split(',')[0].replace(/^["']|["']$/g, '').trim();
        if (PS.FONTS.some(function (f) { return f.css === first; }) ||
            (PS.localFonts && PS.localFonts.has(first))) fsi.value = first;
      }
    }
    PS.inspector.fmtSync = syncFmtState;
    syncFmtState();

    body.appendChild(sec2);

    body.appendChild(shadowSection(el, set));
    body.appendChild(layerSection(el));
  }

  /* ---------- 导出接口 ---------- */
  PS.inspector = { fmtSync: null };
  PS.panels = {
    /* 供模板套用等外部整体改动画布的操作回刷「画布」分组 */
    syncCanvas: function () { PS.canvasPanel.sync(); },
    init: function () {
      $('tool-rect').addEventListener('click', PS.commands.insertRect);
      $('tool-text').addEventListener('click', PS.commands.insertText);
      $('tool-image').addEventListener('click', function () { $('file-image').click(); });
      $('file-image').addEventListener('change', function () {
        if (this.files && this.files.length) PS.image.insertFiles(this.files);
        this.value = '';
      });
      /* 粘贴图片文件插入 */
      document.addEventListener('paste', function (e) {
        if (PS.text.editingId() || PS.commands.isTyping(e.target)) return;
        if (PS.crop && PS.crop.isActive()) return;
        if (PS.pixel && PS.pixel.isActive()) return;
        var f = e.clipboardData && e.clipboardData.files;
        if (f && f.length) { e.preventDefault(); PS.image.insertFiles(f); }
      });
      PS.commands.initActions();
      PS.canvasPanel.init();
      PS.topbar.init();
      PS.keyboard.init();
      PS.bus.on('selection', renderInspector);
      PS.bus.on('inspector-refresh', scheduleInspector);
      PS.bus.on('text-selchange', function () { if (PS.inspector.fmtSync) PS.inspector.fmtSync(); });
      PS.bus.on('crop-start', function () { PS.formImage.renderCrop($('insp-body')); });
      PS.bus.on('crop-end', renderInspector);
      PS.bus.on('pixel-start', function () { PS.formPixel.render($('insp-body')); });
      PS.bus.on('pixel-end', renderInspector);
      PS.bus.on('pixel-rc', function () { if (PS.__rcSync) PS.__rcSync(); });
      PS.bus.on('crop-update', function (d) {
        var n = $('crop-size-info');
        if (n) n.textContent = d.rect.w + ' × ' + d.rect.h + ' px';
      });
      PS.bus.on('state-reload', function () {
        /* 模型已被快照替换：编辑中的那份 DOM 内容不再写回，否则撤销看起来没生效，
           而且模式状态会挂在已不属于本元素的节点上吞掉全部快捷键 */
        PS.closeModes();
        PS.selIds = PS.selIds.filter(function (id) { return !!PS.byId(id); });
        PS.sel = PS.selIds.length === 1 ? PS.selIds[0] : null;
        PS.view.renderAll();
        renderInspector();
        PS.canvasPanel.sync();
      });
      renderInspector();
      PS.canvasPanel.sync();
    }
  };
})(window.PS = window.PS || {});
