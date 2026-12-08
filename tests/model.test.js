/* 模型层单测：层级顺序与编组关系。这两处是「数组序=自下而上」的隐式约定，
   顺序写反不会报错，只会置顶变成置底、副本互相连着选。 */
const test = require('node:test');
const assert = require('node:assert');
const { loadPS } = require('./load-ps');

const { PS } = loadPS(['model.js']);

/* 每个用例前把状态清空，元素用 a/b/c/d 命名，断言只看 id 顺序 */
function setup(ids) {
  PS.newState();
  PS.selIds = [];
  PS.sel = null;
  ids.forEach((id) => PS.state.elements.push({ id: id, type: 'rect', x: 0, y: 0, w: 10, h: 10 }));
  return PS.state.elements;
}
const order = () => PS.state.elements.map((e) => e.id).join('');
const pick = (...ids) => { PS.selIds = ids.slice(); PS.sel = ids.length === 1 ? ids[0] : null; };

test('PS.makeRect / makeText 落在画布中心，压住已有元素时朝右下让开', () => {
  PS.newState();
  const r = PS.makeRect();
  assert.deepStrictEqual([r.x, r.y], [340, 650]);
  assert.strictEqual(r.w, 320);
  assert.strictEqual(r.type, 'rect');
  const t = PS.makeText({ html: 'hi' });
  assert.deepStrictEqual([t.x, t.y], [300, 725]);
  assert.strictEqual(t.html, 'hi');
  assert.strictEqual(t.style.size, 36);

  /* 落点全压在正中心的话，连插两个叠成一坨，用户看不出第二下到底生效没有 */
  PS.add(r);
  const r2 = PS.makeRect();
  assert.ok(r2.x > r.x && r2.y > r.y, '该朝右下让开：' + r2.x + ',' + r2.y);
  assert.ok(r2.x >= r.x + r.w || r2.y >= r.y + r.h || r2.x + r2.w <= r.x || r2.y + r2.h <= r.y,
    '让开之后不该还压着：' + JSON.stringify([r, r2].map((e) => [e.x, e.y, e.w, e.h])));
  /* 调用方自己给了落点就不抢：拖拽落点、粘贴副本、模板套用都走这条 */
  assert.deepStrictEqual([PS.makeRect({ x: 10, y: 20 }).x, PS.makeRect({ x: 10, y: 20 }).y], [10, 20]);
  const dropped = PS.makeImage({ imgW: 80, imgH: 60, w: 80, h: 60, x: 900, y: 1200 });
  assert.deepStrictEqual([dropped.x, dropped.y], [900, 1200]);
});

test('PS.insertSpot 给了 at 就落在那一点，压住了照样让开', () => {
  PS.newState();
  /* at 是拖放松手那一点，元素中心对准它，不是左上角 */
  assert.deepStrictEqual(PS.insertSpot(120, 80, { x: 250, y: 375 }), { x: 190, y: 335 });
  PS.state.elements.push({ id: 'a', type: 'rect', x: 190, y: 335, w: 120, h: 80 });
  const b = PS.insertSpot(120, 80, { x: 250, y: 375 });
  assert.ok(b.x > 190 && b.y > 335, '该朝右下让开：' + b.x + ',' + b.y);
});

test('PS.makeImage 未给裁剪窗时初始化为整图，给了就照收', () => {
  PS.newState();
  const a = PS.makeImage({ imgW: 800, imgH: 600 });
  assert.deepStrictEqual(a.crop, { x: 0, y: 0, w: 800, h: 600 });
  const b = PS.makeImage({ imgW: 800, imgH: 600, crop: { x: 1, y: 2, w: 3, h: 4 } });
  assert.deepStrictEqual(b.crop, { x: 1, y: 2, w: 3, h: 4 });
});

test('PS.setSrc 换图必须换新 key，旧快照继续指向旧图', () => {
  PS.newState();
  const el = PS.makeImage({ src: 'data:old' });
  const before = el.srcId;
  PS.setSrc(el, 'data:new');
  assert.notStrictEqual(el.srcId, before);
  assert.strictEqual(el.src, 'data:new');
  /* 同一毫秒连续换图也不能撞 key */
  const ids = {};
  for (let i = 0; i < 50; i++) {
    PS.setSrc(el, 'data:x' + i);
    assert.ok(!ids[el.srcId], 'srcId 重复了: ' + el.srcId);
    ids[el.srcId] = 1;
  }
});

test('PS.reorder 四个方向', () => {
  setup(['a', 'b', 'c', 'd']);
  PS.reorder('a', 'front');
  assert.strictEqual(order(), 'bcda');
  PS.reorder('a', 'back');
  assert.strictEqual(order(), 'abcd');
  PS.reorder('c', 'up');
  assert.strictEqual(order(), 'abdc');
  PS.reorder('c', 'down');
  assert.strictEqual(order(), 'abcd');
});

test('PS.reorder 到边界不动，未知 id 不报错', () => {
  setup(['a', 'b']);
  PS.reorder('b', 'front');
  assert.strictEqual(order(), 'ab');
  PS.reorder('a', 'back');
  assert.strictEqual(order(), 'ab');
  PS.reorder('nope', 'up');
  assert.strictEqual(order(), 'ab');
});

