/* 矢量形状层单测：src 是「派生数据」这一条。形状元素本质是一张 SVG 图片，
   生成规则一改（加 preserveAspectRatio），旧存档里存着老串的形状就会表现不一致，
   所以生成、补回、换轮廓三件事都要钉住。 */
const test = require('node:test');
const assert = require('node:assert');
const { loadPS, fakeBlobs } = require('./load-ps');

const NONE = 'preserveAspectRatio%3D%22none%22';
/* 去掉生成串里的那段属性 = 复刻一份「r121 之前存档里的形状 src」 */
const 剥掉 = (src) => src.replace(NONE + '%20', '').replace(NONE, '');

function setup() {
  const h = loadPS(['model.js', 'shapes.js']);
  h.PS.blobs = fakeBlobs();
  h.PS.newState();
  return h;
}

/* 造一个形状元素：结构和 PS.shape.insert 出来的一致，但不必把 image.js 拖进来 */
function 造形状(PS, 形状) {
  const vb = { circle: [200, 200], rect: [200, 200], 'arrow-r': [240, 160] }[形状];
  assert.ok(vb, '用例里的形状要在 DEFS 里');
  const el = PS.makeImage({
    src: PS.shape.src(形状, '#2F6BFF'), imgW: vb[0], imgH: vb[1],
    crop: { x: 0, y: 0, w: vb[0], h: vb[1] },
    shape: { id: 形状, color: '#2F6BFF', fill: '#2F6BFF' }
  });
  PS.state.elements.push(el);
  return el;
}

test('PS.shape.src 生成的 SVG 写着 preserveAspectRatio="none"，viewBox 仍在', () => {
  const { PS } = setup();
  const 解 = decodeURIComponent(PS.shape.src('circle', '#ff0000'));
  assert.match(解, /preserveAspectRatio="none"/);
  assert.match(解, /viewBox="0 0 200 200"/);
  assert.match(解, /fill="#ff0000"/);
});

test('syncSrc 只补真旧的那份：老串换成新串，正确的串不惊动图片池', () => {
  const { PS } = setup();
  const el = 造形状(PS, 'circle');
  assert.equal(PS.shape.syncSrc(el), false, '本来就是新串，不该动');
  assert.equal(PS.shape.syncSrc(el), false);

  el.src = 剥掉(el.src);
  assert.doesNotMatch(el.src, /preserveAspectRatio/);
  const 旧id = el.srcId;
  assert.equal(PS.shape.syncSrc(el), true, '老串要补回来');
  assert.match(el.src, new RegExp(NONE));
  assert.notEqual(el.srcId, 旧id, '补回时换了 srcId（图片池要重新落一份）');

  const 位图 = PS.makeImage({ src: 'data:image/png;base64,AAA' });
  PS.state.elements.push(位图);
  const 位图src = 位图.src, 位图id = 位图.srcId;
  assert.equal(PS.shape.syncSrc(位图), false, '没有 shape 标记的位图不碰');
  assert.equal(位图.src, 位图src);
  assert.equal(位图.srcId, 位图id);
});

test('swap 换轮廓：位置/尺寸/旋转/透明/填充/阴影都留着，固有尺寸和裁剪窗跟着新 viewBox 走', () => {
  const { PS } = setup();
  const el = 造形状(PS, 'circle');
  Object.assign(el, { x: 30, y: 40, w: 400, h: 200, rotation: 15, opacity: 0.4 });
  el.shadow.on = true;
  PS.shape.setFill(el, '#e8413f');
  const 填充 = el.shape.fill;

  assert.equal(PS.shape.swap(el, 'arrow-r'), true);
  assert.equal(el.shape.id, 'arrow-r');
  assert.deepEqual([el.imgW, el.imgH], [240, 160], '固有尺寸换成新形状的');
  assert.deepEqual(el.crop, { x: 0, y: 0, w: 240, h: 160 }, '裁剪窗重置成新形状的全图');
  assert.equal(el.shape.fill, 填充, '主色不换');
  assert.deepEqual([el.x, el.y, el.w, el.h], [30, 40, 400, 200], '位置尺寸不动');
  assert.equal(el.rotation, 15);
  assert.equal(el.opacity, 0.4);
  assert.equal(el.shadow.on, true);
  assert.match(el.src, new RegExp(NONE), '换轮廓后 src 仍是会变形的那版');
});

test('swap 对不存在的形状 id / 不是形状的元素都拒绝，且不动数据', () => {
  const { PS } = setup();
  const el = 造形状(PS, 'circle');
  const 快照 = JSON.stringify(el);
  assert.equal(PS.shape.swap(el, '不存在的'), false);
  assert.equal(JSON.stringify(el), 快照);
  const 位图 = PS.makeImage({ src: 'data:image/png;base64,AAA' });
  PS.state.elements.push(位图);
  assert.equal(PS.shape.swap(位图, 'circle'), false);
});

test('PS.load 会把老存档里没写 preserveAspectRatio 的形状 src 补回来', () => {
  const { PS } = setup();
  const el = 造形状(PS, 'circle');
  const 旧串 = 剥掉(el.src);
  assert.doesNotMatch(旧串, /preserveAspectRatio/);
  const json = JSON.stringify({
    canvas: PS.state.canvas,
    elements: [Object.assign({}, el, { src: 旧串 })]
  });
  let 回调 = null;
  PS.load(json, (v) => { 回调 = v; });
  const 载入 = PS.byId(el.id);
  assert.ok(载入, '元素载入回来了');
  assert.match(载入.src, new RegExp(NONE), '载入时重生成补回');
  assert.equal(载入.shape.id, 'circle', '还是同一个形状');
  assert.equal(回调, true);
});

test('syncAll 只数真被补回的，位图不受影响', () => {
  const { PS } = setup();
  const a = 造形状(PS, 'circle'), b = 造形状(PS, 'rect');
  const 位图 = PS.makeImage({ src: 'data:image/png;base64,AAA' });
  PS.state.elements.push(位图);
  const 位图src = 位图.src, 位图id = 位图.srcId;
  a.src = 剥掉(a.src);
  assert.equal(PS.shape.syncAll(), 1, '只有那一张老形状被补');
  assert.equal(位图.src, 位图src);
  assert.equal(位图.srcId, 位图id);
  assert.equal(b.src, PS.shape.src('rect', b.shape.fill), '本来就是新串的形状不动');
  assert.equal(PS.shape.syncAll(), 0, '第二次没有活可干');
});
