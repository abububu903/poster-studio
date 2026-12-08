/* ===== 右侧面板顶部的画布设置 ===== */
(function (PS) {
  'use strict';

  /* 只用到 id 取元素，表单控件都在 js/ui.js */
  var $ = PS.ui.$;

  /* 改画布尺寸会整层重建节点：正在编辑的文字要先收尾（end 把 DOM 内容写回模型），
     否则 editId 挂在已销毁的节点上，⌘Z/Delete 全灭。像素和裁剪不用管 —— 它们
     在 renderAll 后由 view.js 调 refocus 贴回去，取消反而会丢掉用户画了一半的活。 */
  function leaveTextEdit() {
    if (PS.text && PS.text.editingId()) PS.text.end();
  }

  function initCanvasPanel() {
    var sel = $('canvas-preset');
    PS.SIZE_PRESETS.forEach(function (p, i) {
      var o = document.createElement('option');
      o.value = i; o.textContent = p.label;
      sel.appendChild(o);
    });
    sel.addEventListener('change', function () {
      var p = PS.SIZE_PRESETS[sel.value];
      if (!p || !p.w) { return; } /* 自定义：不改变当前尺寸 */
      leaveTextEdit();
      PS.state.canvas.width = p.w;
      PS.state.canvas.height = p.h;
      PS.view.renderAll(true);
      syncCanvasInputs();
      PS.history.commit();
    });

    /* 高度上限比宽度宽松（长图海报是真实需求），但不能没有上限：
       导出走 canvas 栅格化，边长 × 倍数 超浏览器上限会得到空白图或抛错 */
    [['canvas-w', 'width', 100, 6000], ['canvas-h', 'height', 100, 12000]].forEach(function (cfg) {
      var i = $(cfg[0]);
      /* 这两个框是 index.html 里的静态 input，走不到 js/ui.js 的 numInput 那套收手处理，
         于是缺了它两条既有的行为：不在 form 里的数字框按回车不发 change（实测敲完回车
         焦点还在框里、画布没动），以及不选全就敲值会拼成 1000820 这种数。回车转成失焦，
         让既有的 change 那条路去提交；blur 放到下一个任务里，跟 numInput 保持一致。 */
      i.addEventListener('focus', function () { i.select(); });
      i.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        setTimeout(function () { i.blur(); }, 0);
      });
      i.addEventListener('change', function () {
        var v = parseInt(i.value, 10);
        if (isNaN(v)) { syncCanvasInputs(); return; }
        v = PS.geom.clamp(v, cfg[2], cfg[3]);
        leaveTextEdit();
        PS.state.canvas[cfg[1]] = v;
        $('canvas-preset').value = '0'; /* 手动尺寸 → 落在"自定义" */
        PS.view.renderAll(); /* 手动改尺寸：保持当前缩放，不适应 */
        syncCanvasInputs();
        PS.history.commit();
      });
    });

    $('canvas-bg').addEventListener('input', function () {
      PS.state.canvas.background = $('canvas-bg').value;
      document.getElementById('stage').style.background = $('canvas-bg').value;
    });
    $('canvas-bg').addEventListener('change', function () { PS.history.commit(); });

    /* 这块分区是静态标记（不参与属性面板重渲染），折叠状态就归它自己管 */
    var sec = $('canvas-sec');
    sec.querySelector('.insp-sec-title').addEventListener('click', function () {
      sec.classList.toggle('collapsed');
    });
  }

  function syncCanvasInputs() {
    var c = PS.state.canvas;
    $('canvas-w').value = c.width;
    $('canvas-h').value = c.height;
    $('canvas-bg').value = /^#[0-9a-f]{6}$/i.test(c.background) ? c.background : '#ffffff';
    var idx = PS.SIZE_PRESETS.findIndex(function (p) { return p.w === c.width && p.h === c.height; });
    $('canvas-preset').value = idx >= 0 ? idx : 0; /* 不匹配任何预设 → 自定义 */
  }

  PS.canvasPanel = { init: initCanvasPanel, sync: syncCanvasInputs };

})(window.PS = window.PS || {});
