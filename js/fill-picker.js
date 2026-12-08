/* ===== 填充取色器弹窗：纯色 + 线性渐变 ===== */
(function (PS) {
  'use strict';

  var popup = null;
  var triggerBtn = null;
  var curEl = null;
  var curOnSet = null;
  var grad = null;
  var selIdx = 0;
  var dragging = false;

  function hex6(c) {
    if (!c) return '#000000';
    var m = /^#([0-9a-f]{6})/i.exec(c);
    return m ? '#' + m[1].toLowerCase() : '#000000';
  }
  function alphaOf(c) {
    if (!c) return 1;
    var m = /^#([0-9a-f]{8})$/i.exec(c);
    return m ? parseInt(m[1].substr(6, 2), 16) / 255 : 1;
  }
  function to8(hex, a) {
    return hex + ('0' + Math.round(a * 255).toString(16)).slice(-2).toUpperCase();
  }
  function lerp(a, b, t) { return Math.round(a + (b - a) * t); }

  function normFill(f) {
    if (!f) return { mode: 'solid', hex: '#DCE6FF', alpha: 1 };
    if (typeof f === 'string') return { mode: 'solid', hex: hex6(f), alpha: alphaOf(f) };
    if (f.type === 'linear') return {
      mode: 'gradient',
      grad: { angle: f.angle || 0, stops: (f.stops || []).map(function (s) { return { offset: s.offset, hex: hex6(s.color), alpha: alphaOf(s.color) }; }) }
    };
    return { mode: 'solid', hex: '#000000', alpha: 1 };
  }

  function toModel() {
    if (grad) {
      var stops = grad.stops.slice().sort(function (a, b) { return a.offset - b.offset; }).map(function (s) {
        return { offset: s.offset, color: to8(s.hex, s.alpha) };
      });
      return { type: 'linear', angle: grad.angle, stops: stops };
    }
    return (curEl.fill && typeof curEl.fill === 'object') ? '#DCE6FF' : (getFill(curEl) || '#DCE6FF');
  }

  function applyLive() {
    curEl.fill = toModel();
    if (curEl.shape && PS.shape) PS.shape.setFill(curEl, curEl.fill);
    PS.view.updateEl(curEl.id);
    refreshBtn();
  }

  function refreshBtn() {
    if (!triggerBtn) return;
    var sw = triggerBtn.querySelector('.fp-swatch');
    if (!sw) return;
    if (grad) {
      var pts = grad.stops.slice().sort(function (a, b) { return a.offset - b.offset; }).map(function (s) {
        return to8(s.hex, s.alpha) + ' ' + Math.round(s.offset * 100) + '%';
      }).join(', ');
      sw.style.background = 'linear-gradient(90deg, ' + pts + ')';
    } else {
      var info = normFill(getFill(curEl));
      sw.style.background = info.alpha < 1 ? PS.fillToCSS(to8(info.hex, info.alpha)) : info.hex;
    }
  }

  function outsideHandler(e) {
    if (popup && !popup.contains(e.target) && e.target !== triggerBtn) PS.fillPicker.close();
  }
  function keyHandler(e) {
    if (e.key === 'Escape' && popup) { e.preventDefault(); PS.fillPicker.close(); }
    if ((e.key === 'Backspace' || e.key === 'Delete') && popup && grad && grad.stops.length > 2) {
      e.preventDefault();
      grad.stops.splice(selIdx, 1);
      if (selIdx >= grad.stops.length) selIdx = grad.stops.length - 1;
      applyLive();
      renderBar();
      renderStopEditor();
    }
  }

  function getFill(el) {
    if (el.shape && el.shape.fill !== undefined) return el.shape.fill;
    if (el.shape && el.shape.color) return el.shape.color;
    return el.fill;
  }

  PS.fillPicker = {
    open: function (el, anchor, onSet) {
      PS.fillPicker.close();
      curEl = el;
      curOnSet = onSet;
      triggerBtn = anchor;

      popup = document.createElement('div');
      popup.className = 'fp-popup';

      var info = normFill(getFill(el));
      if (info.mode === 'gradient' && info.grad && info.grad.stops.length >= 2) {
        grad = { angle: info.grad.angle, stops: info.grad.stops.map(function (s) { return { offset: s.offset, hex: s.hex, alpha: s.alpha }; }) };
      } else {
        grad = null;
      }
      selIdx = 0;

      build();

      document.body.appendChild(popup);
      positionPopup(anchor);
      setTimeout(function () {
        document.addEventListener('pointerdown', outsideHandler, true);
        document.addEventListener('keydown', keyHandler);
      }, 0);
    },

    close: function () {
      if (!popup) return;
      var node = popup;
      /* 先清状态再提交历史：commit 会广播 history/committed，
         面板重建路径上可能再次调 close()，那时 popup 已为 null 才会直接返回 */
      popup = null;
      triggerBtn = null;
      curEl = null;
      curOnSet = null;
      grad = null;
      document.removeEventListener('pointerdown', outsideHandler, true);
      document.removeEventListener('keydown', keyHandler);
      if (node.parentNode) node.parentNode.removeChild(node);
      PS.history.commit();
    }
  };

  function positionPopup(anchor) {
    var r = anchor.getBoundingClientRect();
    var pw = 220, ph = popup.offsetHeight || 300;
    var left = r.right + 8;
    var top = r.top;
    if (left + pw > window.innerWidth - 8) left = r.left - pw - 8;
    if (left < 8) left = 8;
    if (top + ph > window.innerHeight - 8) top = window.innerHeight - ph - 8;
    if (top < 8) top = 8;
    popup.style.left = left + 'px';
    popup.style.top = top + 'px';
  }

  function build() {
    popup.innerHTML = '';
    grad ? buildGradient() : buildSolid();
  }

  /* ---- 纯色模式 ---- */
  function buildSolid() {
    var info = normFill(getFill(curEl));

    var tabs = document.createElement('div');
    tabs.className = 'fp-tabs';
    var solidTab = document.createElement('button');
    solidTab.textContent = '纯色';
    solidTab.className = 'is-on';
    var gradTab = document.createElement('button');
    gradTab.textContent = '渐变';
    tabs.appendChild(solidTab);
    tabs.appendChild(gradTab);
    popup.appendChild(tabs);

    gradTab.addEventListener('click', function () {
      grad = { angle: 90, stops: [{ offset: 0, hex: info.hex, alpha: info.alpha }, { offset: 1, hex: info.hex, alpha: info.alpha }] };
      applyLive();
      build();
    });

    var row = document.createElement('div');
    row.className = 'fp-row';

    var ci = document.createElement('input');
    ci.type = 'color';
    ci.value = info.hex;
    ci.className = 'fp-color-native';
    ci.addEventListener('input', function () {
      info.hex = hex6(ci.value);
      curEl.fill = to8(info.hex, info.alpha);
      if (curEl.shape && PS.shape) PS.shape.setFill(curEl, curEl.fill);
      PS.view.updateEl(curEl.id);
      refreshBtn();
    });
    row.appendChild(ci);

    var alphaWrap = document.createElement('div');
    alphaWrap.className = 'fp-alpha-wrap';
    var slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'fp-range';
    slider.min = '0'; slider.max = '100'; slider.step = '1';
    slider.value = Math.round(info.alpha * 100);
    var val = document.createElement('span');
    val.className = 'fp-val';
    val.textContent = Math.round(info.alpha * 100) + '%';
    slider.addEventListener('input', function () {
      info.alpha = parseInt(slider.value, 10) / 100;
      val.textContent = slider.value + '%';
      curEl.fill = to8(info.hex, info.alpha);
      if (curEl.shape && PS.shape) PS.shape.setFill(curEl, curEl.fill);
      PS.view.updateEl(curEl.id);
      refreshBtn();
    });
    alphaWrap.appendChild(slider);
    alphaWrap.appendChild(val);
    row.appendChild(alphaWrap);

    popup.appendChild(row);
  }

  /* ---- 渐变模式 ---- */
  function buildGradient() {
    var tabs = document.createElement('div');
    tabs.className = 'fp-tabs';
    var solidTab = document.createElement('button');
    solidTab.textContent = '纯色';
    var gradTab = document.createElement('button');
    gradTab.textContent = '渐变';
    gradTab.className = 'is-on';
    tabs.appendChild(solidTab);
    tabs.appendChild(gradTab);
    popup.appendChild(tabs);

    solidTab.addEventListener('click', function () {
      var s = grad.stops[0];
      grad = null;
      var newFill = to8(s.hex, s.alpha);
      if (curEl.shape && PS.shape) PS.shape.setFill(curEl, newFill);
      else curEl.fill = newFill;
      PS.view.updateEl(curEl.id);
      refreshBtn();
      build();
    });

    var angleRow = document.createElement('div');
    angleRow.className = 'fp-row';
    var aLab = document.createElement('span');
    aLab.className = 'fp-lab';
    aLab.textContent = '角度';
    var aInp = document.createElement('input');
    aInp.type = 'number';
    aInp.className = 'fp-angle';
    aInp.min = '0'; aInp.max = '360'; aInp.step = '1';
    aInp.value = grad.angle;
    aInp.addEventListener('input', function () {
      var v = parseInt(aInp.value, 10);
      if (isNaN(v)) return;
      grad.angle = v;
      applyLive();
      renderBar();
    });
    angleRow.appendChild(aLab);
    angleRow.appendChild(aInp);
    angleRow.appendChild(document.createTextNode('°'));
    popup.appendChild(angleRow);

    var bar = document.createElement('div');
    bar.className = 'fp-bar';
    popup.appendChild(bar);
    renderBar(bar);

    var editor = document.createElement('div');
    editor.className = 'fp-stop-editor';
    popup.appendChild(editor);
    renderStopEditor(editor);
  }

  function renderBar(barEl) {
    var bar = barEl || popup.querySelector('.fp-bar');
    if (!bar || !grad) return;
    bar.innerHTML = '';

    var sorted = grad.stops.slice().sort(function (a, b) { return a.offset - b.offset; });
    var pts = sorted.map(function (s) { return to8(s.hex, s.alpha) + ' ' + Math.round(s.offset * 100) + '%'; }).join(', ');
    bar.style.background = 'linear-gradient(90deg, ' + pts + ')';

    grad.stops.forEach(function (stop, idx) {
      var h = document.createElement('div');
      h.className = 'fp-handle' + (idx === selIdx ? ' is-sel' : '');
      h.style.left = (stop.offset * 100) + '%';
      h.style.background = to8(stop.hex, stop.alpha);

      var dragStartX = 0, moved = false, lastX = 0, rafId = 0;
      h.addEventListener('mousedown', function (e) {
        e.preventDefault();
        e.stopPropagation();
        selIdx = idx;
        dragStartX = e.clientX;
        moved = false;
        highlightSel();

        /* 色标拖动：一次 mousemove 要重算渐变、更新元素、重建色标编辑器，
           每个事件都跑会把力气花在上不了屏的中间帧 */
        function paint() {
          rafId = 0;
          if (!grad || !popup) return;
          var rect = bar.getBoundingClientRect();
          var pct = (lastX - rect.left) / rect.width;
          stop.offset = PS.geom.clamp(Math.round(pct * 100) / 100, 0, 1);
          h.style.left = (stop.offset * 100) + '%';
          bar.style.background = 'linear-gradient(90deg, ' +
            grad.stops.slice().sort(function (a, b) { return a.offset - b.offset; })
              .map(function (s) { return to8(s.hex, s.alpha) + ' ' + Math.round(s.offset * 100) + '%'; }).join(', ') + ')';
          applyLive();
          renderStopEditor();
        }

        function onMove(ev) {
          /* 拖动途中按 Esc 会关掉取色器并把 grad 置空，
             此时可能还有最后一次 mousemove 到达：直接收工 */
          if (!grad || !popup) { onUp(); return; }
          if (Math.abs(ev.clientX - dragStartX) > 2) moved = true;
          if (!moved) return;
          lastX = ev.clientX;
          if (!rafId) rafId = requestAnimationFrame(paint);
        }
        function onUp() {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
          if (moved) paint();     /* 松手前最后一帧必须落进模型，否则差几像素 */
          setTimeout(function () { dragging = false; }, 0);
        }
        dragging = true;
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });

      h.addEventListener('dblclick', function (e) {
        e.stopPropagation();
        if (grad.stops.length <= 2) return;
        grad.stops.splice(idx, 1);
        if (selIdx >= grad.stops.length) selIdx = grad.stops.length - 1;
        applyLive();
        renderBar();
        renderStopEditor();
      });

      bar.appendChild(h);
    });

    bar.addEventListener('click', function (e) {
      if (dragging) return;
      var rect = bar.getBoundingClientRect();
      var pct = PS.geom.clamp((e.clientX - rect.left) / rect.width, 0, 1);
      var sorted2 = grad.stops.slice().sort(function (a, b) { return a.offset - b.offset; });
      var lo = sorted2[0], hi = sorted2[sorted2.length - 1];
      for (var i = 0; i < sorted2.length - 1; i++) {
        if (pct >= sorted2[i].offset && pct <= sorted2[i + 1].offset) {
          lo = sorted2[i]; hi = sorted2[i + 1];
          break;
        }
      }
      var t = (hi.offset === lo.offset) ? 0.5 : (pct - lo.offset) / (hi.offset - lo.offset);
      var newStop = {
        offset: Math.round(pct * 100) / 100,
        hex: '#' + [lerp(parseInt(lo.hex.slice(1, 3), 16), parseInt(hi.hex.slice(1, 3), 16), t),
                     lerp(parseInt(lo.hex.slice(3, 5), 16), parseInt(hi.hex.slice(3, 5), 16), t),
                     lerp(parseInt(lo.hex.slice(5, 7), 16), parseInt(hi.hex.slice(5, 7), 16), t)]
                   .map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join(''),
        alpha: lo.alpha + (hi.alpha - lo.alpha) * t
      };
      grad.stops.push(newStop);
      selIdx = grad.stops.length - 1;
      applyLive();
      renderBar();
      renderStopEditor();
    });
  }

  function highlightSel() {
    if (!popup) return;
    var handles = popup.querySelectorAll('.fp-handle');
    Array.prototype.forEach.call(handles, function (h, i) {
      h.classList.toggle('is-sel', i === selIdx);
    });
    renderStopEditor();
  }

  function renderStopEditor(ed) {
    var editor = ed || (popup ? popup.querySelector('.fp-stop-editor') : null);
    if (!editor) return;
    editor.innerHTML = '';
    if (!grad || !grad.stops.length) return;

    if (selIdx < 0 || selIdx >= grad.stops.length) selIdx = 0;
    var stop = grad.stops[selIdx];
    if (!stop) return;

    var row = document.createElement('div');
    row.className = 'fp-row';

    var ci = document.createElement('input');
    ci.type = 'color';
    ci.value = stop.hex;
    ci.className = 'fp-color-native';
    ci.addEventListener('input', function () {
      stop.hex = hex6(ci.value);
      applyLive();
      renderBar();
    });
    row.appendChild(ci);

    var alphaWrap = document.createElement('div');
    alphaWrap.className = 'fp-alpha-wrap';
    var slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'fp-range';
    slider.min = '0'; slider.max = '100'; slider.step = '1';
    slider.value = Math.round(stop.alpha * 100);
    var val = document.createElement('span');
    val.className = 'fp-val';
    val.textContent = Math.round(stop.alpha * 100) + '%';
    slider.addEventListener('input', function () {
      stop.alpha = parseInt(slider.value, 10) / 100;
      val.textContent = slider.value + '%';
      applyLive();
      renderBar();
    });
    alphaWrap.appendChild(slider);
    alphaWrap.appendChild(val);
    row.appendChild(alphaWrap);

    if (grad.stops.length > 2) {
      var del = document.createElement('button');
      del.className = 'fp-del-stop';
      del.title = '删除色标';
      del.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>';
      del.addEventListener('click', function () {
        if (grad.stops.length <= 2) return;
        grad.stops.splice(selIdx, 1);
        if (selIdx >= grad.stops.length) selIdx = grad.stops.length - 1;
        applyLive();
        renderBar();
        renderStopEditor();
      });
      row.appendChild(del);
    }

    editor.appendChild(row);
  }

  /* 面板重渲染 / 选区变化 / 撤销重做时关闭弹窗 */
  function autoClose() { PS.fillPicker.close(); }
  document.addEventListener('DOMContentLoaded', function () {
    PS.bus.on('inspector-refresh', autoClose);
    PS.bus.on('selection', autoClose);
    PS.bus.on('history', autoClose);
    PS.bus.on('state-reload', autoClose);
  });
})(window.PS = window.PS || {});
