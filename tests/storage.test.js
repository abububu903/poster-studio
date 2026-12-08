/* 序列化 / 图片池引用往返。这一层出错的表现是「重开页面图没了」，
   属于最难查、代价最大的一类，所以把「谁被改写、谁没被改写」钉死。 */
const test = require('node:test');
const assert = require('node:assert');
const { loadPS, fakeBlobs, refIds } = require('./load-ps');

const BIG = 'data:image/png;base64,' + new Array(4096).join('A');   /* 超过 refable 门槛 */
const SMALL = 'data:image/png;base64,AAA';

function setup(opts) {
  const h = loadPS(['model.js']);
  h.PS.blobs = fakeBlobs(opts && opts.blobs);
  return h;
}
const quiet = (fn) => {
  const warn = console.warn; console.warn = () => {};
  try { return fn(); } finally { console.warn = warn; }
};

test('PS.refsOf 只把够大的图片换成引用，且不改原对象', () => {
  const { PS } = setup();
  PS.newState();
  const img = PS.makeImage({ src: BIG });
  const tiny = PS.makeImage({ src: SMALL });
  const rect = PS.makeRect({ fill: BIG });
  const refs = PS.refsOf([img, tiny, rect]);

  assert.deepStrictEqual(refs[0].src, { $b: img.srcId });
  assert.strictEqual(img.src, BIG, '内存里那份必须还是内联的，否则画布直接空');
  assert.notStrictEqual(refs[0], img, '返回的应是副本');
  assert.strictEqual(refs[1], tiny, '不可入池的元素原样返回（同一个引用）');
  assert.strictEqual(refs[2], rect, '非图片元素不参与引用化');
  assert.strictEqual(PS.blobs.store.get(img.srcId), BIG);
  assert.strictEqual(PS.blobs.store.has(tiny.srcId), false);
});

test('PS.refsOf 缺 srcId 时补一个，并且这个补法是写回原元素的', () => {
  const { PS } = setup();
  const el = { id: 'x', type: 'image', src: BIG };
  const out = PS.refsOf([el])[0];
  assert.ok(el.srcId, '没有 key 就现场生成');
  assert.strictEqual(out.src.$b, el.srcId);
});

test('PS.fillRefs 命中就内联、缺失就置空并报告', () => {
  const { PS } = setup();
  const hit = { id: 'a', type: 'image', src: { $b: 'b_keep' }, srcId: 'stale' };
  const miss = { id: 'b', type: 'image', src: { $b: 'b_gone' } };
  const inline = { id: 'c', type: 'image', src: BIG };
  PS.blobs.put('b_keep', BIG);

  const missing = PS.fillRefs([hit, miss, inline]);
  assert.strictEqual(hit.src, BIG);
  assert.strictEqual(hit.srcId, 'b_keep', 'srcId 要跟着引用走，不能留旧值');
  assert.strictEqual(miss.src, '');
  assert.deepStrictEqual(missing, ['b_gone']);
  assert.strictEqual(inline.src, BIG, '内联式不该被动到');
});

test('PS.serializeCompact 图片池不可用时退回全内联', () => {
  const { PS } = setup({ blobs: { durable: false } });
  PS.newState();
  PS.add(PS.makeImage({ src: BIG }));
  const text = PS.serializeCompact();
  assert.ok(text.indexOf('"$b"') < 0, '没落盘就不能写引用');
  assert.ok(text.indexOf(BIG.slice(0, 40)) >= 0, '应带完整图片本体');
  assert.strictEqual(JSON.parse(text).elements[0].src, BIG);
});

test('PS.serializeCompact 写引用，且不改内存里的画布', () => {
  const { PS } = setup();
  PS.newState();
  const el = PS.makeImage({ src: BIG });
  PS.add(el);
  const text = PS.serializeCompact();
  assert.ok(text.indexOf('"$b":"' + el.srcId + '"') >= 0);
  assert.ok(text.indexOf(BIG) < 0, '引用式里不该出现图片本体');
  assert.strictEqual(PS.state.elements[0].src, BIG);
  /* 存档本身要能被 load 读回 */
  const ok = quiet(() => PS.load(text));
  assert.strictEqual(ok, true);
  assert.strictEqual(PS.state.elements[0].src, BIG, '引用要能从池子里解析回来');
});

test('PS.load 拒绝坏数据，不覆盖当前画布', () => {
  const { PS } = setup();
  PS.newState();
  PS.add(PS.makeRect());
  const snapshot = PS.serialize();

  assert.strictEqual(quiet(() => PS.load('{ 坏 json')), false);
  assert.strictEqual(quiet(() => PS.load('{"canvas":{}}')), false, '缺 elements');
  assert.strictEqual(quiet(() => PS.load('{"elements":[]}')), false, '缺 canvas');
  let cbArg = 'not-called';
  quiet(() => PS.load('nope', (v) => { cbArg = v; }));
  assert.strictEqual(cbArg, false, '回调要拿到失败');

  assert.strictEqual(PS.serialize(), snapshot, '失败后状态必须原样');
});

