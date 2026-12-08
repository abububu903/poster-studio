/* 文字编辑会话的历史粒度。这里的错法都有同一个表现：用户点一次撤销，
   把刚才打的字或刚做的局部样式一起弄丢了（而且 redo 回不来）。
   模型只留一个 html + 一个整框字号当替身，重点是基线什么时候压栈。 */
const test = require('node:test');
const assert = require('node:assert');
const { loadPS } = require('./load-ps');

function setup(opts) {
  const h = loadPS(['history.js']);
  const PS = h.PS;
  PS.LIMITS = { historyDepth: (opts && opts.depth) || 50 };
  const emitted = [];
  PS.bus = { emit: (n) => emitted.push(n), on: () => {} };

  let model = { html: '', size: 36 };
  let dom = null;          /* 非 null 表示正在编辑，内容只活在 DOM 里 */
  const snap = () => JSON.stringify(model);
  const taken = [];        /* 观察 flush 被调了几次 */

  PS.serializeCompact = snap;
  PS.load = function (text, cb) { model = JSON.parse(text); if (cb) cb(true); return true; };
  PS.text = {
    flush: function () {
      taken.push('flush');
      if (dom === null) return false;
      model.html = dom;
      return true;
    }
  };

  return {
    PS, emitted,
    begin: () => { dom = model.html; PS.history.openSession(); },
    type: (s) => { dom += s; PS.history.amend(); },
    /* 局部样式动作，照 js/text.js 的 applyProp 调用顺序：
       openOp → 改 DOM → amend → （收手时）closeOp */
    local: (key, html, done) => {
      PS.history.openOp(key);
      dom = html;
      PS.history.amend();
      if (done) PS.history.closeOp(key);
    },
    /* 面板整框改动：先改模型再提交历史，和 js/panels.js 的 set() 一致 */
    panel: (size) => { model.size = size; PS.history.commit(); },
    end: () => { PS.text.flush(); dom = null; PS.history.commit(); },
    steps: () => PS.history.stats().undo,
    at: () => JSON.parse(JSON.stringify(model)),
    undo: () => PS.history.undo(),
    redo: () => PS.history.redo()
  };
}

test('编辑会话内的整段输入算一步：撤销一次全退回，重做能带回来', () => {
  const t = setup();
  t.PS.history.reset();
  t.begin();
  t.type('海报标题很好看');
  t.end();
  assert.strictEqual(t.steps(), 1, '一次会话只该压一步');
  t.undo();
  assert.deepStrictEqual(t.at(), { html: '', size: 36 });
  t.redo();
  assert.deepStrictEqual(t.at(), { html: '海报标题很好看', size: 36 });
});

test('会话内输入过后再改整框属性：撤销一步只退属性，打进去的字必须保住', () => {
  const t = setup();
  t.PS.history.reset();
  t.begin();
  t.type('新加的半句话');
  t.panel(60);                 /* 用户想撤销的只是这一步的字号 */
  t.undo();
  assert.deepStrictEqual(t.at(), { html: '新加的半句话', size: 36 },
    '撤销字号不该连带吃掉刚打的字');
  t.undo();
  assert.deepStrictEqual(t.at(), { html: '', size: 36 }, '再撤一步才退掉整段输入');
});

test('局部样式经 amend 收进基线后，撤销整框改动仍看得见它', () => {
  const t = setup();
  t.PS.history.reset();
  t.begin();
  t.type('<span style="color:#f80">海报</span>标题');   /* 局部橙，只会改 DOM */
  t.panel(44);
  t.undo();
  assert.strictEqual(t.at().html, '<span style="color:#f80">海报</span>标题');
  assert.strictEqual(t.at().size, 36);
});

test('不在编辑态时 amend 是空转：不该凭空多出撤销步，也不该触发存档', () => {
  const t = setup();
  t.PS.history.reset();
  t.PS.history.amend();
  t.PS.history.amend();
  assert.strictEqual(t.steps(), 0);
  assert.ok(!t.emitted.includes('committed'), 'amend 不该把自动保存叫醒');
});

test('amend 会刷新 history 事件，顶栏撤销按钮才不会停在旧状态', () => {
  const t = setup();
  t.PS.history.reset();
  t.begin();
  t.type('甲');
  assert.ok(t.emitted.includes('history'));
});

