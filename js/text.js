/* ===== 文字元素：就地编辑 + 局部富文本（由右侧面板承载） ===== */
(function (PS) {
  'use strict';

  var editId = null, savedRange = null;
  /* 最近一次鼠标按下是否落在右侧属性面板里。用来判断「用户还在面板上操作这个文字元素」，
     代替原来的 1.5 秒时间窗：人手在字号框里删值重敲早超过 1.5 秒，编辑态会在那之间结束，
     于是这次输入落到整框——「我选中的那段没变，没选的变了」就是这么来的。 */
  var panelTouch = false;
  /* 面板按下时锁定的目标选区（{ range, id }）。
     「这次操作是局部还是整框」必须在按下那一刻定死：之前它靠 hasSelection() 的瞬时布尔值
     每敲一个字符重判一次，失焦把选区折叠掉就悄悄换成整框，用户看到的是「我选的那段没变，
     没选的变了」。锁住之后，选区不可用就不改，不再降级。 */
  var latch = null;

  function inPanel(n) {
    var body = document.getElementById('insp-body');
    return !!(body && n && n.nodeType !== 3 && (n === body || body.contains(n)));
  }

  /* 捕获阶段监听：面板上任何一次按下都记下面板态，画布上按下则清掉 */
  document.addEventListener('mousedown', function (e) {
    panelTouch = inPanel(e.target);
  }, true);

  /* ---------- HTML 清洗（只保留内联样式白名单） ---------- */
  var ALLOWED_TAGS = { B: 1, STRONG: 1, I: 1, EM: 1, U: 1, SPAN: 1, BR: 1 };
  var ALLOWED_STYLE = ['color', 'font-weight', 'font-style', 'text-decoration-line', 'font-size', 'font-family'];

  /* 简写 text-decoration 不依赖各 DOM 实现的展开行为，自己取 line 分量 */
  function decoOf(style) {
    var v = style.getPropertyValue('text-decoration-line');
    if (v) return v;
    var sh = style.getPropertyValue('text-decoration') ||
      (/text-decoration\s*:\s*([^;]+)/.exec(style.cssText || '') || [, ''])[1];
    var line = sh.trim().split(/\s+/)[0];
    return /^(underline|line-through|overline|blink)$/.test(line) ? line : '';
  }

  function sanitize(html) {
    var tpl = document.createElement('template');
    tpl.innerHTML = html;
    clean(tpl.content);
    return tpl.innerHTML;
  }
  /* 文字框是 pre-wrap 的单块结构：contenteditable 回车/粘贴产生的 DIV/P
     会另起块并吞掉行内样式，统一归一成 BR + 内容（首块在行首，不补 BR）。
     块上带的行内样式（网页粘贴常把颜色/字号挂在 div 上）不能连着壳一起丢，
     换成等价的 span 承接，样式清洗交给 clean 的白名单 */
  function normalizeBlock(node) {
    var parent = node.parentNode;
    var atLineStart = false, p = node, prev;
    while (p) {
      prev = previousVisible(p);
      if (prev) break;                             /* 同一父级内前面有内容 → 需补换行 */
      p = p.parentNode;
      if (!p || p === parent) { atLineStart = true; break; }
    }
    /* 紧挨着的前一个可见兄弟已是 BR：断点已经有了，再补就凭空多出一行空行
       （空 div 自身带 BR，正好表示空行，不在此列） */
    if (!atLineStart &&
        !(prev && prev.nodeType === 1 && prev.tagName === 'BR' && node.firstChild)) {
      parent.insertBefore(document.createElement('br'), node);
    }
    var st = node.getAttribute('style');
    var target = node;
    if (st) {
      target = document.createElement('span');
      target.setAttribute('style', st);
      while (node.firstChild) target.appendChild(node.firstChild);
      parent.insertBefore(target, node);
    } else {
      while (node.firstChild) parent.insertBefore(node.firstChild, node);
    }
    parent.removeChild(node);
  }
  var ZERO_WIDTH = '' + String.fromCharCode(0x200b);   /* 行尾空行的光标占位符，不占位不可见 */

  function invisible(n) {
    if (n.nodeType === 3) return !n.nodeValue || n.nodeValue === ZERO_WIDTH;
    return false;                                  /* 元素节点一律算可见 */
  }
  function previousVisible(p) {
    var s = p;
    while ((s = s.previousSibling)) if (!invisible(s)) return s;
    return null;
  }
  function nextVisible(p) {
    var s = p;
    while ((s = s.nextSibling)) if (!invisible(s)) return s;
    return null;
  }
  /* 选中整个文本节点时 surroundContents 会在两侧留下空文本节点，
     childNodes.length 因此永远大于 1，"只有一层包装"必须按可见子节点判断 */
  function onlyChild(el) {
    var first = null, n;
    for (n = el.firstChild; n; n = n.nextSibling) {
      if (invisible(n)) continue;
      if (first) return null;
      first = n;
    }
    return first;
  }

  /* 历史产物：execCommand 的 <font color/size> 与 <span fontSize> 属性形式。
     这些属性浏览器仍会渲染，但导出只抄内联样式，不转成 style 就会编辑器与导出图不一致。
     只能整壳换成 span，不能拆壳——拆了样式也就没了 */
  var LEGAL_SIZES = { 1: 8, 2: 10, 3: 12, 4: 14, 5: 18, 6: 24, 7: 36 };
  function legacySize(v) {
    v = (v || '').trim();
    if (/^\d+$/.test(v)) return LEGAL_SIZES[v] ? LEGAL_SIZES[v] + 'px' : null;
    return /^\d+(\.\d+)?(px|pt|em|%)$/.test(v) ? v : null;
  }
  function unwrapLegacy(node) {
    var decls = [];
    if (node.tagName === 'FONT') {
      /* color 与 size 可能同时挂在同一个 font 上，只迁一个会把另一个丢掉 */
      var c = (node.getAttribute('color') || '').trim();
      if (c) decls.push('color:' + c);
      var s = legacySize(node.getAttribute('size'));
      if (s) decls.push('font-size:' + s);
    } else if (node.tagName === 'SPAN' && node.hasAttribute('fontsize')) {
      var fs = legacySize(node.getAttribute('fontsize'));
      if (fs) decls.push('font-size:' + fs);
    }
    if (!decls.length) return false;
    node.removeAttribute('color');
    node.removeAttribute('size');
    node.removeAttribute('fontsize');
    var st = node.getAttribute('style');
    node.setAttribute('style', (st ? st.replace(/;?\s*$/, ';') : '') + decls.join(';'));
    if (node.tagName === 'FONT') {
      var span = document.createElement('span');
      span.setAttribute('style', node.getAttribute('style'));
      while (node.firstChild) span.appendChild(node.firstChild);
      node.parentNode.replaceChild(span, node);
    }
    return true;
  }

  /* 文字承载不了的东西整棵剪掉：拆壳留内容会把脚本源码/样式表当正文显示出来 */
  var DROP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, IFRAME: 1, OBJECT: 1, EMBED: 1,
                    LINK: 1, META: 1, BASE: 1, FORM: 1, INPUT: 1, BUTTON: 1,
                    SELECT: 1, TEXTAREA: 1, SVG: 1, MATH: 1, CANVAS: 1, VIDEO: 1, AUDIO: 1 };

  function clean(root) {
    var i = 0;
    while (i < root.childNodes.length) {
      var node = root.childNodes[i];
      if (node.nodeType === 3) { i++; continue; }  /* 文本节点保留 */
      if (node.nodeType !== 1) { root.removeChild(node); continue; }
      var tag = String(node.tagName).toUpperCase();   /* 外来命名空间的 tagName 是小写 */
      if (DROP_TAGS[tag]) { root.removeChild(node); continue; }
      if (tag === 'DIV' || tag === 'P') {
        normalizeBlock(node);                      /* 内容已移入 root，原地重扫 */
        continue;
      }
      if (unwrapLegacy(node)) continue;            /* 已换成等价 span，原地重扫 */
      if (!ALLOWED_TAGS[tag]) {                    /* 非法标签：拆壳留内容 */
        while (node.firstChild) root.insertBefore(node.firstChild, node);
        root.removeChild(node);
        continue;
      }
      Array.prototype.slice.call(node.attributes).forEach(function (a) {
        if (a.name === 'style') {
          var kept = ALLOWED_STYLE
            .filter(function (p) { return p !== 'text-decoration-line'; })
            .map(function (p) { var v = node.style.getPropertyValue(p); return v ? p + ':' + v : null; })
            .filter(Boolean);
          var deco = decoOf(node.style);
          if (deco) kept.push('text-decoration-line:' + deco);
          kept = kept.join(';');
          if (node.style.fontWeight === 'bold' && !/font-weight/.test(kept)) {
            kept = (kept ? kept + ';' : '') + 'font-weight:bold';
          }
          if (kept) node.setAttribute('style', kept); else node.removeAttribute('style');
        } else {
          node.removeAttribute(a.name);
        }
      });
      /* 白名单筛完什么都不剩的 span 是空壳，拆掉：留着只会让嵌套越编辑越深 */
      if (tag === 'SPAN' && !node.hasAttribute('style')) {
        while (node.firstChild) root.insertBefore(node.firstChild, node);
        root.removeChild(node);
        continue;
      }
      clean(node);
      i++;
    }
  }

  /* ---------- 选区管理 ---------- */
  function editingNode() {
    return editId ? PS.view.nodeOf(editId) : null;
  }

  function saveRange() {
    var sel = window.getSelection();
    var r = sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null;
    savedRange = r;
    /* 抓到可用选区时同步刷新锁：用户在编辑区重选一段，下一次面板操作就该打这段 */
    if (r && !r.collapsed && validSnapshot(r)) latch = { range: r.cloneRange(), id: editId };
  }

  /* 快照还能不能用：必须非折叠，且端点仍挂在编辑节点的活节点上。
     Range 是节点引用，编辑区被重绘或手术搬走后它指向游离节点，
     这种快照继续用会把样式改到看不见的树上，所以判不可用。 */
  function validSnapshot(r) {
    if (!editId || !r || r.collapsed || !r.commonAncestorContainer) return null;
    var node = editingNode();
    if (!node) return null;
    if (!r.startContainer.isConnected || !r.endContainer.isConnected) return null;
    return node.contains(r.commonAncestorContainer) ? r : null;
  }

  /* 每次改动编辑区 DOM 后同步历史基线（见 js/history.js 的 amend）。
     漏掉一处，撤销就会把从那之后的输入一起退回——所以宁可调多次（幂等）。 */
  function syncModel() {
    if (PS.history && PS.history.amend) PS.history.amend();
  }

  /* 打字/输入法上屏走原生插入，不经过下面这些函数，只能靠 input 事件收口 */
  function onInput() { syncModel(); }

  function restoreSelection() {
    if (!savedRange) return false;
    var node = editingNode();
    if (node && document.activeElement !== node) {
      try { node.focus({ preventScroll: true }); } catch (e) { node.focus(); }
    }
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(savedRange);
    return true;
  }

  /* 当前实时选区中"位于编辑节点内且非折叠"的部分；焦点在面板控件上时也能拿到 */
  function liveRange() {
    if (!editId) return null;
    var node = editingNode();
    if (!node) return null;
    var sel = window.getSelection();
    if (!sel.rangeCount) return null;
    var r = sel.getRangeAt(0);
    if (r.collapsed) return null;
    return node.contains(r.commonAncestorContainer) ? r : null;
  }

  /* 这次面板操作的目标该落在哪，一次判清：
     state='local' → range 可用，只改选区；
     state='stale' → 按下时锁过选区、现在不可用，什么都不改（悄悄改到没选中的段，比没生效更难解释）；
     state=null    → 没有局部意图，作用于整框。
     旧写法是每敲一个字符重判一次 hasSelection() 布尔值，失焦把选区折叠掉就静默降级成整框。 */
  function localTarget() {
    var r = liveRange() || validSnapshot(savedRange) || (latch && validSnapshot(latch.range));
    if (r) return { state: 'local', range: r };
    return { state: latch ? 'stale' : null, range: null };
  }

  function effectiveRange() {
    return localTarget().range;
  }

  function localState() {
    return localTarget().state;
  }

  /* 面板 mousedown 调用：趁编辑区还没失焦，把这次操作的目标定死 */
  function latchSelection() {
    var r = liveRange() || validSnapshot(savedRange);
    if (!r) { latch = null; return false; }
    latch = { range: r.cloneRange(), id: editId };
    savedRange = r.cloneRange();
    return true;
  }

  /* 回声层画哪儿：跟这次操作真正会打到的那段取同一个判定，不分两套 */
  function echoRange() {
    return localTarget().range;
  }

  /* ---------- 局部样式命令 ---------- */
  /* 局部样式（颜色/字号）：手动给选区包 span 设置属性。不用 execCommand，
     因为那需要把焦点抢回编辑节点，会关掉正在操作的面板控件；
     手动方案不碰焦点，拖动取色器 / 连续调字号过程中即可实时生效。
     cssProp 用连字符形式（'color' / 'font-size'） */
  /* 局部改色的结构清理。真正让人看不懂的不是嵌套，而是「空壳」：
     下一次改色把内容抽去包进新 span，旧 span 原地留下一个空的（实测 3 次改色
     就攒出 3 个 span、html 从 52 字符涨到 140，20 次涨到 986）——存档、历史快照、
     渲染节点数全跟着涨，所以每次局部改动后清一次。
     keep 是当前选区所在的那个新 span：不能动它，动了下一步连续操作就找不到选区。 */
  function mergeable(a, b) {
    if (a.nodeType !== 1 || b.nodeType !== 1) return false;
    if (a.tagName !== b.tagName || a.tagName === 'BR') return false;
    if (a.attributes.length !== b.attributes.length) return false;
    if (a.getAttribute('style') !== b.getAttribute('style')) return false;
    /* 行尾光标占位符不能并：它靠「单独占一个节点」才顶得住光标 */
    if (a.textContent.indexOf(ZERO_WIDTH) >= 0 || b.textContent.indexOf(ZERO_WIDTH) >= 0) return false;
    return true;
  }
  /* 只剩空文本节点的壳也算空：extractContents 把内容搬走时，浏览器留下的是
     <span>里一个长度为 0 的文本节点</span>，光看 firstChild 看不出来 */
  function emptyShell(n) {
    if (n.nodeType !== 1 || n.tagName === 'BR') return false;
    if (n.textContent !== '') return false;
    var c;
    for (c = n.firstChild; c; c = n.firstChild) {
      if (c.nodeType !== 3) return false;         /* 非文本节点（BR/图）一律算有内容 */
      n.removeChild(c);
    }
    return true;                                  /* 顺带把那些空文本节点清掉 */
  }
  function coalesce(parent, keep, edges) {
    var n = parent.firstChild;
    while (n) {
      var next = n.nextSibling;
      if (n === keep) { n = next; continue; }        /* 选区所在的节点整条不动 */
      var isEdge = n === edges.a || n === edges.b;
      if (!isEdge && emptyShell(n)) {                /* 空壳：删（内部空文本节点一并清） */
        parent.removeChild(n); n = next; continue;
      }
      if (n.nodeType === 1) coalesce(n, keep, edges);
      var sib = next, blanks = [];
      while (sib && sib.nodeType === 3 && !sib.nodeValue) {
        if (sib === edges.a || sib === edges.b) { sib = null; break; }
        blanks.push(sib); sib = sib.nextSibling;
      }
      if (sib && n.nodeType === 1 && mergeable(n, sib) && !sib.contains(keep)) {
        blanks.forEach(function (b) { parent.removeChild(b); });
        while (sib.firstChild) n.appendChild(sib.firstChild);
        parent.removeChild(sib);
        continue;                                    /* n 原地接着吃后面的同款 */
      }
      n = next;
    }
  }

  function applyProp(cssProp, val, done) {
    var node = editingNode();
    var eff = effectiveRange();
    if (!node || !eff) return false;
    /* 脚本改选区会把焦点牵回 contenteditable，取色器/字号框拖到一半会被关掉；
       记下操作前的焦点控件，完事还回去 */
    var activeBefore = document.activeElement;
    var range = eff.cloneRange();
    var span = document.createElement('span');
    span.style.setProperty(cssProp, val);
    /* 空值/非法值（字号框被清空等）不能包一个无样式空壳：那会白吃掉一次选区重排 */
    if (!span.style.getPropertyValue(cssProp)) return false;
    /* 这次动作单独算一步（同一动作拖动过程中连发的回调仍然合成一步，见 js/history.js） */
    if (PS.history.openOp) PS.history.openOp(cssProp);
    try {
      range.surroundContents(span);
    } catch (e) {
      /* 选区跨界：抽出内容再包 */
      var frag = range.extractContents();
      span.appendChild(frag);
      range.insertNode(span);
    }
    /* 选区内原有的同属性局部样式一并覆盖为本次新值（覆盖整个选区意图） */
    Array.prototype.slice.call(span.querySelectorAll('*')).forEach(function (d) {
      if (d.style && d.style.getPropertyValue(cssProp)) d.style.setProperty(cssProp, val);
    });
    function onlyProp(el) {
      if (el.tagName !== 'SPAN' || el.style.length !== 1) return false;
      var name = el.style.item(0);            /* 必须恰好是本次这个属性，颜色层不能被字号操作吞掉 */
      return !!name && name.toLowerCase() === cssProp.toLowerCase();
    }
    /* 与外层同值的仅含该属性的内层 span 拆壳，减少冗余嵌套 */
    Array.prototype.slice.call(span.querySelectorAll('span')).forEach(function (d) {
      if (onlyProp(d) && d.style.getPropertyValue(cssProp) === span.style.getPropertyValue(cssProp)) {
        while (d.firstChild) d.parentNode.insertBefore(d.firstChild, d);
        d.parentNode.removeChild(d);
      }
    });
    /* 与仅含该属性的内层 span 压平，避免连续调节过程中嵌套层层累积 */
    var kid;
    while ((kid = onlyChild(span)) && kid.nodeType === 1 && onlyProp(kid)) {
      kid.style.setProperty(cssProp, span.style.getPropertyValue(cssProp));
      span.parentNode.replaceChild(kid, span);
      span = kid;
    }
    /* 父级若也是仅含该属性的单孩子 span，则合并（不同属性如颜色的父级要保留，不能吞掉） */
    var p = span.parentElement;
    if (p && onlyChild(p) === span && onlyProp(p)) {
      p.parentNode.replaceChild(span, p);
    }
    /* 祖先整子树就是本次选区时（中间只隔单子链），若该属性值与本次完全相同，
       这层包装就是重复声明，摘掉并拆壳；值不同的（如 37 套 38）必须留着——
       它可能还管着别处，拆壳会把整框字号之类的祖先样式一起吞掉 */
    var sameVal = span.style.getPropertyValue(cssProp);
    var child = span, anc = span.parentElement;
    while (anc && anc !== node && node.contains(anc) && anc.tagName === 'SPAN' &&
           onlyChild(anc) === child) {
      if (anc.style.getPropertyValue(cssProp) === sameVal) {
        anc.style.removeProperty(cssProp);
        if (!anc.getAttribute('style')) {
          /* 拆壳要整子树上移：直接 hoist span 会把中间别的属性层（如颜色）丢掉了 */
          var holder = anc.parentNode;
          while (anc.firstChild) holder.insertBefore(anc.firstChild, anc);
          holder.removeChild(anc);
          anc = span.parentElement;      /* 拆壳后游标要跟到 span 的新位置 */
          child = span;
          continue;
        }
      }
      child = anc;
      anc = anc.parentElement;
    }
    /* 清掉上一次改色留下的空壳，再把并排同款的 span 并成一枚；
       光标正落在哪个节点上要先问清楚，那种节点不能删 */
    var sel0 = window.getSelection();
    var edges = sel0 && sel0.rangeCount
      ? { a: sel0.getRangeAt(0).startContainer, b: sel0.getRangeAt(0).endContainer } : {};
    coalesce(node, span, edges);
    /* 选区更新为新 span 内容，供后续连续操作 */
    var r2 = document.createRange();
    r2.selectNodeContents(span);
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r2);
    savedRange = r2.cloneRange();
    latch = { range: r2.cloneRange(), id: editId };
    if (done) {
      /* 这次动作收手：焦点和高亮一起还给编辑区。面板控件持焦时浏览器会把编辑区选区
         折叠掉（实测 getSelection() 变空），用户看不见自己改的是哪一段——这正是
         「选中部分没生效」被当成 bug 报上来的那一刻。 */
      try { node.focus({ preventScroll: true }); } catch (e) { node.focus(); }
      sel.removeAllRanges();
      sel.addRange(r2);
    } else if (activeBefore && activeBefore !== document.activeElement &&
        activeBefore !== node && activeBefore.focus) {
      /* 进行中（取色器还在拖、字号还在连打）：把焦点还回面板控件，否则控件被关掉 */
      try { activeBefore.focus({ preventScroll: true }); } catch (e) { activeBefore.focus(); }
    }
    syncModel();
    /* change 事件说明这次动作收手了（松手/回车/点完），下次同类动作另算一步 */
    if (done && PS.history.closeOp) PS.history.closeOp(cssProp);
    PS.bus.emit('text-selchange');
    return true;
  }

  function applyColor(val, done) { return applyProp('color', val, done); }

  function exec(cmd, val) {
    var node = editingNode();
    if (!node) return;
    /* 实时选区仍在节点内就直接用；只有焦点离开导致选区丢了才恢复快照 */
    if (!liveRange()) restoreSelection();
    try { document.execCommand('styleWithCSS', false, true); } catch (e) {}
    /* 这一步要在改动 DOM 之前记下基线，撤销才退得回「这次点击之前」 */
    if (PS.history.openOp) PS.history.openOp(cmd);
    if (cmd === 'bold' || cmd === 'italic' || cmd === 'underline' || cmd === 'strikeThrough') {
      document.execCommand(cmd, false, null);
    } else if (cmd === 'foreColor') {
      document.execCommand('foreColor', false, val);
    }
    saveRange();
    syncModel();
    /* 一次点击就是一次动作，做完立刻收手：连着按两次 B（加粗再取消）能撤销两次 */
    if (PS.history.closeOp) PS.history.closeOp(cmd);
    PS.bus.emit('text-selchange');
  }

  /* 选区当前的局部样式状态；无选区返回 null。
     以 savedRange 起点的 computed style 为准——Chrome 的 queryCommandState
     对 CSS 形式的删除线/下划线回报不可靠。
     注意：这里绝不能 restoreSelection()/focus——取色器拖动中途焦点在面板控件上，
     抢回编辑节点会关掉取色器，表现为"改过一次颜色后再点就没反应" */
  function partialState() {
    var eff = effectiveRange();
    if (!eff) return null;
    var node = editingNode();
    var cn = eff.startContainer;
    var target = cn.nodeType === 3 ? cn.parentElement : cn;
    if (!target || target === node || (node && !node.contains(target))) target = node;
    var cs = getComputedStyle(target);
    var w = parseInt(cs.fontWeight, 10);
    return {
      bold: (isNaN(w) ? cs.fontWeight === 'bold' : w >= 600),
      italic: cs.fontStyle.indexOf('italic') === 0,
      underline: (cs.textDecorationLine || '').indexOf('underline') >= 0,
      strike: (cs.textDecorationLine || '').indexOf('line-through') >= 0,
      color: cs.color,
      fontSize: parseFloat(cs.fontSize),
      fontFamily: cs.fontFamily
    };
  }

  /* 抓存选区的时机放宽：焦点还在节点内时照单全收；焦点已离开（面板控件上）
     时，只要实时选区仍是节点内的非折叠段也收——失焦瞬间浏览器把选区收成
     折叠点的那种情况天然被非折叠条件挡住，不会覆盖掉拖好的选区 */
  function captureSelection() {
    if (!editId) return;
    var sel = window.getSelection();
    var node = editingNode();
    if (!sel.rangeCount || !node) return;
    var r = sel.getRangeAt(0);
    if (!node.contains(r.commonAncestorContainer)) return;
    if (document.activeElement === node || !r.collapsed) saveRange();
    /* 焦点在编辑区且光标被点到折叠：这是用户主动取消了选择，锁必须放开，
       之后改字号才按「无选区→整框」走；失焦自动折叠的那一种不会走到这里
       （activeElement 已在面板控件上） */
    if (document.activeElement === node && r.collapsed) latch = null;
  }

  function onSelChange() {
    captureSelection();
    if (editId) PS.bus.emit('text-selchange');
  }

  /* 手动插换行：Chrome 的 execCommand('insertText', '\n') 在 pre-wrap 下
     仍会造出 DIV，只能自己插 \n 文本节点 */
  function insertNewline() {
    var node = editingNode();
    var sel = window.getSelection();
    if (!node || !sel.rangeCount) return false;
    var range = sel.getRangeAt(0).cloneRange();
    var whole = null;
    if (range.startContainer === range.endContainer &&
        range.startContainer.nodeType === 1 &&
        range.endOffset === range.startOffset + 1) {
      var picked = range.startContainer.childNodes[range.startOffset];
      if (picked && (picked === node || node.contains(picked))) whole = picked;
    }
    /* 换行落在正文最末时，Chrome 的编辑光标会退回换行符之前（DOM 选区说了不算），
       补一个零宽占位符把光标钉在空行上，否则回车后输入的字会跑到上一行 */
    var atEnd;
    if (whole) {
      atEnd = !nextVisible(whole);
    } else {
      range.deleteContents();
      var tail = range.cloneRange();
      tail.selectNodeContents(node);
      tail.setStart(range.endContainer, range.endOffset);
      atEnd = !tail.cloneContents().textContent;
    }
    var tn = document.createTextNode('\n' + (atEnd ? ZERO_WIDTH : ''));
    if (whole) whole.parentNode.replaceChild(tn, whole);
    else range.insertNode(tn);
    var r = document.createRange();
    r.setStart(tn, tn.length);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    savedRange = r.cloneRange();
    syncModel();
    return true;
  }

  /* 文字框按 pre-wrap 单块渲染：回车必须插成换行符，
     不能让 contenteditable 默认行为造出 DIV/P 块（会断行高、吞掉行内样式）。
     必须挂在 document 上委托：编辑期间元素重绘会替换节点，
     挂在节点身上的监听器会随旧节点一起游离而失效 */
  function onKeydown(e) {
    if (!editId || e.key !== 'Enter' || e.isComposing) return;
    var node = editingNode();
    if (!node || e.target !== node) return;
    e.preventDefault();
    insertNewline();
    PS.bus.emit('text-selchange');
  }

  /* 编辑态粘贴：原生 paste 会把来源网页的 DIV/P 和任意属性直接搬进 contenteditable，
     排版当场乱掉，危险属性也要等 blur 结束编辑才被清洗——这里先清洗再插入 */
  function escText(s) {
    return String(s).replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; })
      .replace(/\r\n?/g, '\n').replace(/\n/g, '<br>');
  }

  function onPaste(e) {
    if (!editId) return;
    var node = editingNode();
    if (!node || !node.contains(e.target)) return;
    var cd = e.clipboardData;
    /* 编辑态挂着但节点已被重绘掉（attribute 没了）时不拦粘贴 */
    if (!cd || node.getAttribute('contenteditable') !== 'true') return;
    var payload = cd.getData('text/html') ? sanitize(cd.getData('text/html'))
                                          : escText(cd.getData('text/plain') || '');
    if (!payload) { e.preventDefault(); return; }
    e.preventDefault();
    /* 先走原生命令：粘贴得进 contenteditable 自己的撤销栈，
       否则编辑态内按 ⌘Z 会跳过这次粘贴直接回到更早的状态 */
    if (!document.execCommand('insertHTML', false, payload)) {
      var sel = window.getSelection();
      if (!sel.rangeCount) return;
      var range = sel.getRangeAt(0).cloneRange();
      range.deleteContents();
      var tpl = document.createElement('template');
      tpl.innerHTML = payload;
      var frag = document.createDocumentFragment();
      while (tpl.content.firstChild) frag.appendChild(tpl.content.firstChild);
      if (!frag.childNodes.length) return;
      var last = frag.lastChild;
      range.insertNode(frag);
      var r = document.createRange();
      r.setStartAfter(last);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    }
    saveRange();
    syncModel();
    PS.bus.emit('text-selchange');
  }

  function onBlur() {
    setTimeout(function () {
      var node = editingNode();
      var a = document.activeElement;
      if (!node) return;
      if (a === node) return;
      /* 焦点还在面板里（用户正在填字号框/拖取色器）或最近一次按下发生在面板上：
         保持编辑态，等用户真的点回画布再收尾 */
      if (inPanel(a) || panelTouch) return;
      PS.text.end();
    }, 0);
  }

  /* 脱离编辑态：解掉编辑期挂上的全部监听并还原节点属性（end 与 abort 共用） */
  function detach(node) {
    document.removeEventListener('selectionchange', onSelChange);
    document.removeEventListener('keydown', onKeydown, true);
    document.removeEventListener('paste', onPaste, true);
    savedRange = null;
    latch = null;
    /* 编辑结束：进行中的局部动作窗口跟着关掉，别让下一次编辑 inherit 上一步的粒度 */
    if (PS.history.closeOp) PS.history.closeOp();
    if (!node) return;
    node.removeEventListener('blur', onBlur);
    node.removeEventListener('input', onInput);
    node.removeAttribute('contenteditable');
    node.classList.remove('editing');
    delete node.dataset.editing;
    node._text = null;   /* 编辑期 DOM 被手改过，样式缓存不可信，下次强制重写 */
  }

  /* ---------- 编辑生命周期 ---------- */
  PS.text = {
    editingId: function () { return editId; },
    sanitize: sanitize,
    localState: localState,
    latchSelection: latchSelection,
    echoRange: echoRange,
    exec: exec,
    applyColor: applyColor,
    applyProp: applyProp,
    partialState: partialState,

    /* 把编辑中的 DOM 同步进模型（el.html），但不重渲染节点，所以光标与选区都不受影响。
       编辑期间内容只在 DOM 里：历史快照、自动存档、模板取用抄的都是 el.html，
       不同步就会出现「提交了一份不含本次编辑内容的基准」——用户只想撤销字号，
       却把刚打的字和刚做的局部样式一起吃掉。只读不写，重复调用无害。 */
    flush: function () {
      if (!editId) return false;
      var el = PS.byId(editId), node = PS.view.nodeOf(editId);
      if (!el || !node) return false;
      el.html = sanitize(node.innerHTML);
      return true;
    },

    begin: function (id, opts) {
      var el = PS.byId(id);
      if (!el || el.type !== 'text' || editId === id) return;
      PS.text.end();
      editId = id;
      savedRange = null;
      latch = null;
      var node = PS.view.nodeOf(id);
      if (!node) { editId = null; return; }   /* 别把 editId 挂在无主元素上，否则全局快捷键被编辑态吞掉 */
      node.dataset.editing = '1';
      node.setAttribute('contenteditable', 'true');
      node.spellcheck = false;
      node.classList.add('editing');
      node.focus();
      if (opts && opts.selectAll) {
        var r = document.createRange();
        r.selectNodeContents(node);
        var s = window.getSelection();
        s.removeAllRanges(); s.addRange(r);
      }
      saveRange();
      document.addEventListener('selectionchange', onSelChange);
      document.addEventListener('keydown', onKeydown, true);
      document.addEventListener('paste', onPaste, true);
      node.addEventListener('blur', onBlur);
      node.addEventListener('input', onInput);
      /* 会话基线：这一整段输入在历史里算一步（见 js/history.js 的 amend） */
      if (PS.history.openSession) PS.history.openSession();
      PS.view.renderSelection();
      PS.bus.emit('text-edit', true);
      PS.bus.emit('text-selchange');
    },

    end: function () {
      if (!editId) return;
      var el = PS.byId(editId), node = PS.view.nodeOf(editId);
      detach(node);
      editId = null;
      if (el && node) {
        el.html = sanitize(node.innerHTML);
        PS.view.updateEl(el.id);
      }
      PS.history.commit();
      PS.bus.emit('text-edit', false);
      PS.bus.emit('text-selchange');
      PS.bus.emit('inspector-refresh');
    },

    /* 撤销/重做换态时用：只收尾编辑态（解监听、复位 editId），不把 DOM 写回模型。
       此刻模型已是快照内容，写回等于让一次撤销看起来没生效。 */
    abort: function () {
      if (!editId) return;
      detach(PS.view.nodeOf(editId));
      editId = null;
      PS.bus.emit('text-edit', false);
      PS.bus.emit('text-selchange');
    }
  };
})(window.PS = window.PS || {});
