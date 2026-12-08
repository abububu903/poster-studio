/* ===== 模板：整版 + 组件两级（阶段⑤-B） =====
   模板只是"元素生成器"：套用走正常的数据模型，套完可以继续编辑、可撤销，
   不引入第二套渲染路径。模板多大放进去就多大，画布尺寸不动、元素一律不缩
   （设计出血的部分照旧留在画板外，跟用户确认过的口径）。
   套出来的元素保留记录里原有的分组（g 字段）：组件套出来是一组，
   整版套出来是「多个组件各自的组」，点任一成员即整组选中（r145 起整版不再并成一大组）。 */
(function (PS) {
  'use strict';

  var STORE = 'poster-studio.templates.v1';
  PS.TPL_STORAGE_KEY = STORE;    /* 图片池回收要知道哪些 key 还被模板引用，见 PS.liveBlobIds */
  var BOX = { w: 138, h: 100 };          /* 整版缩略盒：面板一列，卡片宽 */
  var BOX_C = { w: 60, h: 68 };          /* 组件缩略盒：面板两列，宽度按面板实算（见 compThumbW） */

  /* 组件卡片是两列，缩略图宽度跟着面板走。缩放比必须用真实宽度算，
     写死一个数的话图会按 94 铺、被 60 的盒子裁掉右边一条。 */
  function compThumbW() {
    var host = document.getElementById('tpl-list');
    if (!host) return BOX_C.w;
    var cs = getComputedStyle(host);
    /* clientWidth 含 padding，要扣掉才是网格宽度；再减列间距和卡片的 padding + 边框 */
    var inner = host.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    return Math.max(40, Math.floor((inner - 8) / 2) - 14);
  }

  /* 组件分类按名字对号（用户定的口径：头图 / 容器 / 标题）。
     他自己新存的组件不在表里，落到最后那个「其他」，不会看不见。 */
  var COMP_CATS = ['头图', '容器', '标题', '其他'];
  var COMP_CAT = {
    背景模板: '头图',
    容器1: '容器', 容器2: '容器', 容器3: '容器',
    标题: '标题', '标题-序号': '标题'
  };

  function catOf(t) { return COMP_CAT[t.name] || '其他'; }

  /* ---- 几何：整套元素的包围盒与平移 ---- */
  function bbox(els) {
    var x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    els.forEach(function (e) {
      x1 = Math.min(x1, e.x); y1 = Math.min(y1, e.y);
      x2 = Math.max(x2, e.x + e.w); y2 = Math.max(y2, e.y + e.h);
    });
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }

  function moveEls(els, dx, dy) {
    els.forEach(function (e) { e.x += dx; e.y += dy; });
    return els;
  }

  /* 组件套出来打成一个组：点任一成员即整组选中。
     整版不走这里（r145）——它要的是「多个组件各自的组」，见 applyPage。 */
  function asGroup(els) {
    var g = PS.newGroupId();
    els.forEach(function (e) { e.g = g; });
    return els;
  }

  /* ---- 套用 ---- */
  function busyEditing() {
    if (PS.pixel && PS.pixel.isActive()) {
      hint('像素编辑未结束，先 Enter 应用或 Esc 取消');
      return true;
    }
    if (PS.crop && PS.crop.isActive()) PS.crop.cancel();
    if (PS.text.editingId()) PS.text.end();
    return false;
  }

  function hint(text) {
    PS.view.hud(text, window.innerWidth / 2, window.innerHeight / 2);
    setTimeout(function () { PS.view.hud(''); }, 1800);
  }

  /* 套进画布的元素带一枚「我是哪个模板来的」印记：右面板靠它把保存入口原地换成更新入口。
     印记跟着元素进项目存档，所以重开存档还能接着更新同一个模板；
     而三个复制出口（⌘D / ⌥ 拖副本 / 粘贴）会把它擦掉——副本不该写回原模板。 */
  function tagTpl(els, id) {
    els.forEach(function (e) { e.tpl = id; });
    return els;
  }

  /* 整版 = 多个组件的组合：套用**不再把整套并成一个组**（r145 改口径）。
     记录里原有的分组划分由 build() 的 regroupCopies 原样换 id 保留，
     套完点任一元素只选中它所属的那个组件，没编组的那几件仍是散件。 */
  function applyPage(t) {
    if (busyEditing()) return false;
    var n = PS.state.elements.length;
    if (n && !confirm('套用整版模板「' + t.name + '」会替换画布上现有的 ' + n +
      ' 个元素（可 ⌘Z 撤销）。确定？')) return false;
    var els = tagTpl(t.build(), t.id);
    var dst = PS.state.canvas;
    /* 尺寸不同也只挪位置、不缩元素：模板多大就多大，出血的部分照旧留在画板外 */
    if (t.canvas.width !== dst.width || t.canvas.height !== dst.height) {
      var b = bbox(els);
      moveEls(els, Math.round((dst.width - b.w) / 2) - b.x,
                   Math.round((dst.height - b.h) / 2) - b.y);
    }
    PS.state.elements = els;
    PS.state.canvas.background = t.canvas.background;   /* 背景属于整版设计 */
    PS.view.renderAll();
    PS.view.fitZoom();
    PS.select(null);
    PS.history.commit();
    if (PS.panels && PS.panels.syncCanvas) PS.panels.syncCanvas();
    /* 必须自己喊一次：套用前若本来就是空选中，applySelection 会判「没变化」直接早退，
       右面板那枚按钮就还挂着「保存为整版模板」，看不出已经进了编辑态。 */
    PS.bus.emit('inspector-refresh');
    hint('已套用整版「' + t.name + '」，⌘Z 可撤销');
    return true;
  }

  function applyComp(t) {
    if (busyEditing()) return false;
    var dst = PS.state.canvas;
    var els = tagTpl(asGroup(t.build()), t.id);
    var b = bbox(els);
    /* 原尺寸插入，比画板宽也不缩（模板多大就多大）；只把整套挪到画板正中 */
    moveEls(els, Math.round((dst.width - b.w) / 2) - b.x,
                 Math.round((dst.height - b.h) / 2) - b.y);
    PS.state.elements = PS.state.elements.concat(els);
    PS.view.renderAll();
    PS.setSelection(els.map(function (e) { return e.id; }));   /* 插入后整组选中，直接可挪 */
    PS.history.commit();
    PS.bus.emit('inspector-refresh');   /* 同 applyPage：空选中起步时没人会替我刷 */
    hint('已插入组件「' + t.name + '」，已编为一组');
    return true;
  }

  /* ---- 我的模板（localStorage 存结构 + srcId，图片本体在图片池） ----
     rec.elements 在内存里也保持引用式，这样缩略图和套用都不用
     反复深拷贝几 MB 的 base64（旧做法每次 renderList 拷贝 8 份）。 */
  var userTpls = [];
  var thumbCache = {};     /* 模板 id → 缩略图节点，须在 loadUser 之前声明 */

  function wrapUser(rec) {
    if (rec.kind !== 'component') {
      rec.kind = 'page';
      if (!rec.canvas) rec.canvas = { width: PS.state.canvas.width, height: PS.state.canvas.height, background: PS.state.canvas.background };
    }
    rec.build = function () {
      var els = JSON.parse(JSON.stringify(rec.elements));
      els.forEach(function (e) { e.id = PS.newId(); });
      PS.fillRefs(els);     /* 引用还原成 dataURL（loadUser 已把本体预热进缓存） */
      return PS.regroupCopies(els);
    };
    return rec;
  }

  function refIds(recs) {
    var ids = [];
    recs.forEach(function (r) {
      r.elements.forEach(function (e) {
        if (e && typeof e.src === 'object' && e.src && e.src.$b) ids.push(e.src.$b);
      });
    });
    return ids;
  }

  function toRefForm(recs) {
    recs.forEach(function (r) { r.elements = PS.refsOf(r.elements); });
    return recs;
  }

  /* 只有图片池能落盘时才把内存记录转成引用。池子打不开时 refsOf 写的本体只在这页
     内存里，引用一旦进 localStorage，下次开页（哪怕换回普通窗口）就永久解析不出来
     ——内联式虽然吃 localStorage 容量，但存档自包含、图还在。 */
  function toRefFormIfDurable(recs) {
    if (PS.blobs.durable()) toRefForm(recs);
    return recs;
  }

  function seedUser() {
    /* 全新环境（含分发出去的包）：把内置种子落成用户模板。
       种子文件本身有 1.9 MB 图片数据，落成引用后 localStorage 只留几十 KB。 */
    userTpls = wrapAll(JSON.parse(JSON.stringify(window.PS_TEMPLATE_SEED)));
    toRefFormIfDurable(userTpls);
    persistUser();
    /* 图片已进池，1.9 MB 的种子数组没有留存价值 */
    if (PS.blobs.durable()) window.PS_TEMPLATE_SEED = null;
  }

  /* 种子只在"本机还没有模板记录"时按需注入 <script>：
     同步挂在首屏会让每次开屏都解析 1.9 MB，而老用户根本用不上它。
     用脚本注入而不是 fetch 是为了兼容 file:// 直接打开。 */
  var seedWaiting = null;
  function ensureSeed(cb) {
    if (Array.isArray(window.PS_TEMPLATE_SEED)) { cb(true); return; }
    if (seedWaiting) { seedWaiting.push(cb); return; }
    seedWaiting = [cb];
    function finish(ok) {
      var wait = seedWaiting; seedWaiting = null;
      wait.forEach(function (f) { f(ok); });
    }
    var s = document.createElement('script');
    s.src = 'js/templates-seed.js';
    s.onload = function () { finish(true); };
    s.onerror = function () {
      console.warn('内置模板种子加载失败（js/templates-seed.js），模板列表从空开始');
      finish(false);
    };
    document.head.appendChild(s);
  }

  function wrapAll(list) {
    return list.filter(function (t) {
      return t && t.name && Array.isArray(t.elements) && (t.canvas || t.kind === 'component');
    }).map(wrapUser);
  }

  /* done 在模板图片本体可用之后调用（旧版内联存档或全新种子都要等一步） */
  function loadUser(done) {
    userTpls = [];
    thumbCache = {};
    var raw = null;
    try { raw = localStorage.getItem(STORE); } catch (e) { raw = null; }
    if (raw === null) {
      ensureSeed(function (ok) {
        if (ok) seedUser();
        if (done) done();
      });
      return;
    }
    try {
      var a = JSON.parse(raw || '[]');
      if (Array.isArray(a)) userTpls = wrapAll(a);
    } catch (e) { console.warn('模板列表读取失败:', e); }
    /* 早版本的存档是内联 base64：读回来就转成引用并重存一次 */
    var migrated = userTpls.some(function (r) {
      return r.elements.some(function (e) { return PS.blobs.refable(e.src); });
    });
    if (migrated) { toRefFormIfDurable(userTpls); persistUser(); }
    PS.blobs.prefetch(refIds(userTpls), function () { if (done) done(); });
  }

  function persistUser() {
    try {
      /* 图片池不可用时退回内联式，保证存档自包含（代价是可能顶到容量上限） */
      var payload = PS.blobs.durable()
        ? userTpls.map(function (r) { return Object.assign({}, r, { elements: PS.refsOf(r.elements) }); })
        : userTpls;
      localStorage.setItem(STORE, JSON.stringify(payload));
      return true;
    } catch (e) {
      hint('保存失败：容量不足（模板里的图片太大）');
      return false;
    }
  }

  function removeUser(rec) {
    if (!confirm('删除模板「' + rec.name + '」？')) return;
    userTpls = userTpls.filter(function (t) { return t !== rec; });
    persistUser();
    renderList();
  }

  /* ---- 缩略图：用真实元素节点 + scale，模板与画布共用一套渲染 ----
     build() 要深拷贝元素并把图片本体从池里内联回来，每张几 MB；
     每次开面板都重算一遍是白做的，所以节点按模板 id 缓存（见顶部 thumbCache）。 */
  function thumbNode(t) {
    var node = thumbCache[t.id];
    if (!node) { node = thumbCache[t.id] = thumb(t); }
    if (node.parentNode) node.parentNode.removeChild(node);   /* 上次的面板网格可能还挂在别处 */
    return node;
  }

  function thumb(t) {
    var isPage = t.kind === 'page';
    var tb = isPage ? BOX : { w: compThumbW(), h: BOX_C.h };   /* 组件走两列小盒，比例按真实宽度算 */
    var els = t.build();
    var cw, ch, bg;
    if (isPage) {
      cw = t.canvas.width; ch = t.canvas.height; bg = t.canvas.background;
    } else {
      var bb = bbox(els);
      cw = bb.w; ch = bb.h; bg = 'transparent';
      moveEls(els, -bb.x, -bb.y);
    }
    var k = Math.min(tb.w / cw, tb.h / ch);
    var box = document.createElement('div');
    box.className = 'tpl-thumb';
    var wrap = document.createElement('div');
    wrap.className = 'tpl-wrap';
    wrap.style.width = Math.round(cw * k) + 'px';
    wrap.style.height = Math.round(ch * k) + 'px';
    var st = document.createElement('div');
    st.className = 'tpl-stage';
    st.style.width = cw + 'px';
    st.style.height = ch + 'px';
    st.style.background = bg;
    st.style.transform = 'scale(' + k + ')';
    box.appendChild(wrap);
    wrap.appendChild(st);
    els.forEach(function (e) {
      var n = document.createElement('div');
      n.className = 'el el-' + e.type;
      n.dataset.id = e.id;
      st.appendChild(n);
      PS.view.applyStyle(e, n);
    });
    return box;
  }

  /* 画布上正挂着这套元素 → 卡片描蓝，和右面板那枚「更新模板」是同一件事的两个出口 */
  function onCanvas(t) {
    return PS.state.elements.some(function (e) { return e.tpl === t.id; });
  }

  function item(t, removable) {
    var host = document.createElement('div');
    host.className = 'tpl-item' + (removable ? ' is-user' : '');
    if (removable && onCanvas(t)) host.classList.add('is-editing');
    host.appendChild(thumbNode(t));
    var name = document.createElement('span');
    name.className = 'tpl-name';
    name.textContent = t.name;
    host.appendChild(name);
    host.addEventListener('click', function () {
      /* 套用成功就收起面板，别挡住刚放进画布的内容 */
      var ok = t.kind === 'page' ? applyPage(t) : applyComp(t);
      if (ok) setOpen(false);
    });
    if (removable) {
      var del = document.createElement('button');
      del.className = 'tpl-del';
      del.type = 'button';
      del.title = '删除这个模板';
      del.textContent = '×';
      del.addEventListener('click', function (e) { e.stopPropagation(); removeUser(t); });
      host.appendChild(del);
    }
    return host;
  }

  function mkBtn(text, fn, cls) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    if (cls) b.className = cls;
    b.addEventListener('click', fn);
    return b;
  }

  function note(text) {
    var d = document.createElement('div');
    d.className = 'tpl-note';
    d.innerHTML = text;
    return d;
  }

  function grid(list, removable, cls) {
    var g = document.createElement('div');
    g.className = 'tpl-grid' + (cls ? ' ' + cls : '');
    list.forEach(function (t) { g.appendChild(item(t, removable)); });
    return g;
  }

  function sec(text) {
    var h = document.createElement('div');
    h.className = 'tpl-sec';
    h.textContent = text;
    return h;
  }

  /* 命名走面板内输入框（内置浏览器不支持 window.prompt()）；录入行只剩「新建保存」，
     更新已改为点击即覆盖，不再借道改名。 */
  var naming = false, draftName = '', savingComponent = false, componentSnapshot = null;

  function countKind(kind) {
    return userTpls.filter(function (t) { return t.kind === kind; }).length;
  }

  function recOf(id) {
    for (var i = 0; i < userTpls.length; i++) if (userTpls[i].id === id) return userTpls[i];
    return null;
  }

  /* 这一批元素共同的模板印记：没有一个就返回 null，混了两个模板也返回 null
     （混在一起的内容已经不属于任何一份模板，不该覆盖谁）。 */
  function tplIdOf(els) {
    var id = null;
    for (var i = 0; i < els.length; i++) {
      var t = els[i].tpl;
      if (!t) continue;
      if (id === null) id = t;
      else if (id !== t) return null;
    }
    return id;
  }

  /* 「更新」的判据只看元素身上那枚印记，与选没选中无关（入口常驻，见 panels.js）。
     两条独立的识别，各自只认自己那一档：
       · 组件 = 这条记录在画布上的印记元素**全在选中里**（半组选中不算，否则更新会把没选到
         的那半从模板里抹掉）；选中里其余的无印记散件算「往组件新加的东西」，一起写回（r147）；
       · 整版 = 画布上带印记的元素里占多数的那条 page 记录。
     整版按「多数」而不是「唯一」认：往一张套来的整版上再插组件，画布就混了两种印记，
     而整版始终是这张画布的主体，不该因为多了几个外来元素就丢掉更新入口。
     判据全从元素身上现读，撤销掉套用、新建项目、换存档都会让它自己消失。 */
  function compRecOfSel() {
    var sel = PS.selected();
    if (!sel.length) return null;
    var id = tplIdOf(sel);
    /* 选中里一个印记都没有 = 刚点工具栏插了新元素、选中态从组件上滑走了（r147 修的正是这个）。
       画布上只有唯一一条组件印记时，那条组件就是用户手上正在编辑的东西，入口不该掉。 */
    if (!id) return sel.every(function (e) { return !e.tpl && !e.g; }) ? soleCompOnCanvas() : null;
    var rec = recOf(id);
    if (!rec || rec.kind !== 'component') return null;
    var inSel = {};
    sel.forEach(function (e) { inSel[e.id] = true; });
    return stampedOf(id).every(function (e) { return inSel[e.id]; }) ? rec : null;
  }

  /* 画布上带着这条印记的元素 = 该组件此刻的内容，写回就按这个集合算 */
  function stampedOf(id) {
    return PS.state.elements.filter(function (e) { return e.tpl === id; });
  }

  /* 画布上的印记全属于同一条**组件**记录才算「唯一」：混进第二种印记、或那条是整版，都不认——
     否则会把跟它无关的散件写进某一条模板。 */
  function soleCompOnCanvas() {
    var id = null;
    for (var i = 0; i < PS.state.elements.length; i++) {
      var t = PS.state.elements[i].tpl;
      if (!t) continue;
      if (id !== null && id !== t) return null;
      id = t;
    }
    var rec = recOf(id);
    return rec && rec.kind === 'component' ? rec : null;
  }

  /* 写回组件的元素 = 印记元素 ∪ 一起选中的无印记元素（新增那几件） */
  function compMembers(rec, sel) {
    var out = stampedOf(rec.id), seen = {};
    out.forEach(function (e) { seen[e.id] = true; });
    (sel || []).forEach(function (e) {
      if (e.tpl || seen[e.id]) return;
      seen[e.id] = true; out.push(e);
    });
    return out;
  }

  function pageRecOfCanvas() {
    var count = {}, best = null, n = 0;
    PS.state.elements.forEach(function (e) {
      if (!e.tpl) return;
      count[e.tpl] = (count[e.tpl] || 0) + 1;
      if (count[e.tpl] > n) { n = count[e.tpl]; best = e.tpl; }
    });
    var rec = recOf(best);
    return rec && rec.kind === 'page' ? rec : null;
  }

  /* 「模板」分区这一帧该挂哪一档（panels.js 只挂一块，避免两个录入行抢焦点）：
     认到组件走组件，否则走整版；空画布也留整版那行——它是 #insp-body 的首屏内容
     （冒烟 BOOT_READY 就数这个），点空画布保存自有「画布是空的」提示。 */
  function sectionKind() {
    if (naming) return savingComponent ? 'component' : 'page';
    if (compRecOfSel()) return 'component';
    if (!pageRecOfCanvas() && PS.selIds.length && PS.selGroupInfo().whole) return 'component';
    return 'page';
  }

  function cancelNaming() {
    naming = false;
    savingComponent = false;
    componentSnapshot = null;
    renderList();
    syncInspector();
  }

  /* 录入行住在右侧属性面板的「模板」分区，naming 状态一变就得重刷它 */
  function syncInspector() { if (PS.bus) PS.bus.emit('inspector-refresh'); }

  function startSavePage() {
    if (!PS.state.elements.length) { hint('画布是空的，先做点内容再存模板'); return; }
    if (busyEditing()) return;
    savingComponent = false;
    componentSnapshot = null;
    naming = true;
    draftName = '我的整版 ' + (countKind('page') + 1);
    syncInspector();
  }

  function startSaveComponent(els) {
    els = els || PS.selected();
    if (!els.length) { hint('请先选中要存为组件的元素'); return; }
    var gi = PS.selGroupInfo();
    if (!gi.whole) { hint('请先编组再保存为组件模板'); return; }
    if (busyEditing()) return;
    savingComponent = true;
    componentSnapshot = JSON.parse(JSON.stringify(els));
    naming = true;
    draftName = '我的组件 ' + (countKind('component') + 1);
    syncInspector();
  }

  /* 更新 = 点击即原地覆盖同一条记录，保留原名，不再过录入行（用户定的口径）。
     整版取当前画布全量；组件取「印记元素 ∪ 一起选中的新增散件」，并把新加那几件就地接住编辑态
     （打印记、并进那一组、连选中一起扩成整组件）——不接住的话它下次一被单独选中就又落到
     印记集合外面，再点一次更新会把刚加的东西从模板里抹回去。 */
  function directUpdate(rec) {
    if (busyEditing()) return;
    if (rec.kind !== 'component') { updateRec(rec, PS.state.elements); return; }
    var members = compMembers(rec, PS.selected());
    var gid = null;
    members.forEach(function (e) { if (e.tpl === rec.id && e.g && !gid) gid = e.g; });
    var joined = 0;
    members.forEach(function (e) {
      if (e.tpl === rec.id) return;
      e.tpl = rec.id;
      if (gid) e.g = gid;
      PS.view.updateEl(e.id);
      joined++;
    });
    /* 接住编辑态这一下改的是画布，所以进撤销栈；模板内容本身仍不进（见 §5 那条） */
    if (joined) PS.history.commit();
    PS.setSelection(members.map(function (e) { return e.id; }));
    updateRec(rec, members);
  }

  function saveCurrent() {
    var name = draftName.trim().slice(0, 24) || '未命名模板';
    var isComp = savingComponent;
    var rec = {
      id: 'u' + Date.now().toString(36),
      name: name,
      kind: isComp ? 'component' : 'page',
      elements: PS.refsOf(JSON.parse(JSON.stringify(isComp ? componentSnapshot : PS.state.elements)))
    };
    if (!isComp) {
      rec.canvas = {
        width: PS.state.canvas.width, height: PS.state.canvas.height,
        background: PS.state.canvas.background
      };
    } else {
      var bb = bbox(rec.elements);
      rec.elements.forEach(function (e) { e.x -= bb.x; e.y -= bb.y; });
    }
    userTpls.push(wrapUser(rec));
    cancelNaming();
    if (!persistUser()) userTpls.pop();
    else hint('已存进「我的' + (isComp ? '组件' : '整版') + '」：' + name);
    renderList();
  }

  /* 覆盖同一条记录（id 不变，所以缩略图缓存、图片池引用都还认得它），名字保持原样。
     模板不进撤销栈，写盘失败就是真丢了旧版，所以旧内容先留在 bak 里等 persist 的返回值。 */
  function updateRec(rec, liveEls) {
    var isComp = rec.kind === 'component';
    var src = PS.refsOf(JSON.parse(JSON.stringify(liveEls)));
    if (isComp && !src.length) { hint('选中的元素没了，模板未改动'); return; }
    if (isComp) {
      var bb = bbox(src);
      src.forEach(function (e) { e.x -= bb.x; e.y -= bb.y; });
    }
    var bak = { elements: rec.elements, canvas: rec.canvas };
    rec.elements = src;
    if (!isComp) {
      rec.canvas = {
        width: PS.state.canvas.width, height: PS.state.canvas.height,
        background: PS.state.canvas.background
      };
    }
    delete thumbCache[rec.id];      /* 不清就还画着旧版：缩略图是真节点，不会自己失效 */
    if (!persistUser()) {
      rec.elements = bak.elements;
      rec.canvas = bak.canvas;
      delete thumbCache[rec.id];
      renderList();
      return;
    }
    renderList();                   /* 常驻按钮点完不经历录入行收场，卡片状态得自己跟上 */
    hint('已更新模板「' + rec.name + '」');
  }

  /* 补回内置：把种子里「名字还没被占用」的模板加进我的模板。
     只补不改——用户改过的内置模板按他的为准，删掉的才会回来。
     seedUser 用完会把 1.9 MB 的数组置 null 省内存，这里 ensureSeed 会按需再注入一次。 */
  function restoreBuiltIn(isComp) {
    ensureSeed(function (ok) {
      var seed = window.PS_TEMPLATE_SEED;
      if (!ok || !Array.isArray(seed)) {
        hint('内置模板种子没加载成功，刷新页面再试');
        return;
      }
      var taken = {};
      userTpls.forEach(function (t) { taken[t.name] = 1; });
      var add = wrapAll(JSON.parse(JSON.stringify(seed))).filter(function (t) {
        return (t.kind === 'component') === isComp && !taken[t.name];
      });
      if (PS.blobs.durable()) window.PS_TEMPLATE_SEED = null;   /* 用完就还掉，同 seedUser */
      if (!add.length) {
        hint(isComp ? '内置组件模板都在了' : '内置整版模板都在了');
        return;
      }
      var from = userTpls.length;
      add.forEach(function (t) { toRefFormIfDurable([t]); userTpls.push(t); });
      /* persistUser 自己会提示容量不足；这里整批撤回，不留下指向空图的引用 */
      if (!persistUser()) { userTpls.length = from; return; }
      renderList();
      hint('已补回 ' + add.length + ' 个内置' + (isComp ? '组件' : '整版') + '模板，可继续编辑或删除');
    });
  }

  /* 保存入口在右侧属性面板的「模板」分区（js/panels.js 调 saveSection）。
     点保存按钮 → naming 置真 → 同一个位置原地变成输入行（仅新建走这条路，更新是点击即覆盖）。 */
  function saveSection(host, isComp) {
    if (naming && savingComponent === isComp) {
      var wrap = document.createElement('div');
      wrap.className = 'tpl-savebar';
      var inp = document.createElement('input');
      inp.className = 'tpl-input';
      inp.placeholder = isComp ? '组件名称' : '整版名称';
      inp.value = draftName;
      inp.addEventListener('input', function () { draftName = inp.value; });
      inp.addEventListener('keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Enter') saveCurrent();
        else if (e.key === 'Escape') cancelNaming();
      });
      wrap.appendChild(inp);
      wrap.appendChild(mkBtn('确定', saveCurrent, 'tpl-mini is-on'));
      wrap.appendChild(mkBtn('取消', cancelNaming, 'tpl-mini'));
      host.appendChild(wrap);
      inp.focus();
      inp.select();
      return;
    }
    /* 文案只写「更新模板」四个字，不带模板名：.tpl-action 是 height:28px 的整行按钮，
       名字允许到 24 字，拼进去必然折行溢出。是哪个模板由卡片描蓝和 HUD 回执说。 */
    var rec = isComp ? compRecOfSel() : pageRecOfCanvas();
    var b = rec
      ? mkBtn('更新模板', function () { directUpdate(rec); }, 'tpl-action')
      : mkBtn(isComp ? '保存为组件模板' : '保存为整版模板',
          isComp ? function () { startSaveComponent(); } : startSavePage, 'tpl-action');
    host.appendChild(b);
  }

  /* 左侧面板只剩「补回内置」：往列表里塞东西的动作，跟「存」不是一个方向 */
  function saveBar(host, isComp) {
    var bar = document.createElement('div');
    bar.className = 'tpl-savebar';
    bar.appendChild(mkBtn('补回内置模板', function () { restoreBuiltIn(isComp); }, 'tpl-action'));
    host.appendChild(bar);
  }

  var curTab = 'page';

  function renderList() {
    var host = document.getElementById('tpl-list');
    if (!host) return;
    host.innerHTML = '';
    [].slice.call(document.querySelectorAll('.tpl-tab')).forEach(function (b) {
      b.classList.toggle('is-on', b.dataset.tab === curTab);
    });
    var isComp = curTab === 'component';
    saveBar(host, isComp);
    var list = userTpls.filter(function (t) { return (t.kind === 'component') === isComp; });
    if (!list.length) {
      host.appendChild(note(isComp
        ? '还没有组件。选中并编组一组元素后，点上面的按钮保存。'
        : '还没有整版模板。做好一版后，点上面的按钮保存。'));
      return;
    }
    if (!isComp) { host.appendChild(grid(list, true)); return; }
    /* 组件分头图/容器/标题三档，每档一小节、卡片两列；名字不在表里的落进「其他」 */
    var rest = list.slice();
    COMP_CATS.forEach(function (cat) {
      var inCat = rest.filter(function (t) { return catOf(t) === cat; });
      if (!inCat.length) return;
      inCat.forEach(function (t) { rest.splice(rest.indexOf(t), 1); });
      host.appendChild(sec(cat));
      host.appendChild(grid(inCat, true, 'tpl-cols'));
    });
  }

  function syncEntryClass() {
    document.getElementById('btn-tpl-open')
      .classList.toggle('is-open', !document.getElementById('tpl-panel').hidden);
  }

  function setOpen(on, tab) {
    var p = document.getElementById('tpl-panel');
    if (!p) return;
    if (tab) { curTab = tab; naming = false; }
    p.hidden = !on;
    syncEntryClass();
    if (on) renderList();
  }

  document.addEventListener('DOMContentLoaded', function () {
    PS.blobsOpen(function () {
      loadUser(function () {
        /* 面板可能在图片本体到位前就被打开了，这里补一次渲染 */
        var p = document.getElementById('tpl-panel');
        if (p && !p.hidden) renderList();
      });
    });
    /* 侧栏「模板」：开合自己这一路，开时收起形状面板（两路互斥） */
    document.getElementById('btn-tpl-open').addEventListener('click', function () {
      if (!document.getElementById('tpl-panel').hidden) { setOpen(false); return; }
      if (PS.shapePanel) PS.shapePanel.close();
      if (PS.materialPanel) PS.materialPanel.close();
      setOpen(true, 'page');
    });

    /* × 关闭；点画布不再收起面板 */
    PS.ui.panelClose(document.querySelector('#tpl-panel .tpl-tabs'), function () { setOpen(false); });
    [].slice.call(document.querySelectorAll('.tpl-tab')).forEach(function (b) {
      b.addEventListener('click', function () {
        curTab = b.dataset.tab;
        renderList();
      });
    });
  });

  PS.tpl = {
    open: function (tab) { if (PS.shapePanel) PS.shapePanel.close(); if (PS.materialPanel) PS.materialPanel.close(); setOpen(true, tab || undefined); },
    close: function () { setOpen(false); },
    render: renderList,
    /* 图片池回收用：内存里的模板引用也要算存活集，
       localStorage 写失败（容量不足）时它们是唯一的副本 */
    liveIds: function () { return refIds(userTpls); },
    reload: function () { loadUser(renderList); renderList(); },
    /* 保存入口在右侧属性面板：分区容器交给它，按钮 / 录入行由这里渲染 */
    saveSection: saveSection,
    /* 「模板」分区只挂一块，挂哪一档问这里（panels.js 用） */
    sectionKind: sectionKind
  };
})(window.PS = window.PS || {});