test('commit 消费掉会话基线，同一次会话不会被压成两步', () => {
  const t = setup();
  t.PS.history.reset();
  t.begin();
  t.type('甲');                /* 压入会话前的基线 */
  t.panel(40);                /* commit 压入 amend 后的基线 */
  t.type('乙');                /* 只挪基线，不再压栈 */
  t.panel(50);
  assert.strictEqual(t.steps(), 3);
  t.undo();
  assert.deepStrictEqual(t.at(), { html: '甲乙', size: 40 });
  t.undo();
  assert.deepStrictEqual(t.at(), { html: '甲', size: 36 });
  t.undo();
  assert.deepStrictEqual(t.at(), { html: '', size: 36 });
});

test('会话里什么都没改，就不该产生撤销步', () => {
  const t = setup();
  t.PS.history.reset();
  t.begin();
  t.type('');
  t.end();
  assert.strictEqual(t.steps(), 0);
});

test('历史深度上限照样生效（amend 压的栈也受管）', () => {
  const t = setup({ depth: 3 });
  t.PS.history.reset();
  for (let i = 1; i <= 5; i++) {
    t.begin();
    t.type('第' + i + '段');
    t.end();
  }
  assert.strictEqual(t.steps(), 3, '栈深该被截在上限');
});

/* ---------- 局部样式动作的粒度（拖动取色器会连发几十个回调） ---------- */

test('同一次拖动连发 5 个回调只算一步：撤销栈不该被一次动作灌满', () => {
  const t = setup();
  t.PS.history.reset();
  t.begin();
  for (const c of ['#f80', '#f90', '#fa0', '#fb0', '#fc0']) {
    t.local('color', '<span style="color:' + c + '">海报</span>标题', false);
  }
  t.local('color', '<span style="color:#fc0">海报</span>标题', true);
  assert.strictEqual(t.steps(), 1);
  t.undo();
  assert.strictEqual(t.at().html, '', '撤销一次该把整次拖动退掉');
});

test('两次独立的局部改色各算一步：撤销一次只退最近那次', () => {
  const t = setup();
  t.PS.history.reset();
  t.begin();
  t.local('color', '<span style="color:#f80">海报</span>标题', true);
  t.local('color', '<span style="color:#0a0">海报</span>标题', true);
  assert.strictEqual(t.steps(), 2);
  t.undo();
  assert.strictEqual(t.at().html, '<span style="color:#f80">海报</span>标题',
    '橙该留住，只退掉后来那次绿');
  t.undo();
  assert.strictEqual(t.at().html, '');
});

test('局部动作进行中来了整框改动：两边各自成步，互不吞', () => {
  const t = setup();
  t.PS.history.reset();
  t.begin();
  t.local('color', '<span style="color:#f80">海报</span>标题', false);   /* 还没收到 change */
  t.panel(44);
  t.local('color', '<span style="color:#f80">海报</span><span style="color:#0a0">标题</span>', true);
  assert.strictEqual(t.steps(), 3);
  t.undo();
  assert.deepStrictEqual(t.at(), { html: '<span style="color:#f80">海报</span>标题', size: 44 },
    '撤销该只退第二次改色，字号和第一次的颜色都要留住');
  t.undo();
  assert.strictEqual(t.at().size, 36, '再撤一步退掉整框字号，局部颜色还在');
  assert.strictEqual(t.at().html, '<span style="color:#f80">海报</span>标题');
});

test('上一次动作没收手就结束编辑：下一次会话的第一次局部改动仍要单独成步', () => {
  const t = setup();
  t.PS.history.reset();
  t.begin();
  t.local('color', '<span style="color:#f80">海报</span>标题', false);   /* 面板被直接关掉，没有 change */
  t.end();
  assert.strictEqual(t.steps(), 1);
  t.begin();
  t.local('size', '<span style="font-size:44px">海报</span>标题', true);
  assert.strictEqual(t.steps(), 2, '跨会话的残留动作窗口不能把新的一步并掉');
  t.undo();
  assert.strictEqual(t.at().html, '<span style="color:#f80">海报</span>标题');
});

test('开了动作窗口但什么都没改：不该凭空多出一个撤销步', () => {
  const t = setup();
  t.PS.history.reset();
  t.begin();
  t.PS.history.openOp('color');
  t.PS.history.amend();
  t.PS.history.closeOp('color');
  t.end();
  assert.strictEqual(t.steps(), 0);
  assert.ok(!t.emitted.includes('committed'), '除 end 那次提交外不该反复叫醒自动保存');
});