test('PS.load 能读内联式与引用式两种存档', () => {
  const { PS } = setup();
  PS.newState();
  PS.add(PS.makeImage({ src: BIG, imgW: 20, imgH: 10 }));
  PS.state.canvas.width = 700;
  const inlined = PS.serialize();
  const compact = PS.serializeCompact();

  assert.strictEqual(quiet(() => PS.load(inlined)), true);
  assert.strictEqual(PS.state.elements[0].src, BIG);
  assert.strictEqual(PS.state.canvas.width, 700);

  PS.newState();
  assert.strictEqual(quiet(() => PS.load(compact)), true);
  assert.strictEqual(PS.state.elements[0].src, BIG);
  assert.ok(PS.state.elements[0].srcId, 'srcId 要留在元素上');
});

test('PS.load 引用缺失时先置空、prefetch 后补回', () => {
  const { PS } = setup();
  PS.newState();
  const el = PS.makeImage({ src: BIG });
  PS.add(el);
  const compact = JSON.parse(PS.serializeCompact());
  /* 换一个空池子，模拟重开页面后 IndexedDB 还没读出来 */
  const store = new Map();
  PS.blobs = fakeBlobs({ store });
  PS.blobs.prefetch = function (ids, cb) {
    assert.deepStrictEqual(ids, [el.srcId]);
    store.set(el.srcId, BIG);          /* 异步补到 */
    cb();
  };
  let done = false;
  const ok = quiet(() => PS.load(JSON.stringify(compact), () => { done = true; }));
  assert.strictEqual(ok, true);
  assert.strictEqual(done, true, '回调要在图片补齐后触发');
  assert.strictEqual(PS.state.elements[0].src, BIG);
});

test('PS.fillRefs 靠 srcId 救回「src 已被置空」写进存档的老数据', () => {
  const { PS } = setup();
  PS.blobs.put('b_old', BIG);
  const el = { id: 'a', type: 'image', src: '', srcId: 'b_old' };
  const missing = PS.fillRefs([el]);
  assert.strictEqual(el.src, BIG, '引用丢了但 srcId 还在，就该补回来');
  assert.deepStrictEqual(missing, []);
});

test('PS.resolveRefs 池子真没有图时报告缺图数，不假装成功', () => {  const { PS } = setup();
  const gone = { id: 'a', type: 'image', src: { $b: 'b_gone' }, srcId: 'b_gone' };
  const ok = { id: 'b', type: 'image', src: { $b: 'b_here' }, srcId: 'x' };
  PS.blobs.put('b_here', BIG);
  const missing = PS.fillRefs([gone, ok]);
  assert.deepStrictEqual(missing, ['b_gone']);
  assert.strictEqual(PS.resolveRefs(), 1);
  assert.strictEqual(gone.src, '');
  assert.strictEqual(ok.src, BIG, '同一次加载里能取到的要先取到');
  assert.strictEqual(ok.srcId, 'b_here');
  /* 补过一次就不能再补第二次，避免把已解析的元素又拖回等待队列 */
  assert.strictEqual(PS.resolveRefs(), 0);
});

test('PS.liveBlobIds 把每个可能复活引用的地方都算进存活集', () => {
  const { PS } = setup();
  PS.newState();
  PS.TPL_STORAGE_KEY = 'poster-studio.templates';

  const onCanvas = PS.makeImage({ src: BIG });      /* 画布元素 srcId */
  PS.add(onCanvas);
  const byRef = { id: 'r', type: 'image', src: { $b: 'b_by_ref' } };
  PS.state.elements.push(byRef);
  PS.history.snapshotText = () => '{"src":{"$b":"b_in_history"}}';
  localStorage.setItem(PS.STORAGE_KEY, '{"src":{"$b":"b_in_autosave"}}');
  localStorage.setItem(PS.TPL_STORAGE_KEY, '{"src":{"$b":"b_in_tpl_ls"}}');
  PS.tpl = { liveIds: () => ['b_in_tpl_mem'] };

  const live = PS.liveBlobIds();
  ['b_by_ref', 'b_in_history', 'b_in_autosave', 'b_in_tpl_ls', 'b_in_tpl_mem', onCanvas.srcId]
    .forEach((id) => assert.strictEqual(live[id], 1, id + ' 应算存活'));
  assert.strictEqual(live.b_ghost, undefined);
});

test('PS.serialize 的存档能被 JSON 解析且带版本号', () => {
  const { PS } = setup();
  PS.newState();
  PS.add(PS.makeRect());
  PS.add(PS.makeText());
  const s = JSON.parse(PS.serialize());
  assert.strictEqual(s.version, 1);
  assert.deepStrictEqual(s.canvas, { width: 1000, height: 1500, background: '#FFFFFF' });
  assert.strictEqual(s.elements.length, 2);
  /* 视图态不能混进存档 */
  assert.strictEqual('sel' in s, false);
  assert.strictEqual('selIds' in s, false);
});

