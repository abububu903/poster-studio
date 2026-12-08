/* ===== 面板通用控件：行/分区/输入件/悬浮说明（属性面板与画布面板共用） =====
   只造 DOM、不碰业务状态：改样式控件只改这里，三个元素表单自动跟着变。 */
(function (PS) {
  'use strict';

  /* 通用行控件构造 */
  function row(labelText, input) {
    var d = document.createElement('label');
    d.className = 'ip-row';
    if (labelText) {
      var s = document.createElement('span');
      s.className = 'lab'; s.textContent = labelText;
      d.appendChild(s);
    }
    d.appendChild(input);
    return d;
  }
  var collapsedSecs = {};   /* 右侧分区折叠状态，跨重渲染保留 */
  /* 标题旁 (i) 的悬浮说明：灰色解释文字收进 tooltip，不再常驻占面板高度 */
  var tipBox = null;
  function hideTip() { if (tipBox) tipBox.style.display = 'none'; }
  function showTip(anchor, html) {
    if (!tipBox) {
      tipBox = document.createElement('div');
      tipBox.className = 'sec-tip';
      document.body.appendChild(tipBox);
    }
    tipBox.innerHTML = html;
    tipBox.style.display = 'block';
    var r = anchor.getBoundingClientRect();
    var bw = tipBox.offsetWidth, bh = tipBox.offsetHeight;
    tipBox.style.left = Math.max(8, Math.min(r.left + r.width / 2 - bw / 2, window.innerWidth - bw - 8)) + 'px';
    var y = r.bottom + 6;
    if (y + bh > window.innerHeight - 8) y = Math.max(8, r.top - bh - 6);
    tipBox.style.top = y + 'px';
  }
  function infoIcon(html) {
    var s = document.createElement('span');
    s.className = 'sec-info';
    s.textContent = 'i';
    s.tabIndex = 0;
    s.addEventListener('click', function (e) { e.stopPropagation(); });
    s.addEventListener('mouseenter', function () { showTip(s, html); });
    s.addEventListener('mouseleave', hideTip);
    s.addEventListener('focus', function () { showTip(s, html); });
    s.addEventListener('blur', hideTip);
    return s;
  }

  /* 侧栏面板（形状 / 素材 / 模板）标题行右侧的 ×。
     关闭只认 ×：点画布不再收起面板（挪图、试位置时面板不该自己跑掉）。 */
  function panelClose(headEl, onClose) {
    if (!headEl) return;
    var x = document.createElement('button');
    x.type = 'button';
    x.className = 'panel-close';
    x.title = '关闭';
    x.setAttribute('aria-label', '关闭');
    x.textContent = '×';
    x.addEventListener('click', onClose);
    headEl.appendChild(x);
  }

  /* headNode 非空时标题与控件同行显示（如「笔刷」旁的圈定勾选），折叠时标题行仍常显 */
  function section(title, headNode, infoHtml) {
    var d = document.createElement('div');
    d.className = 'insp-sec';
    var t = document.createElement('button');
    t.type = 'button';
    t.className = 'insp-sec-title';
    t.innerHTML =
      '<svg class="chev" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>' +
      title;
    if (infoHtml) t.appendChild(infoIcon(infoHtml));
    t.addEventListener('click', function () {
      hideTip();
      d.classList.toggle('collapsed');
      collapsedSecs[title] = d.classList.contains('collapsed');
    });
    if (collapsedSecs[title]) d.classList.add('collapsed');
    if (headNode) {
      var head = document.createElement('div');
      head.className = 'insp-sec-head';
      head.appendChild(t);
      head.appendChild(headNode);
      d.appendChild(head);
    } else {
      d.appendChild(t);
    }
    return d;
  }
  function numInput(value, opts) {
    var i = document.createElement('input');
    i.type = 'number';
    i.value = value;
    if (opts.min != null) i.min = opts.min;
    if (opts.max != null) i.max = opts.max;
    i.step = opts.step || 1;
    var last = value;
    /* min/max 只写在属性上等于不校验：键盘敲值不受它约束（实测 36 改 80 途中把选区
       刷成过 3px，清空提交过 0px，⌘A 没生效时拼成过 3660px） */
    function clamp(v) {
      if (opts.min != null) v = Math.max(opts.min, v);
      if (opts.max != null) v = Math.min(opts.max, v);
      return v;
    }
    function applyLive() {
      /* commitOnly：逐字符的中间值不能当结果提交，只在收手（change/回车/失焦）时算一次 */
      if (opts.commitOnly) return;
      var v = parseFloat(i.value);
      if (isNaN(v)) return;
      v = clamp(v);
      last = v;
      opts.onSet(v, false);
    }
    function commit() {
      var v = parseFloat(i.value);
      if (isNaN(v)) { i.value = last; return; }   /* 空框/半截输入：退回上次生效的值 */
      v = clamp(v);
      last = v;
      i.value = v;
      opts.onSet(v, true);
    }
    i.addEventListener('input', applyLive);
    /* 聚焦即全选：不选的话在「36」后面敲 80 会拼成 3680，被上限夹成 400 打上去；
       全选后敲进去的就是替换值（跟 Figma 的数值框一致） */
    i.addEventListener('focus', function () { i.select(); });
    i.addEventListener('change', commit);
    /* 数字框不在 form 里，回车本身不发 change（实测按 Enter 后焦点仍在框内、什么都没提交）。
       用 blur 收手：失焦会照常触发 change，提交路径只留一条。
       两道都不能省：preventDefault 关掉这一次回车自己的动作；blur 放到下一个任务里，
       让浏览器算动作的时候焦点还在框上。在 keydown 里当场 blur 的话，焦点已经交给正在编辑
       的文字（applyProp 完把高亮还回去），这次回车的「换行」就落在那段字上——实测选中
       「标题」改字号按回车，整段变成 海报<div>文字内容</div>，两个字直接没了。 */
    i.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      setTimeout(function () { i.blur(); }, 0);
    });
    return i;
  }
  function colorInput(value, onSet) {
    var i = document.createElement('input');
    i.type = 'color';
    i.value = /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000';
    i.addEventListener('input', function () { onSet(i.value, false); });
    i.addEventListener('change', function () { onSet(i.value, true); });
    return i;
  }
  function rangeInput(value, min, max, step, onSet) {
    var i = document.createElement('input');
    i.type = 'range';
    i.min = min; i.max = max; i.step = step;
    i.value = value;
    var tip = document.createElement('span');
    tip.className = 'val-tip';
    var show = function (v) { tip.textContent = Math.round(v * 100) / 100 + (step < 0.02 ? '' : ''); };
    show(value);
    i.addEventListener('input', function () { onSet(parseFloat(i.value), false); show(parseFloat(i.value)); });
    i.addEventListener('change', function () { onSet(parseFloat(i.value), true); });
    var wrap = document.createDocumentFragment();
    wrap.appendChild(i); wrap.appendChild(tip);
    return wrap;
  }
  function checkInput(checked, labelText, onSet) {
    var l = document.createElement('label');
    l.className = 'ip-check';
    var i = document.createElement('input');
    i.type = 'checkbox'; i.checked = checked;
    i.addEventListener('change', function () { onSet(i.checked); });
    l.appendChild(i);
    var s = document.createElement('span'); s.textContent = labelText;
    l.appendChild(s);
    return l;
  }
  /* 开关型子控件容器：勾选即时显隐，不整面板重渲染（重渲染会丢输入框焦点） */
  function gatedWrap(on, build) {
    var wrap = document.createElement('div');
    build(wrap);
    wrap.style.display = on ? '' : 'none';
    return wrap;
  }

  function pair(u1, u2, i1, i2) {
    var d = document.createElement('div');
    d.className = 'ip-pair';
    [[u1, i1], [u2, i2]].forEach(function (p) {
      var w = document.createElement('div');
      w.className = 'u'; w.dataset.u = p[0];
      w.appendChild(p[1]);
      d.appendChild(w);
    });
    return d;
  }
  function setPath(obj, path, val) {
    var keys = path.split('.');
    var o = obj;
    for (var i = 0; i < keys.length - 1; i++) o = o[keys[i]];
    o[keys[keys.length - 1]] = val;
  }

  /* ---------- 文字元素表单 ---------- */
  function fontSelect(value, onSet) {
    var wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;gap:6px;flex:1;min-width:0;';
    var s = document.createElement('select');
    s.style.flex = '1'; s.style.minWidth = '0';
    var g1 = document.createElement('optgroup');
    g1.label = '常用';
    PS.FONTS.forEach(function (f) {
      var o = document.createElement('option');
      o.value = f.css; o.textContent = f.label;
      o.style.fontFamily = '"' + f.css + '"';
      g1.appendChild(o);
    });
    s.appendChild(g1);
    /* 本机清单（点过「读取本机字体」之后才有）：跟常用那组同屏，
       去重是按族名大小写不敏感——「苹方」那条 PingFang SC 本机清单里必然也有 */
    var 本机 = PS.localFonts ? PS.localFonts.list() : [];
    if (本机.length) {
      var 已有 = {};
      PS.FONTS.forEach(function (f) { 已有[f.css.toLowerCase()] = 1; });
      var g2 = document.createElement('optgroup');
      本机.forEach(function (n) {
        if (已有[String(n).toLowerCase()]) return;
        var o = document.createElement('option');
        o.value = n; o.textContent = n;
        o.style.fontFamily = '"' + n + '", sans-serif';
        g2.appendChild(o);
      });
      /* 数字按组里真列出来的条数写：本机装了 300 个、常用那组已经占掉 8 个，
         标题写 300 而下面只有 292 项，用户会以为漏加载了 */
      g2.label = '本机（' + g2.children.length + '）';
      s.appendChild(g2);
    }
    var custOpt = document.createElement('option');
    custOpt.value = '__custom__'; custOpt.textContent = '其他（手动输入）…';
    s.appendChild(custOpt);

    var known = PS.FONTS.some(function (f) { return f.css === value; }) ||
      !!(PS.localFonts && PS.localFonts.has(value));
    s.value = known ? value : '__custom__';

    var inp = document.createElement('input');
    inp.type = 'text'; inp.placeholder = '字体名';
    inp.style.cssText = 'display:' + (known ? 'none' : 'block') + ';flex:1;min-width:0;';
    inp.value = known ? '' : value;

    s.addEventListener('change', function () {
      if (s.value === '__custom__') {
        inp.style.display = 'block'; inp.focus();
      } else {
        inp.style.display = 'none';
        onSet(s.value, true);
      }
    });
    inp.addEventListener('change', function () {
      var v = inp.value.trim();
      if (v) onSet(v, true);
    });
    wrap.appendChild(s); wrap.appendChild(inp);
    return wrap;
  }

  function toggleBtn(label, active, onClick, titleStyle) {
    var b = document.createElement('button');
    b.innerHTML = label;
    b.style.fontStyle = titleStyle === 'italic' ? 'italic' : '';
    if (titleStyle === 'underline') b.style.textDecoration = 'underline';
    if (titleStyle === 'strike') b.style.textDecoration = 'line-through';
    if (active) { b.style.borderColor = '#2f6bff'; b.style.color = '#2f6bff'; b.style.background = '#eef3ff'; }
    b.addEventListener('click', onClick);
    return b;
  }

  function rgbToHex(c) {
    if (!c) return null;
    if (/^#[0-9a-f]{6}$/i.test(c)) return c;
    var m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c);
    if (!m) return null;
    return '#' + [1, 2, 3].map(function (i) { return ('0' + (+m[i]).toString(16)).slice(-2); }).join('');
  }

  /* ---- 元素表单的公共分区：矩形/文字/图片三处原来各抄一份，改一处漏两处 ----
     set(keyPath, val, commit) 由各表单传入，负责写模型 + 重绘 + 记历史。 */
  function posRow(el, set) {
    return row('坐标', pair('X', 'Y',
      numInput(Math.round(el.x), { onSet: function (v, c) { set('x', v, c); } }),
      numInput(Math.round(el.y), { onSet: function (v, c) { set('y', v, c); } })
    ));
  }

  function sizeRow(el, set) {
    return row('尺寸', pair('宽', '高',
      numInput(Math.round(el.w), { min: PS.LIMITS.minSize, onSet: function (v, c) { set('w', v, c); } }),
      numInput(Math.round(el.h), { min: PS.LIMITS.minSize, onSet: function (v, c) { set('h', v, c); } })
    ));
  }

  function rotationRow(el, set) {
    return row('旋转', numInput(Math.round(el.rotation), {
      min: -180, max: 180, onSet: function (v, c) { set('rotation', v, c); }
    }));
  }

  /* 旋转 + 圆角并一行（角标 旋/圆 认人）。文字元素没有圆角，仍走上面那条 rotationRow */
  function rotationRadiusRow(el, set) {
    var rot = numInput(Math.round(el.rotation), {
      min: -180, max: 180, onSet: function (v, c) { set('rotation', v, c); }
    });
    var rad = numInput(el.radius, {
      min: 0, max: Math.round(Math.min(el.w, el.h) / 2),
      onSet: function (v, c) { set('radius', v, c); }
    });
    return row('变换', pair('旋', '圆', rot, rad));
  }

  /* 色块 + 一个带角标的数字框并一行：描边的粗细、阴影的模糊。
     不用 pair 包色块是因为 .ip-pair .u input 会把色块拉成半行宽，这里让色块保持 34px */
  function colorNumRow(lab, colorNode, unit, numNode) {
    var d = document.createElement('div');
    d.className = 'ip-pair';
    d.appendChild(colorNode);
    var w = document.createElement('div');
    w.className = 'u'; w.dataset.u = unit;
    w.appendChild(numNode);
    d.appendChild(w);
    return row(lab, d);
  }

  function opacityRow(el, set) {
    return row('透明', rangeInput(el.opacity, 0, 1, 0.01, function (v, c) { set('opacity', v, c); }));
  }

  /* 开关型分区：勾选只切显隐，不整面板重渲染（重渲染会丢输入框焦点）。
     「启用」挂在分区标题右边（跟「笔刷」旁的圈定勾选同一条路），正文只留参数本身。
     未启用时分区强制收起、标题按 disabled 处理：没有参数可看，展开收起只是空转。
     勾上才展开，此后的开合交回给标题。 */
  function gatedSection(title, on, onToggle, build) {
    var gate = gatedWrap(on, build);
    var sec = null;
    function setOpen(v) {
      sec.classList.toggle('collapsed', !v);
      sec.querySelector('.insp-sec-title').disabled = !v;
      collapsedSecs[title] = !v;
    }
    var head = checkInput(on, '启用', function (v) {
      gate.style.display = v ? '' : 'none';
      setOpen(v);
      onToggle(v);
    });
    head.className += ' ip-check-head';
    sec = section(title, head);
    sec.appendChild(gate);
    setOpen(!!on);
    return sec;
  }

  function strokeSection(el, set) {
    return gatedSection('描边', el.stroke.on, function (on) { set('stroke.on', on, true); }, function (w) {
      w.appendChild(colorNumRow('颜色',
        colorInput(el.stroke.color, function (v, c) { set('stroke.color', v, c); }), '粗',
        numInput(el.stroke.width, { min: 1, max: 60, onSet: function (v, c) { set('stroke.width', v, c); } })));
    });
  }

  function shadowSection(el, set) {
    return gatedSection('阴影', el.shadow.on, function (on) { set('shadow.on', on, true); }, function (w) {
      w.appendChild(colorNumRow('颜色',
        colorInput(el.shadow.color, function (v, c) { set('shadow.color', v, c); }), '糊',
        numInput(el.shadow.blur, { min: 0, max: 120, onSet: function (v, c) { set('shadow.blur', v, c); } })));
      w.appendChild(row('浓度', rangeInput(el.shadow.opacity, 0, 1, 0.05, function (v, c) { set('shadow.opacity', v, c); })));
      w.appendChild(row('偏移', pair('X', 'Y',
        numInput(el.shadow.x, { min: -200, max: 200, onSet: function (v, c) { set('shadow.x', v, c); } }),
        numInput(el.shadow.y, { min: -200, max: 200, onSet: function (v, c) { set('shadow.y', v, c); } })
      )));
    });
  }

  function layerSection(el) {
    var sec = section('层级');
    var acts = document.createElement('div');
    acts.className = 'ip-actions';
    [['置顶', 'front'], ['上移', 'up'], ['下移', 'down'], ['置底', 'back']].forEach(function (b) {
      var btn = document.createElement('button');
      btn.textContent = b[0];
      btn.addEventListener('click', function () {
        /* moveLayer 会整层重建节点：正在编辑的文字若不先收尾，editId 就挂在已销毁的节点上 */
        if (PS.text.editingId() === el.id) PS.text.end();
        PS.moveLayer(el.id, b[1]);
      });
      acts.appendChild(btn);
    });
    sec.appendChild(acts);
    return sec;
  }

  PS.ui = {
    $: function (id) { return document.getElementById(id); },
    row: row, section: section, pair: pair,
    numInput: numInput, colorInput: colorInput, rangeInput: rangeInput,
    checkInput: checkInput, gatedWrap: gatedWrap, toggleBtn: toggleBtn,
    fontSelect: fontSelect, rgbToHex: rgbToHex, setPath: setPath,
    hideTip: hideTip, showTip: showTip, infoIcon: infoIcon, panelClose: panelClose,
    posRow: posRow, sizeRow: sizeRow, rotationRow: rotationRow, rotationRadiusRow: rotationRadiusRow,
    opacityRow: opacityRow,
    gatedSection: gatedSection, strokeSection: strokeSection,
    shadowSection: shadowSection, layerSection: layerSection,
    /* 分区折叠态跨重渲染保留，表单模块共用同一份 */
    collapsedSecs: collapsedSecs
  };
})(window.PS = window.PS || {});
