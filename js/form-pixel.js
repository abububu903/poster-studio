/* ===== 像素编辑模式属性面板 ===== */
(function (PS) {
  'use strict';

  /* 表单公共件与控件在 js/ui.js，这里只留本模块用到的别名 */
  var row = PS.ui.row, section = PS.ui.section, toggleBtn = PS.ui.toggleBtn,
    colorInput = PS.ui.colorInput, rangeInput = PS.ui.rangeInput, checkInput = PS.ui.checkInput,
    collapsedSecs = PS.ui.collapsedSecs;   /* 折叠态和表单共用同一份 */


  /* ---------- 像素编辑模式表单 ---------- */
  /* 上一次「整图换色→笔刷不可用」状态，用于只在模式切换时自动收展 */
  var brushModeOff = null;

  var PX_TOOLS = [
    ['mosaic', '马赛克'], ['blur', '模糊'], ['stamp', '图章'], ['recolor', '换色']
  ];

  function renderPixelForm(body) {
    body.innerHTML = '';
    PS.inspector.fmtSync = null;
    var st = PS.pixel.state() || { tool: 'mosaic', size: 40, block: 10 };
    var rc = PS.pixel.rc.state() || { srcs: [], tol: 26, target: '#ffffff', scopeAll: true, hits: 0 };

    var tip = document.createElement('div');
    tip.className = 'insp-empty';
    tip.style.cssText = 'padding:10px 2px;';
    tip.innerHTML = '像素编辑：画布上只显示这张图，直接涂抹。<b>Enter</b> 写回原图 · <b>Esc</b> 取消（写回后可 ⌘Z 撤销）';
    body.appendChild(tip);

    var sec = section('工具');
    var grid = document.createElement('div');
    grid.className = 'ip-actions';

    function syncBrushSec() {
      var secB = body.querySelector('[data-brush-sec]');
      if (!secB) return;
      var s = PS.pixel.rc.state();
      var off = st.tool === 'recolor' && !!s && s.scopeAll;
      secB.classList.toggle('is-brush-off', off);
      /* 整图换色时笔刷收起，勾选圈定后自动展开；同一模式内用户手动开合不被覆盖 */
      if (off !== brushModeOff) {
        brushModeOff = off;
        collapsedSecs['笔刷'] = off;
        secB.classList.toggle('collapsed', off);
      }
    }

    function paintTools() {
      Array.prototype.forEach.call(grid.children, function (b) {
        var on = b.dataset.tool === st.tool;
        b.style.borderColor = on ? '#2f6bff' : '';
        b.style.color = on ? '#2f6bff' : '';
        b.style.background = on ? '#eef3ff' : '';
      });
      var grow = body.querySelector('.ip-row[data-row="block"]');
      if (grow) grow.style.display = st.tool === 'mosaic' ? '' : 'none';
      var rcSec = body.querySelector('[data-rc-sec]');
      if (rcSec) rcSec.style.display = st.tool === 'recolor' ? '' : 'none';
      /* 圈定勾选只对换色有意义：马赛克/模糊/图章下不显示 */
      var sc = body.querySelector('[data-rc="scope"]');
      if (sc) sc.style.display = st.tool === 'recolor' ? '' : 'none';
      syncBrushSec();
    }

    PX_TOOLS.forEach(function (t) {
      var b = toggleBtn(t[1], t[0] === st.tool, function () {
        st.tool = t[0];
        PS.pixel.set({ tool: t[0] });
        paintTools();
        syncRc();
      });
      b.dataset.tool = t[0];
      grid.appendChild(b);
    });
    sec.appendChild(grid);
    body.appendChild(sec);

    /* ---- 换色：吸色 → 容差 → 目标色，整图或涂抹圈内生效 ---- */
    var secR = section('换色', null,
      '在图上<b>点击吸色</b>（可连点多个，最多 6 个，鼠标旁有放大镜），调<b>容差</b>看命中范围，实时预览。<br>' +
      '勾选「笔刷」标题旁的<b>只在涂抹圈内换色</b>后：<b>拖动涂抹</b>蓝色范围，<b>Alt+点击</b>仍可吸色。<br>' +
      '换色只改命中的像素，<b>Enter</b> 写回原图后可 ⌘Z 撤销。');
    secR.dataset.rcSec = '1';

    var srcRow = document.createElement('div');
    srcRow.className = 'ip-row';
    srcRow.innerHTML = '<span class="lab">源色</span>';
    var chips = document.createElement('div');
    chips.className = 'rc-chips';
    chips.dataset.rc = 'srcs';
    srcRow.appendChild(chips);
    secR.appendChild(srcRow);

    var tolRow = row('容差', rangeInput(rc.tol, 0, 100, 1, function (v) {
      PS.pixel.rc.set({ tol: v });
    }));
    secR.appendChild(tolRow);
    secR.appendChild(row('目标', colorInput(rc.target, function (v) {
      PS.pixel.rc.set({ target: v });
    })));
    var hitsRow = document.createElement('div');
    hitsRow.className = 'ip-row';
    hitsRow.innerHTML = '<span class="lab">命中</span><span data-rc="hits">0 px</span>';
    secR.appendChild(hitsRow);

    var rcActs = document.createElement('div');
    rcActs.className = 'ip-actions';
    var applyBtn = document.createElement('button');
    applyBtn.textContent = '应用换色';
    applyBtn.addEventListener('click', function () { PS.pixel.rc.apply(); });
    var revertBtn = document.createElement('button');
    revertBtn.textContent = '恢复换色前';
    revertBtn.addEventListener('click', function () { PS.pixel.rc.revert(); syncRc(); });
    var clrBtn = document.createElement('button');
    clrBtn.textContent = '清空源色';
    clrBtn.addEventListener('click', function () { PS.pixel.rc.set({ clearSrcs: 1 }); syncRc(); });
    var clrMask = document.createElement('button');
    clrMask.textContent = '清空涂抹';
    clrMask.addEventListener('click', function () { PS.pixel.rc.set({ clearMask: 1 }); });
    rcActs.appendChild(applyBtn); rcActs.appendChild(revertBtn);
    rcActs.appendChild(clrBtn); rcActs.appendChild(clrMask);
    secR.appendChild(rcActs);
    body.appendChild(secR);

    /* 笔刷排在换色之后：常用的是「工具 → 换色参数」，笔刷大小是次要调节。
       圈定开关放「笔刷」标题旁：它决定笔刷能不能用，属于模式开关而非常规参数 */
    var scopeCheck = checkInput(!rc.scopeAll, '只在涂抹圈内换色', function (on) {
      PS.pixel.rc.set({ scopeAll: !on });
      syncRc();
    });
    scopeCheck.className += ' ip-check-head';
    scopeCheck.dataset.rc = 'scope';
    var brushOffNow = st.tool === 'recolor' && rc.scopeAll;
    if (brushOffNow !== brushModeOff) {
      brushModeOff = brushOffNow;
      collapsedSecs['笔刷'] = brushOffNow;
    }
    var sec2 = section('笔刷', scopeCheck,
      '<b>大小</b>：按当前图片的分辨率计（不是屏幕像素）。<br>' +
      '<b>粒度</b>：仅马赛克用，值越大块越粗。<br>' +
      '<b>图章</b>：按住 Alt 点击一处取样，再涂抹把取样内容盖到目标上。<br>' +
      '<b>换色</b>：整图换色不用笔刷，勾选右侧「只在涂抹圈内换色」后笔刷用于圈定范围。');
    sec2.dataset.brushSec = '1';
    sec2.appendChild(row('大小', rangeInput(st.size, 4, 300, 2, function (v) {
      st.size = v; PS.pixel.set({ size: v });
    })));
    var blockRow = row('粒度', rangeInput(st.block, 2, 48, 1, function (v) {
      st.block = v; PS.pixel.set({ block: v });
    }));
    blockRow.dataset.row = 'block';
    sec2.appendChild(blockRow);
    body.appendChild(sec2);

    var sec3 = document.createElement('div');
    sec3.className = 'insp-sec';
    var acts = document.createElement('div');
    acts.className = 'ip-actions';
    var okBtn = document.createElement('button');
    okBtn.textContent = '应用 (Enter)';
    okBtn.style.cssText = 'background:#2f6bff;color:#fff;border-color:#2f6bff;';
    okBtn.addEventListener('click', function () { PS.pixel.confirm(); });
    var noBtn = document.createElement('button');
    noBtn.textContent = '取消 (Esc)';
    noBtn.addEventListener('click', function () { PS.pixel.cancel(); });
    acts.appendChild(okBtn); acts.appendChild(noBtn);
    sec3.appendChild(acts);
    body.appendChild(sec3);

    function syncRc() {
      var s = PS.pixel.rc.state();
      if (!s) return;
      chips.innerHTML = '';
      if (!s.srcs.length) {
        var none = document.createElement('span');
        none.style.cssText = 'font-size:11px;color:#98a0ab';
        none.textContent = '未取色';
        chips.appendChild(none);
      }
      s.srcs.forEach(function (hex, i) {
        var c = document.createElement('button');
        c.type = 'button';
        c.className = 'rc-chip';
        c.style.background = hex;
        c.title = hex + '（点击移除）';
        c.addEventListener('click', function () { PS.pixel.rc.set({ removeSrc: i }); syncRc(); });
        chips.appendChild(c);
      });
      var hn = secR.querySelector('[data-rc="hits"]');
      if (hn) hn.textContent = s.hits.toLocaleString() + ' px' + (s.scopeAll ? '（整图）' : '（涂抹圈内）');
      var sc = body.querySelector('[data-rc="scope"] input');   /* 圈定开关在「笔刷」标题旁 */
      if (sc) sc.checked = !s.scopeAll;
      var ti = secR.querySelector('input[type="color"]');
      if (ti) ti.value = s.target;
      var tg = secR.querySelector('input[type="range"]');
      if (tg) tg.value = s.tol;
      syncBrushSec();
    }
    PS.__rcSync = syncRc;
    paintTools();
    syncRc();
  }

  PS.formPixel = { render: renderPixelForm };

})(window.PS = window.PS || {});
