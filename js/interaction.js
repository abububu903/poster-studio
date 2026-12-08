/* ===== 交互：选中 / 移动 / 缩放 / 旋转 / 吸附 ===== */
(function (PS) {
  'use strict';

  var stage, drag = null;
  var nudgeTimer = null;   /* 方向键微调的合并提交计时器 */

  function refreshSel(prevIds) {
    var seen = {};
    (prevIds || []).concat(PS.selIds).forEach(function (id) {
      if (seen[id]) return;
      seen[id] = 1;
      var el = PS.byId(id);
      if (el) PS.view.updateEl(el.id);
    });
    PS.view.renderSelection();
    PS.bus.emit('selection');
  }

  function applySelection(ids) {
    var prevIds = PS.selIds.slice();
    var unchanged = PS.sel === (ids.length === 1 ? ids[0] : null) &&
      PS.selIds.length === ids.length &&
      PS.selIds.every(function (v, i) { return v === ids[i]; });
    if (unchanged) return;
    PS.sel = ids.length === 1 ? ids[0] : null;
    PS.selIds = ids;
    refreshSel(prevIds);
  }

  /* 单选一个元素，不扩到它所在的组（⌥+点击 / 双击进组内编辑用） */
  PS.selectSingle = function (id) { applySelection(id ? [id] : []); };

  /* 点选：元素若已编组，整组一起选中 */
  PS.select = function (id) {
    applySelection(id ? PS.expandGroups([id]) : []);
  };

  /* 点选空白 / 框选结束 / 批量插入：整体替换选中集合（按组撑满） */
  PS.setSelection = function (ids) {
    applySelection(PS.expandGroups(ids));
  };

  /* shift+点击：整组进/出选中集合（组内有一项未选视为"未选中"，点击即补齐整组） */
  PS.toggleSelect = function (id) {
    var gids = PS.expandGroups([id]);
    var has = gids.every(function (x) { return PS.selIds.indexOf(x) >= 0; });
    var set = {};
    PS.selIds.forEach(function (x) { set[x] = 1; });
    gids.forEach(function (x) { if (has) delete set[x]; else set[x] = 1; });
    PS.setSelection(Object.keys(set));
  };

  /* 画布坐标（已除缩放） */
  function pt(e) {
    var r = stage.getBoundingClientRect();
    return { x: (e.clientX - r.left) / PS.view.zoom, y: (e.clientY - r.top) / PS.view.zoom };
  }

  PS.interaction = {
    init: function () {
      stage = document.getElementById('stage');

      stage.addEventListener('pointerdown', function (e) {
        if (e.button !== 0) return;
        if (PS.crop && PS.crop.isActive()) return; /* 裁剪模式：交互交给裁剪 UI */
        if (PS.pixel && PS.pixel.isActive()) return; /* 像素编辑模式：交互交给像素 UI */
        /* 文字编辑态：点内部交给 contenteditable；点外部先结束编辑 */
        var ed = PS.text.editingId();
        if (ed) {
          var en = PS.view.nodeOf(ed);
          if (en && en.isContentEditable && en.contains(e.target)) return;
          PS.text.end();   /* 节点已不可编辑（卡死）时也走这里收尾，恢复可点选 */
        }
        /* 按住空格：这一拖是平移画布，不是选中/移动元素 */
        if (PS.view.panKey) { e.preventDefault(); startPan(e); return; }
        var gHandle = e.target.closest('.grad-dir-handle');
        var hEl = e.target.closest('.ps-handle');
        var elNode = e.target.closest('.el');
        if (gHandle && PS.sel && PS.selIds.length === 1) {
          var gel = PS.byId(PS.sel);
          var isGradEl = gel && (gel.type === 'rect' || (gel.type === 'image' && gel.shape));
          var gFill = (gel && gel.type === 'image' && gel.shape) ? gel.shape.fill : (gel && gel.fill);
          if (isGradEl && gFill && gFill.type === 'linear') {
            e.preventDefault();
            startGradDrag(e, gel);
          }
        } else if (hEl && PS.sel && PS.selIds.length === 1) {
          var el = PS.byId(PS.sel);
          if (!el) return;
          e.preventDefault();
          if (hEl.dataset.handle === 'rot') startRotate(e, el);
          else startResize(e, el, hEl.dataset.handle);
        } else if (elNode) {
          e.preventDefault();
          var id = elNode.dataset.id;
          if (e.shiftKey) { PS.toggleSelect(id); return; }
          /* ⌥+点击：只选这一个成员（改组内单件的属性要用这条路） */
          if (e.altKey) PS.selectSingle(id);
          else if (PS.selIds.indexOf(id) < 0) PS.select(id);
          startMove(e, PS.selected(), e.altKey);
        } else {
          startMarquee(e);
        }
      });

      /* 画布外灰色区域：点击取消选中，拖拽框选（坐标需转换到画布空间） */
      var viewport = document.getElementById('viewport');
      viewport.addEventListener('pointerdown', function (e) {
        if (e.button !== 0) return;
        if (stage.contains(e.target)) return;
        if (PS.crop && PS.crop.isActive()) return;
        if (PS.pixel && PS.pixel.isActive()) return;
        if (PS.view.panKey) { e.preventDefault(); startPan(e); return; }
        var ed = PS.text.editingId();
        if (ed) {
          var en = PS.view.nodeOf(ed);
          if (en && en.contains(e.target)) return;
          PS.text.end();
        }
        /* 用 stage 坐标系起一个框选：pt() 基于 stage.getBoundingClientRect，
           灰色区域上的点击也能换算出正确的画布坐标 */
        startMarquee(e);
      });

      /* 双击：文字进入就地编辑；图片进入裁剪。都用单选——编辑的是组内一件，
         整组选中会让右面板停在多选表单上，局部样式控件就没了 */
      stage.addEventListener('dblclick', function (e) {
        if (PS.pixel && PS.pixel.isActive()) return;
        /* 编辑态卡死自愈：editId 挂着但节点已不可编辑时先收尾，否则 begin 会直接 return */
        var edNow = PS.text.editingId();
        if (edNow) {
          var enNow = PS.view.nodeOf(edNow);
          if (!enNow || !enNow.isContentEditable) PS.text.end();
        }
        var n = e.target.closest('.el-text');
        if (n) {
          PS.selectSingle(n.dataset.id);
          PS.text.begin(n.dataset.id);
          return;
        }
        var ni = e.target.closest('.el-image');
        if (ni) {
          PS.selectSingle(ni.dataset.id);
          var iel = PS.byId(ni.dataset.id);
          /* 形状不是位图：面板本来就没给它裁剪按钮，双击也不该偷偷进裁剪，
             改成开形状面板换轮廓（替换态） */
          if (iel && iel.shape && PS.shapePanel) PS.shapePanel.openForReplace(iel.id);
          else PS.crop.begin(ni.dataset.id);
          return;
        }
        /* 其余元素（矩形等）：双击单选它，右面板切到单件属性表单，
           打组后也能改填充/描边/圆角/尺寸 */
        var ne = e.target.closest('.el');
        if (ne) PS.selectSingle(ne.dataset.id);
      });

      /* 拖入图片文件插入：落在我松手的那个点，不是画布正中 */
      stage.addEventListener('dragover', function (e) { e.preventDefault(); });
      stage.addEventListener('drop', function (e) {
        e.preventDefault();
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
          PS.image.insertFiles(e.dataTransfer.files, pt(e));
        }
      });
      /* 画布外松手也不让浏览器直接打开文件 */
      window.addEventListener('dragover', function (e) { e.preventDefault(); });
      window.addEventListener('drop', function (e) { e.preventDefault(); });

      /* 右键：快速选中 + 层级/常用操作菜单 */
      stage.addEventListener('contextmenu', function (e) {
        if (PS.crop && PS.crop.isActive()) { e.preventDefault(); return; }
        if (PS.pixel && PS.pixel.isActive()) { e.preventDefault(); return; }
        e.preventDefault();
        var ed = PS.text.editingId();
        if (ed) {
          var en = PS.view.nodeOf(ed);
          if (en && en.contains(e.target)) return; /* 编辑态内交给浏览器（拼写等） */
          PS.text.end();
        }
        var elNode = e.target.closest('.el');
        if (elNode) {
          var id = elNode.dataset.id;
          if (PS.selIds.indexOf(id) < 0) PS.select(id); /* 右键即选中；已在多选中则保持整组 */
          var gi = PS.selGroupInfo();
          var els = PS.selected();
          var canGroup = els.length >= 2 && !(gi.count === 1 && gi.whole);
          var canUngroup = gi.count === 1 && gi.whole;
          var canAlign = els.length >= 2;
          var items = [
            { label: '置顶', fn: function () { reorderSel('front'); } },
            { label: '上移一层', fn: function () { reorderSel('up'); } },
            { label: '下移一层', fn: function () { reorderSel('down'); } },
            { label: '置底', fn: function () { reorderSel('back'); } }
          ];
          if (canAlign) {
            items.push({ sep: true });
            items.push(
              { label: '左对齐', fn: function () { alignSel('left'); } },
              { label: '水平居中', fn: function () { alignSel('hcenter'); } },
              { label: '右对齐', fn: function () { alignSel('right'); } },
              { label: '顶对齐', fn: function () { alignSel('top'); } },
              { label: '垂直居中', fn: function () { alignSel('vcenter'); } },
              { label: '底对齐', fn: function () { alignSel('bottom'); } }
            );
          }
          items.push({ sep: true });
          items.push(
            { label: '编组 (⌘G)', disabled: !canGroup, fn: function () { PS.group(); } },
            { label: '解组 (⇧G)', disabled: !canUngroup, fn: function () { PS.ungroup(); } },
            { sep: true },
            { label: '复制 (⌘D)', fn: function () { PS.actions.duplicateSelected(); } },
            { label: '删除 (Delete)', danger: true, fn: function () { PS.actions.deleteSelected(); } }
          );
          openMenu(e.clientX, e.clientY, items);
        } else {
          openMenu(e.clientX, e.clientY, [
            { label: '全选', fn: function () { PS.selectAll(); } },
            { label: '取消选择', fn: function () { PS.select(null); } },
            { sep: true },
            { label: '粘贴 (⌘V)', disabled: !PS.clipboard.has(), fn: function () { PS.clipboard.paste(); } }
          ]);
        }
      });

      document.addEventListener('pointermove', function (e) {
        if (!drag) return;
        /* 移动过来时按键已经不在了 = 那一下 up 丢在了窗口外。这一次移动就是迟到的收尾
           信号，否则虚线框会没有按下鼠标也跟着走 */
        if (e.buttons === 0) { abortDrag(); return; }
        drag.move(e);
      });
      document.addEventListener('pointerup', function (e) {
        if (!drag) return;
        var d = drag; drag = null;
        PS.view.showGuides([]);
        PS.view.hud(null);
        d.up(e);
      });
    },

    /* 供外部（方向键）复用：作用于整个选中集合。
       一次长按会产生几十次调用：移动立即生效，但提交要合并成一步，
       否则一次微调就把 50 层历史吃光，还每次都重绘面板与落盘 */
    nudge: function (dx, dy) {
      var els = PS.selected();
      if (!els.length) return;
      els.forEach(function (el) { el.x += dx; el.y += dy; });
      PS.view.updateEls(els.map(function (el) { return el.id; }));
      PS.bus.emit('inspector-refresh');
      clearTimeout(nudgeTimer);
      nudgeTimer = setTimeout(function () {
        nudgeTimer = null;
        PS.history.commit();
      }, 400);
    },

    /* 方向键抬起 / 切换工具前调用，把未提交的一串微调收成一步 */
    flushNudge: function () {
      if (!nudgeTimer) return;
      clearTimeout(nudgeTimer);
      nudgeTimer = null;
      PS.history.commit();
    },

    /* 供外部（面板对齐按钮）复用 */
    alignSel: alignSel
  };

  /* ---- 空格平移：只滚视口，不碰模型，所以没有历史提交 ---- */
  function startPan(e) {
    var vp = document.getElementById('viewport');
    var x0 = e.clientX, y0 = e.clientY, l0 = vp.scrollLeft, t0 = vp.scrollTop;
    document.body.classList.add('panning');
    drag = {
      move: function (ev) {
        vp.scrollLeft = l0 - (ev.clientX - x0);
        vp.scrollTop = t0 - (ev.clientY - y0);
      },
      up: endPan,
      cancel: endPan
    };
    function endPan() { document.body.classList.remove('panning'); }
  }

  /* ---- 移动（单元素 / 多选整组）+ 智能吸附 ---- */
  function startMove(e, els, altKey) {
    if (!els || !els.length) return;
    var p0 = pt(e), moved = false;
    var start = els.map(function (el) { return { el: el, x: el.x, y: el.y }; });
    var ids = els.map(function (el) { return el.id; });
    var bb0 = groupBBox(start);
    var duped = false;

    drag = {
      move: function (ev) {
        var p = pt(ev);
        var dx = p.x - p0.x, dy = p.y - p0.y;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) moved = true;
        /* 复制挂在「拖」这个动作上，不挂在 ⌥ 起手式上：⌥+按下不动仍只是选组内单件 */
        if (altKey && moved && !duped) {
          duped = true;
          var copies = dupForDrag(ids);
          start = copies.map(function (el) { return { el: el, x: el.x, y: el.y }; });
          ids = copies.map(function (el) { return el.id; });
          bb0 = groupBBox(start);
          PS.setSelection(ids);
        }
        if (ev.shiftKey) { /* 锁定单轴 */
          if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0;
        }
        var snap = snapBox(ids, bb0.w, bb0.h, bb0.x + dx, bb0.y + dy);
        var fx = snap.x - bb0.x, fy = snap.y - bb0.y;
        start.forEach(function (s) {
          s.el.x = Math.round(s.x + fx);
          s.el.y = Math.round(s.y + fy);
        });
        PS.view.updateEls(ids);
        PS.view.showGuides(snap.guides);
        PS.view.hud(Math.round(snap.x) + ', ' + Math.round(snap.y), ev.clientX, ev.clientY);
      },
      up: endDrag,
      cancel: endDrag
    };
    function endDrag() {
      if (moved) PS.history.commit();
      PS.bus.emit('inspector-refresh');
    }
  }

  /* ⌥+拖拽用的副本：零偏移落回原处。整组一起拖才另立新组；只拖组里一件时
     副本独立出去（与 ⌘D 一致），否则复制体会挂进原组，多出个原组的新成员。
     不复用 PS.dup——它 +20 是给 ⌘D 的错位落点，且无条件 delete copy.g */
  function dupForDrag(ids) {
    var gmap = {};
    var copies = ids.map(function (id) {
      var el = PS.byId(id);
      if (!el) return null;
      var c = JSON.parse(JSON.stringify(el));
      c.id = PS.newId();
      delete c.tpl;   /* 副本不带模板印记：拖出来的东西不该写回原模板 */
      if (c.g) {
        if (!(c.g in gmap)) {
          var mates = PS.idsOfGroup(c.g);
          gmap[c.g] = mates.every(function (m) { return ids.indexOf(m) >= 0; })
            ? PS.newGroupId() : null;
        }
        if (gmap[c.g]) c.g = gmap[c.g]; else delete c.g;
      }
      PS.add(c);
      return c;
    }).filter(Boolean);
    PS.view.renderAll();
    return copies;
  }

  /* 组包围盒（不含旋转，够吸附与显示用） */
  function groupBBox(start) {
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    start.forEach(function (s) {
      x0 = Math.min(x0, s.x); y0 = Math.min(y0, s.y);
      x1 = Math.max(x1, s.x + s.el.w); y1 = Math.max(y1, s.y + s.el.h);
    });
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  PS.groupBBox = function () { return groupBBox(PS.selected().map(function (el) { return { el: el, x: el.x, y: el.y }; })); };

  /* ---- 对齐（多选≥2 元素）---- */
  function alignSel(mode) {
    var els = PS.selected();
    if (els.length < 2) return;
    var xs = els.map(function (e) { return e.x; });
    var ys = els.map(function (e) { return e.y; });
    var rights = els.map(function (e) { return e.x + e.w; });
    var bots = els.map(function (e) { return e.y + e.h; });
    var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, rights);
    var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, bots);
    var centerX = (minX + maxX) / 2, centerY = (minY + maxY) / 2;
    els.forEach(function (e) {
      if (mode === 'left') e.x = minX;
      else if (mode === 'hcenter') e.x = centerX - e.w / 2;
      else if (mode === 'right') e.x = maxX - e.w;
      else if (mode === 'top') e.y = minY;
      else if (mode === 'vcenter') e.y = centerY - e.h / 2;
      else if (mode === 'bottom') e.y = maxY - e.h;
    });
    PS.view.updateEls(els.map(function (e) { return e.id; }));
    PS.history.commit();
    PS.bus.emit('inspector-refresh');
  }

  function snapBox(excludeIds, w, h, nx, ny) {
    var T = 6 / PS.view.zoom;
    var c = PS.state.canvas;
    var guides = [];

    var targetsX = [0, c.width / 2, c.width], targetsY = [0, c.height / 2, c.height];
    PS.state.elements.forEach(function (o) {
      if (excludeIds.indexOf(o.id) >= 0) return;
      targetsX.push(o.x, o.x + o.w / 2, o.x + o.w);
      targetsY.push(o.y, o.y + o.h / 2, o.y + o.h);
    });

    var mineX = [[nx, 'l'], [nx + w / 2, 'c'], [nx + w, 'r']];
    var mineY = [[ny, 't'], [ny + h / 2, 'm'], [ny + h, 'b']];

    var bestX = null, bestY = null;
    mineX.forEach(function (m) {
      targetsX.forEach(function (t) {
        var d = Math.abs(m[0] - t);
        if (d <= T && (!bestX || d < bestX.d)) bestX = { d: d, dx: t - m[0], pos: t };
      });
    });
    mineY.forEach(function (m) {
      targetsY.forEach(function (t) {
        var d = Math.abs(m[0] - t);
        if (d <= T && (!bestY || d < bestY.d)) bestY = { d: d, dy: t - m[0], pos: t };
      });
    });

    if (bestX) { nx += bestX.dx; guides.push({ axis: 'x', pos: bestX.pos }); }
    if (bestY) { ny += bestY.dy; guides.push({ axis: 'y', pos: bestY.pos }); }
    return { x: Math.round(nx), y: Math.round(ny), guides: guides };
  }

  /* ---- 右键菜单 ---- */
  var menuEl = null;

  function closeMenu() {
    if (menuEl && menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
    menuEl = null;
  }

  function reorderSel(dir) {
    if (!PS.selIds.length) return;
    PS.reorderMany(PS.selIds.slice(), dir);
    PS.view.renderAll();
    PS.history.commit();
    PS.bus.emit('inspector-refresh');
  }

  function openMenu(cx, cy, items) {
    closeMenu();
    var m = document.createElement('div');
    m.className = 'ctx-menu';
    items.forEach(function (it) {
      if (it.sep) {
        var s = document.createElement('div');
        s.className = 'ctx-sep';
        m.appendChild(s);
        return;
      }
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'ctx-item' + (it.danger ? ' danger' : '');
      b.textContent = it.label;
      if (it.disabled) b.disabled = true;
      b.addEventListener('click', function () {
        closeMenu();
        it.fn();
      });
      m.appendChild(b);
    });
    document.body.appendChild(m);
    /* 视口内收敛，避免溢出屏幕 */
    var r = m.getBoundingClientRect();
    m.style.left = Math.min(cx, window.innerWidth - r.width - 6) + 'px';
    m.style.top = Math.min(cy, window.innerHeight - r.height - 6) + 'px';
    menuEl = m;
  }

  /* 任意按下 / Esc / 滚动缩放都收起菜单（点在菜单自身上除外，否则 click 来不及触发） */
  document.addEventListener('pointerdown', function (e) {
    /* 新的主指针按下 = 上一次手势的 pointerup 永远不会来了（窗口外松开、被系统抢走），
       先把陈旧手势收掉，否则它的 up 会挂到这一次点击身上 */
    if (drag && e.isPrimary !== false) abortDrag();
    if (menuEl && menuEl.contains(e.target)) return;
    closeMenu();
  }, true);
  document.addEventListener('pointercancel', function () { if (drag) abortDrag(); }, true);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeMenu(); }, true);
  document.addEventListener('scroll', closeMenu, true);
  window.addEventListener('resize', closeMenu);
  window.addEventListener('blur', closeMenu);

  /* 收尾一个「没有抬起」的手势：清状态、撤掉拖拽期间的视觉残留，
     并走各手势自己的 cancel（等价于 up，但框选那种依赖落点坐标的不做） */
  function abortDrag() {
    var d = drag;
    drag = null;
    PS.view.showGuides([]);
    PS.view.hud(null);
    if (d.cancel) d.cancel();
  }

  /* 缩放 / 旋转 / 渐变方向：正常抬起和「没抬起就收尾」是同一件事——落一步历史、刷面板 */
  function endCommit() { PS.history.commit(); PS.bus.emit('inspector-refresh'); }

  /* ---- 空白处拖拽框选 ---- */
  function startMarquee(e) {
    var p0 = pt(e), moved = false, additive = e.shiftKey;
    var box = document.createElement('div');
    box.className = 'marquee';

    drag = {
      /* 没抬起就收尾：只撤掉虚线框，不拿陈旧的落点去改选中 */
      cancel: function () { if (box.parentNode) box.parentNode.removeChild(box); },
      move: function (ev) {
        var p = pt(ev);
        if (Math.abs(p.x - p0.x) > 2 || Math.abs(p.y - p0.y) > 2) {
          if (!moved) { moved = true; document.getElementById('overlay').appendChild(box); }
        }
        if (!moved) return;
        var x = Math.min(p0.x, p.x), y = Math.min(p0.y, p.y);
        var w = Math.abs(p.x - p0.x), h = Math.abs(p.y - p0.y);
        box.style.left = x + 'px'; box.style.top = y + 'px';
        box.style.width = w + 'px'; box.style.height = h + 'px';
      },
      up: function (ev) {
        if (box.parentNode) box.parentNode.removeChild(box);
        if (!moved) {
          if (!additive) PS.select(null);
          return;
        }
        var p = pt(ev);
        var x0 = Math.min(p0.x, p.x), y0 = Math.min(p0.y, p.y);
        var x1 = Math.max(p0.x, p.x), y1 = Math.max(p0.y, p.y);
        var hits = PS.state.elements.filter(function (el) {
          return el.x < x1 && el.x + el.w > x0 && el.y < y1 && el.y + el.h > y0;
        }).map(function (el) { return el.id; });
        if (additive) {
          var merged = PS.selIds.slice();
          hits.forEach(function (id) { if (merged.indexOf(id) < 0) merged.push(id); });
          PS.setSelection(merged);
        } else {
          PS.setSelection(hits);
        }
      }
    };
  }

  /* ---- 缩放（支持旋转态，锚定对边/对角） ---- */
  function startResize(e, el, handle) {
    var p0 = pt(e);
    var g0 = { x: el.x, y: el.y, w: el.w, h: el.h, rotation: el.rotation };
    var MIN = PS.LIMITS.minSize;

    /* 符号：handle 相对锚点所在方向 */
    var sx = { w: -1, nw: -1, sw: -1, e: 1, ne: 1, se: 1, n: 0, s: 0, rot: 0 }[handle];
    var sy = { n: -1, ne: -1, nw: -1, s: 1, se: 1, sw: 1, e: 0, w: 0, rot: 0 }[handle];
    /* 锚点 = 对边/对角，局部符号取反 */
    var ax = -sx, ay = -sy;

    drag = {
      move: function (ev) {
        var p = pt(ev);
        var D = { x: p.x - p0.x, y: p.y - p0.y };
        var A = PS.geom.axes(g0.rotation);
        var dl = { x: D.x * A.u.x + D.y * A.u.y, y: D.x * A.v.x + D.y * A.v.y }; /* 世界→局部 */

        var nw = g0.w, nh = g0.h;
        if (el.type === 'text') {
          /* 文字：任何手柄都只按水平方向调宽，高度由内容回测 */
          nw = g0.w + (sx !== 0 ? sx * dl.x : dl.x);
          nh = g0.h;
        } else {
          if (sx) nw = g0.w + sx * dl.x;
          if (sy) nh = g0.h + sy * dl.y;
        }

        if (sx && sy && (el.type === 'image' ? !ev.shiftKey : ev.shiftKey)) {
          /* 等比：图片角手柄默认等比（shift 自由拉伸）；其他元素 shift 等比 */
          var scale = 1 + (sx * dl.x / g0.w + sy * dl.y / g0.h) / 2;
          nw = g0.w * scale; nh = g0.h * scale;
        }
        nw = Math.max(MIN, nw); nh = Math.max(MIN, nh);

        var c0 = { x: g0.x + g0.w / 2, y: g0.y + g0.h / 2 };
        /* 锚点世界坐标（原几何） */
        var A0 = { x: c0.x + (ax * g0.w / 2) * A.u.x + (ay * g0.h / 2) * A.v.x,
                   y: c0.y + (ax * g0.w / 2) * A.u.y + (ay * g0.h / 2) * A.v.y };
        /* 新中心 = 锚点 + 局部偏移(取反) 旋转回世界 */
        var cx = A0.x + (-ax * nw / 2) * A.u.x + (-ay * nh / 2) * A.v.x;
        var cy = A0.y + (-ax * nw / 2) * A.u.y + (-ay * nh / 2) * A.v.y;

        el.w = Math.round(nw); el.h = Math.round(nh);
        el.x = Math.round(cx - nw / 2); el.y = Math.round(cy - nh / 2);
        PS.view.updateEl(el.id);
        PS.view.hud(Math.round(el.w) + ' × ' + Math.round(el.h), ev.clientX, ev.clientY);
      },
      up: endCommit,
      cancel: endCommit
    };
  }

  /* ---- 旋转 ---- */
  function startRotate(e, el) {
    var c = PS.geom.center(el);
    var p0 = pt(e);
    var a0 = Math.atan2(p0.y - c.y, p0.x - c.x);
    var startRot = el.rotation;

    drag = {
      move: function (ev) {
        var p = pt(ev);
        var a = Math.atan2(p.y - c.y, p.x - c.x);
        var deg = startRot + (a - a0) * 180 / Math.PI;
        deg = Math.round(deg);
        if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
        deg = ((deg + 180) % 360 + 360) % 360 - 180;
        el.rotation = deg;
        PS.view.updateEl(el.id);
        PS.view.hud(deg + '°', ev.clientX, ev.clientY);
      },
      up: endCommit,
      cancel: endCommit
    };
  }
  /* ---- 渐变方向拖拽 ---- */
  function startGradDrag(e, el) {
    var c = PS.geom.center(el);
    var A = PS.geom.axes(el.rotation);

    drag = {
      move: function (ev) {
        var p = pt(ev);
        var dx = p.x - c.x, dy = p.y - c.y;
        var lx = dx * A.u.x + dy * A.u.y;
        var ly = dx * A.v.x + dy * A.v.y;
        var angle = Math.atan2(lx, -ly) * 180 / Math.PI;
        angle = Math.round(((angle % 360) + 360) % 360);
        var fillObj = (el.type === 'image' && el.shape) ? el.shape.fill : el.fill;
        if (fillObj && fillObj.type === 'linear') fillObj.angle = angle;
        if (el.type === 'image' && el.shape && PS.shape) PS.shape.setFill(el, el.shape.fill);
        PS.view.updateEl(el.id);
        PS.view.hud(angle + '°', ev.clientX, ev.clientY);
      },
      up: endCommit,
      cancel: endCommit
    };
  }
})(window.PS = window.PS || {});