/* 图片池（IndexedDB）这一次没打开的场景：无痕模式、Safari 拦本地存储都会走到这里 */
test('图片池没打开时，没解析出的引用保持引用，不降级成空串', () => {
  const { PS } = setup({ blobs: { durable: false } });
  PS.newState();
  const el = PS.makeImage({ src: '', srcId: 'b_kept' });
  PS.add(el);
  const text = PS.serializeCompact();
  assert.ok(refIds(text).b_kept, 'srcId 还在就该写 {"$b":...}，写空串等于亲手把图判死');
  const back = JSON.parse(text).elements[0];
  assert.strictEqual(typeof back.src, 'object');
  assert.strictEqual(back.src.$b, 'b_kept');
});

test('图片池没打开时读引用式存档：不静默，且引用的身份还在', () => {
  const { PS } = setup({ blobs: { durable: false } });
  PS.newState();
  const el = PS.makeImage({ src: BIG });
  el.srcId = 'b_gone';
  const archive = JSON.stringify({ version: 1, canvas: PS.state.canvas,
    elements: [Object.assign({}, el, { src: { $b: 'b_gone' } })] });

  const warns = [];
  const real = console.warn; console.warn = (...a) => warns.push(a.join(' '));
  let called = false;
  try {
    const ok = PS.load(archive, () => { called = true; });
    assert.strictEqual(ok, true, '结构读得动就不算失败');
  } finally { console.warn = real; }
  assert.strictEqual(called, true, '解析不出来也要回调，否则启动卡在 load 里');
  assert.strictEqual(PS.state.elements[0].src, '');
  assert.strictEqual(PS.state.elements[0].srcId, 'b_gone', 'srcId 在，下次池子开了还能自愈');
  assert.ok(warns.some((w) => w.indexOf('图片池') >= 0),
    '要有声音：静默的空图会被用户当成自己把图弄丢了');
});

/* ===== 多标签页写入指纹：PS.decideWrite / PS.tabId / 副本的 GC 扫描 =====
   这一层的出错表现是「另一个标签页的编辑被静默覆盖」或「自己的改动写进了没人读的副本」，
   两边都不弹错，只有重开页面才发现内容少了。 */
test('磁盘没指纹（老存档、或指纹 key 被清）：算本页首次写，正常写', () => {
  const { PS } = setup();
  assert.strictEqual(PS.decideWrite(null, null, null), 'write');
  assert.strictEqual(PS.decideWrite('', 'x:1', 'y:2'), 'write');
});

test('指纹就是本页上次那枚：接着写', () => {
  const { PS } = setup();
  assert.strictEqual(PS.decideWrite('t1:7', 't1:7', 't0:3'), 'write');
});

test('指纹是别人的、而且磁盘在本页开机后动过：判冲突，别覆盖', () => {
  const { PS } = setup();
  assert.strictEqual(PS.decideWrite('t2:1', 't1:9', 't1:5'), 'conflict');
  /* 本页从没写过（mine 为空）也一样算冲突——这正是「切走时空手覆盖」那条路径 */
  assert.strictEqual(PS.decideWrite('t2:1', null, null), 'conflict');
});

test('本页开机后磁盘没动过：那是上个已经关掉的标签页留的指纹，接管它', () => {
  const { PS } = setup();
  /* 少了这一条，「关掉页面隔一天再打开」这种最常见的路径会被判成冲突，
     之后所有自动保存都写进没人读的副本 —— 等于把主存档写停了 */
  assert.strictEqual(PS.decideWrite('t0:4', null, 't0:4'), 'write');
});

test('指纹是坏数据（非字符串）：照常写，别把未知当成别人的改动', () => {
  const { PS } = setup();
  assert.strictEqual(PS.decideWrite(undefined, null, null), 'write');
  assert.strictEqual(PS.decideWrite(123, null, null), 'write');
  assert.strictEqual(PS.decideWrite({}, null, null), 'write');
});

test('sessionStorage 不可用：tabId 仍然稳定，且不会凭空造出冲突', () => {
  const { PS } = setup();
  assert.strictEqual(typeof globalThis.sessionStorage, 'undefined', 'Node 里本来就没有 sessionStorage');
  const id = PS.tabId();
  assert.strictEqual(PS.tabId(), id, '拿不到 sessionStorage 也要给本页一枚稳定身份');
  assert.strictEqual(PS.readWriteMark(), null, '没有指纹 key 时读到 null，而不是抛错');
  assert.strictEqual(PS.decideWrite(PS.readWriteMark(), null, null), 'write');
  assert.strictEqual(PS.nextMark().indexOf(id + ':'), 0, '指纹前缀是本页身份');
});

test('冲突副本里的图片引用要算进活着的 id，否则 7 天后被孤儿回收', () => {
  const { PS } = setup();
  PS.newState();
  const el = PS.makeImage({ src: BIG });
  el.srcId = 'b_copy';
  localStorage.setItem(PS.CONFLICT_PREFIX + PS.tabId(),
    JSON.stringify({ elements: [Object.assign({}, el, { src: { $b: 'b_copy' } })] }));
  /* 副本是另一个标签页留下的，本页画布上根本没有这个元素 */
  assert.strictEqual(PS.liveBlobIds().b_copy, 1, '不扫副本 key 等于把救回来的图再丢一次');
  assert.ok(!PS.liveBlobIds().b_unrelated);
});
