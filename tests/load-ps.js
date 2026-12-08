/* 在 Node 里加载浏览器版模块：这些文件都是 (function(PS){...})(window.PS=window.PS||{}) 的写法，
   顶层只声明、不碰 DOM，所以给几个假全局就够。用内置 test runner，零依赖。
   跑法：node --test tests/*.test.js（带 * 的这个形式，`tests/` 目录会报 MODULE_NOT_FOUND） */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const JS_DIR = path.join(__dirname, '..', 'js');

function stubNode() {
  const n = {
    style: {}, dataset: {}, children: [], className: '', innerHTML: '', textContent: '',
    appendChild(c) { n.children.push(c); return c; },
    removeChild(c) { n.children = n.children.filter((x) => x !== c); return c; },
    setAttribute() {}, removeAttribute() {}, getAttribute() { return null; },
    addEventListener() {}, removeEventListener() {}, click() {}, focus() {}, blur() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; }, contains() { return false; },
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    options: [], files: [], value: ''
  };
  return n;
}

function makeDocument() {
  const doc = {
    createElement: stubNode,
    createElementNS: stubNode,
    createTextNode: stubNode,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
    body: stubNode(), head: stubNode(), documentElement: stubNode()
  };
  doc.title = 'test';
  return doc;
}

function makeLocalStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => m.clear(),
    key: (i) => Array.from(m.keys())[i] || null,
    get length() { return m.size; }
  };
}

/* 加载一批 js/*.js（按给定顺序），返回挂好桩的 PS。
   用 runInThisContext 而不是新 realm：新 realm 里造的对象原型不同，
   assert.deepStrictEqual 会因为「结构相同但不是同一原型」而失败。 */
function loadPS(files, extra) {
  const g = globalThis;
  const stubs = {
    window: g.window || {},
    document: makeDocument(),
    localStorage: makeLocalStorage(),
    navigator: { userAgent: 'node', platform: 'node' },
    location: { href: 'http://localhost/', protocol: 'http:' },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    Image: function () { return { addEventListener() {}, setAttribute() {} }; },
    DOMParser: function () { return { parseFromString: () => null }; },
    Blob: function () {},
    confirm: () => true,
    alert() {}
  };
  stubs.window.PS = stubs.window.PS || {};
  Object.assign(stubs.window, {
    localStorage: stubs.localStorage, document: stubs.document,
    addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1,
    requestAnimationFrame: (fn) => setTimeout(() => fn(Date.now()), 0)
  });
  Object.keys(stubs).forEach((k) => { g[k] = stubs[k]; });
  files.forEach((f) => {
    const code = fs.readFileSync(path.join(JS_DIR, f), 'utf8');
    vm.runInThisContext(code, { filename: path.join(JS_DIR, f) });
  });
  const PS = stubs.window.PS;
  /* 视图与历史在模型层只是被顺手调用，单测里不需要真渲染。
     只在模块本身没提供时才补桩：否则测 history.js 时真实现会被这里的空函数盖掉 */
  PS.view = PS.view || {};
  if (!PS.view.renderAll) PS.view.renderAll = () => {};
  if (!PS.view.updateEl) PS.view.updateEl = () => {};
  PS.history = PS.history || {};
  if (!PS.history.commit) PS.history.commit = () => {};
  if (!PS.history.undo) PS.history.undo = () => {};
  if (!PS.history.redo) PS.history.redo = () => {};
  if (!PS.history.snapshotText) PS.history.snapshotText = () => '';
  if (extra) extra(PS, stubs);
  return { PS, stubs };
}

/* 图片池假实现：IndexedDB 在 Node 里不存在，这里只履行 model.js 用到的契约 */
function fakeBlobs(opts) {
  const o = Object.assign({ durable: true, store: new Map() }, opts || {});
  return {
    store: o.store,
    durable: () => o.durable,
    refable: (src) => typeof src === 'string' && src.length > 1024,
    put: (id, data) => { o.store.set(id, data); },
    get: (id) => (o.store.has(id) ? o.store.get(id) : null),
    prefetch: (ids, cb) => { if (cb) cb(); },
    hasPending: () => false,
    flush: (cb) => { if (cb) cb(); },
    stats: () => ({ count: o.store.size, bytes: 0, pending: 0, durable: o.durable })
  };
}

/* 把序列化结果里的引用还原成 srcId 表，供 PS.liveBlobIds 之类的断言用 */
function refIds(text) {
  const set = {};
  const re = /"\$b":"([^"]+)"/g;
  let m;
  while ((m = re.exec(text))) set[m[1]] = 1;
  return set;
}

module.exports = { loadPS, fakeBlobs, stubNode, refIds };
