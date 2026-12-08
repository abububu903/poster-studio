/* 纯函数单测：几何与颜色。这两类算错不会报错，只会「看起来偏了一点 / 颜色不对」，
   所以最值得钉死。跑法见 load-ps.js 顶部注释。 */
const test = require('node:test');
const assert = require('node:assert');
const { loadPS } = require('./load-ps');

const { PS } = loadPS(['model.js', 'view.js', 'pixel.js']);
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, msg || `${a} != ${b}`);

test('PS.geom.center 取元素中心', () => {
  assert.deepStrictEqual(PS.geom.center({ x: 10, y: 20, w: 100, h: 50 }), { x: 60, y: 45 });
  assert.deepStrictEqual(PS.geom.center({ x: -30, y: 0, w: 0, h: 8 }), { x: -30, y: 4 });
});

test('PS.geom.rad 角度转弧度', () => {
  near(PS.geom.rad(0), 0);
  near(PS.geom.rad(180), Math.PI);
  near(PS.geom.rad(-90), -Math.PI / 2);
  near(PS.geom.rad(360), Math.PI * 2);
});

test('PS.geom.axes 旋转后的局部单位轴', () => {
  const a0 = PS.geom.axes(0);
  near(a0.u.x, 1); near(a0.u.y, 0); near(a0.v.x, 0); near(a0.v.y, 1);

  const a90 = PS.geom.axes(90);
  near(a90.u.x, 0); near(a90.u.y, 1);
  near(a90.v.x, -1); near(a90.v.y, 0);

  /* 单位轴必须始终是单位长度，否则缩放/拖拽会跟着放大 */
  [0, 37, -120, 180, 275].forEach((deg) => {
    const a = PS.geom.axes(deg);
    near(Math.hypot(a.u.x, a.u.y), 1, `u 轴长度不为 1 @${deg}`);
    near(Math.hypot(a.v.x, a.v.y), 1, `v 轴长度不为 1 @${deg}`);
    near(a.u.x * a.v.x + a.u.y * a.v.y, 0, `两轴不垂直 @${deg}`);
  });
});

test('PS.geom.clamp 夹在区间内', () => {
  assert.strictEqual(PS.geom.clamp(5, 0, 10), 5);
  assert.strictEqual(PS.geom.clamp(-5, 0, 10), 0);
  assert.strictEqual(PS.geom.clamp(50, 0, 10), 10);
  assert.strictEqual(PS.geom.clamp(0, 0, 10), 0);
  assert.strictEqual(PS.geom.clamp(10, 0, 10), 10);
  /* 非整数边界（透明度、比例）也要按原样夹，不能取整 */
  near(PS.geom.clamp(0.999, 0, 0.5), 0.5);
});

test('PS.rgba 十六进制转带 alpha 的 rgba()', () => {
  assert.strictEqual(PS.rgba('#ff0000', 0.5), 'rgba(255,0,0,0.5)');
  assert.strictEqual(PS.rgba('00ff00', 1), 'rgba(0,255,0,1)');
  assert.strictEqual(PS.rgba('#1a2b3c', 0.25), 'rgba(26,43,60,0.25)');
  /* 非法输入不能抛错，落到黑色透明底 */
  assert.strictEqual(PS.rgba('#fff', 0.5), 'rgba(0,0,0,0.5)');
  assert.strictEqual(PS.rgba('', 0), 'rgba(0,0,0,0)');
  assert.strictEqual(PS.rgba(null, 1), 'rgba(0,0,0,1)');
});

test('PS.fillToCSS 纯色 / 8 位 hex / 渐变', () => {
  assert.strictEqual(PS.fillToCSS(null), 'transparent');
  assert.strictEqual(PS.fillToCSS('#DCE6FF'), '#DCE6FF');
  assert.strictEqual(PS.fillToCSS('#11223340'), 'rgba(17,34,51,0.25)');
  assert.strictEqual(PS.fillToCSS('#112233ff'), 'rgba(17,34,51,1)');
  assert.strictEqual(PS.fillToCSS('#11223300'), 'rgba(17,34,51,0)');

  const grad = PS.fillToCSS({
    type: 'linear',
    stops: [{ offset: 1, color: '#fff' }, { offset: 0, color: '#000' }],
    angle: 45
  });
  assert.strictEqual(grad, 'linear-gradient(45deg, #000 0%, #fff 100%)');

  /* 缺 angle 时按 0deg，不能写出 NaN */
  assert.strictEqual(
    PS.fillToCSS({ type: 'linear', stops: [{ offset: 0.5, color: '#abc' }] }),
    'linear-gradient(0deg, #abc 50%)'
  );
  assert.strictEqual(PS.fillToCSS({ type: 'linear', stops: [] }), 'transparent');
  assert.strictEqual(PS.fillToCSS({ type: 'radial', stops: [{ offset: 0, color: '#000' }] }), 'transparent');
});

test('PS.pixelColor.hexToRgb 解析与兜底', () => {
  assert.deepStrictEqual(PS.pixelColor.hexToRgb('#2F6BFF'), { r: 47, g: 107, b: 255 });
  assert.deepStrictEqual(PS.pixelColor.hexToRgb('2f6bff'), { r: 47, g: 107, b: 255 });
  assert.deepStrictEqual(PS.pixelColor.hexToRgb('#000000'), { r: 0, g: 0, b: 0 });
  /* 换色工具靠这个兜底：解析失败必须是白，而不是 undefined 把像素算成 NaN */
  assert.deepStrictEqual(PS.pixelColor.hexToRgb('#12'), { r: 255, g: 255, b: 255 });
  assert.deepStrictEqual(PS.pixelColor.hexToRgb(''), { r: 255, g: 255, b: 255 });
  assert.deepStrictEqual(PS.pixelColor.hexToRgb(null), { r: 255, g: 255, b: 255 });
});

test('PS.pixelColor.rgbToHex 补齐两位，round-trip 稳定', () => {
  assert.strictEqual(PS.pixelColor.rgbToHex({ r: 0, g: 0, b: 0 }), '#000000');
  assert.strictEqual(PS.pixelColor.rgbToHex({ r: 255, g: 255, b: 255 }), '#ffffff');
  assert.strictEqual(PS.pixelColor.rgbToHex({ r: 47, g: 107, b: 255 }), '#2f6bff');
  ['#000000', '#0a1428', '#ffffff', '#ff00aa'].forEach((hex) => {
    assert.strictEqual(PS.pixelColor.rgbToHex(PS.pixelColor.hexToRgb(hex)), hex, hex + ' round-trip');
  });
});