test('PS.moveLayer = 改顺序 + 重绘 + 记历史，三件事缺一不可', () => {
  setup(['a', 'b', 'c']);
  let repainted = 0, committed = 0;
  PS.view.renderAll = () => { repainted++; };
  PS.history.commit = () => { committed++; };
  PS.moveLayer('a', 'front');
  assert.strictEqual(order(), 'bca');
  assert.strictEqual(repainted, 1);
  assert.strictEqual(committed, 1);
});

test('PS.reorderMany 置顶/置底保持选中元素之间的相对顺序', () => {
  setup(['a', 'b', 'c', 'd', 'e']);
  PS.reorderMany(['c', 'a'], 'front');
  assert.strictEqual(order(), 'bdeac', 'a 在 c 下面，置顶后仍应在 c 下面');
  setup(['a', 'b', 'c', 'd', 'e']);
  PS.reorderMany(['d', 'b'], 'back');
  assert.strictEqual(order(), 'bdace');
});

test('PS.reorderMany 上移/下移整组只挪一格，不穿过彼此', () => {
  setup(['a', 'b', 'c', 'd']);
  PS.reorderMany(['b', 'c'], 'up');
  assert.strictEqual(order(), 'adbc');
  setup(['a', 'b', 'c', 'd']);
  PS.reorderMany(['b', 'c'], 'down');
  assert.strictEqual(order(), 'bcad');
  /* 已经贴顶的选中集再上移应原地不动 */
  setup(['a', 'b', 'c']);
  PS.reorderMany(['b', 'c'], 'up');
  assert.strictEqual(order(), 'abc');
  PS.reorderMany(['a', 'b'], 'down');
  assert.strictEqual(order(), 'abc');
  PS.reorderMany([], 'up');
  assert.strictEqual(order(), 'abc');
});

test('PS.dup 副本换新 id、脱离原组、偏移 20', () => {
  setup(['a', 'b']);
  PS.state.elements[0].g = 'g1';
  const copy = PS.dup('a');
  assert.strictEqual(PS.state.elements.length, 3);
  assert.notStrictEqual(copy.id, 'a');
  assert.strictEqual(copy.x, 20);
  assert.strictEqual(copy.g, undefined);
  assert.strictEqual(PS.idsOfGroup('g1').join(), 'a');
});

test('PS.expandGroups 点一个成员等于点整组，返回按层级序', () => {
  setup(['a', 'b', 'c', 'd']);
  const els = PS.state.elements;
  els[3].g = 'g1'; els[1].g = 'g1'; els[2].g = 'g2';
  assert.strictEqual(PS.expandGroups(['d']).join(''), 'bd');
  assert.strictEqual(PS.expandGroups(['d', 'c', 'a']).join(''), 'abcd');
  assert.strictEqual(PS.expandGroups(['a']).join(''), 'a');
  assert.strictEqual(PS.expandGroups(['ghost']).join(''), '');
});

test('PS.regroupCopies 同组副本换成同一个新组，不同组不合并', () => {
  const copies = [
    { id: '1', g: 'gA' }, { id: '2', g: 'gA' },
    { id: '3', g: 'gB' }, { id: '4' }
  ];
  PS.regroupCopies(copies);
  assert.strictEqual(copies[0].g, copies[1].g);
  assert.notStrictEqual(copies[0].g, 'gA');
  assert.notStrictEqual(copies[0].g, copies[2].g);
  assert.strictEqual(copies[3].g, undefined);
});

test('PS.group / ungroup 与 selGroupInfo', () => {
  setup(['a', 'b', 'c']);
  pick('a');
  assert.strictEqual(PS.group(), false, '单选不能编组');
  pick('a', 'b');
  assert.strictEqual(PS.group(), true);
  const g = PS.state.elements[0].g;
  assert.strictEqual(PS.state.elements[1].g, g);
  assert.strictEqual(PS.state.elements[2].g, undefined);

  pick('a', 'b');
  let info = PS.selGroupInfo();
  assert.strictEqual(info.count, 1);
  assert.strictEqual(info.whole, true, '整组都在选中里应判定为完整组');
  pick('a');
  assert.strictEqual(PS.selGroupInfo().count, 1);
  assert.strictEqual(PS.selGroupInfo().whole, false, '只选半个组不能判定为完整组');

  pick('a', 'c');
  assert.strictEqual(PS.selGroupInfo().whole, false, '半组不算完整组');

  pick('a', 'b', 'c');
  assert.strictEqual(PS.ungroup(), true);
  assert.strictEqual(PS.state.elements.every((e) => !e.g), true);
  pick();
  assert.strictEqual(PS.ungroup(), false);
});

test('PS.selected / byId / remove / others', () => {
  setup(['a', 'b', 'c']);
  pick('a', 'ghost', 'c');
  assert.strictEqual(PS.selected().length, 2, '选中里的幽灵 id 不能撑爆数组');
  assert.strictEqual(PS.byId('b').id, 'b');
  assert.strictEqual(PS.byId('ghost'), null);
  PS.remove('b');
  assert.strictEqual(order(), 'ac');
  PS.remove('ghost');
  assert.strictEqual(order(), 'ac');
  assert.strictEqual(PS.others('a').map((e) => e.id).join(), 'c');
});
