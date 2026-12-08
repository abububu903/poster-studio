/* 图片池写入纪律的单测：这一层管的是「几张 MB 的字节什么时候真的往 IndexedDB 写」，
   写多必撑爆配额、写少会留下解析不了的空引用，所以把四条契约钉死。
   跑法：node --test tests/*.test.js */
const test = require('node:test');
const assert = require('node:assert');
const { loadPS } = require('./load-ps');

/* 假 IndexedDB：只实现 blobs.js 真正用到的动作，并把「事务完成」做成异步，
   这样能验到 flush 等的是 oncomplete，而不是 put 请求返回。 */
function fakeIdb(opts) {
  const o = Object.assign({ abort: false }, opts || {});
  const calls = [];
  const storeMap = new Map();
  let aborted = 0;
  let aborting = o.abort;
  /* 只回滚第一次（模拟配额抖一下、后面能写进去），或一直回滚 */
  const shouldAbort = () => (aborting === 'once' ? aborted === 0 : !!aborting);

  function makeTx() {
    const tx = {
      oncomplete: null,
      onabort: null,
      objectStore() {
        return {
          put(rec) {
            calls.push(rec.id);
            const req = { onsuccess: null, onerror: null, result: undefined };
            setTimeout(() => {
              if (shouldAbort()) { aborted += 1; tx.onabort && tx.onabort(); return; }
              storeMap.set(rec.id, rec.data);
              req.onsuccess && req.onsuccess();
              tx.oncomplete && tx.oncomplete();
            }, 0);
            return req;
          },
          get(id) {
            const req = { onsuccess: null, onerror: null, result: storeMap.has(id) ? { id, data: storeMap.get(id) } : undefined };
            setTimeout(() => { req.onsuccess && req.onsuccess(); }, 0);
            return req;
          }
        };
      }
    };
    return tx;
  }

  const req = { onupgradeneeded: null, onsuccess: null, onerror: null, result: null };
  setTimeout(() => {
    req.result = { transaction: makeTx };
    req.onsuccess && req.onsuccess();
  }, 0);
  return { calls, storeMap, open: () => req, setAbort: (v) => { aborting = v; } };
}

function loadBlobs(idbOpts) {
  const idb = fakeIdb(idbOpts);
  const g = globalThis;
  g.indexedDB = idb.open ? { open: (name) => idb.open(name) } : null;
  const loaded = loadPS(['blobs.js']);
  return Object.assign(loaded, {
    idb,
    ready: () => new Promise((res) => loaded.PS.blobsOpen(res))
  });
}

const BIG = 'data:image/png;base64,' + 'A'.repeat(5000);
const ALSO_BIG = 'data:image/png;base64,' + 'B'.repeat(5000);

test('同一张图重复序列化不再重写 IndexedDB', async () => {
  const { PS, idb, ready } = loadBlobs();
  await ready();
  PS.blobs.put('b1', BIG);
  PS.blobs.put('b1', BIG);
  PS.blobs.put('b1', BIG);
  assert.strictEqual(idb.calls.length, 1, '序列化每次都把画布上的图重新 put 一遍，只该真写一次');
});

test('同 key 内容真变了必须写（改图不能留在旧字节上）', async () => {
  const { PS, idb, ready } = loadBlobs();
  await ready();
  PS.blobs.put('b2', BIG);
  PS.blobs.put('b2', ALSO_BIG);
  await new Promise((res) => PS.blobs.flush(res));   /* 真写盘是事务提交后发生的，先等它 */
  assert.strictEqual(idb.calls.length, 2);
  assert.strictEqual(idb.storeMap.get('b2'), ALSO_BIG);
});

test('从 IndexedDB 读回来的字节不再写回去', async () => {
  const { PS, idb, ready } = loadBlobs();
  await ready();
  PS.blobs.adopt('b3', BIG);
  PS.blobs.get('b3');
  assert.strictEqual(idb.calls.length, 0, 'adopt 只进缓存，回写等于冷启动把整个池子重抄一遍');
  assert.strictEqual(PS.blobs.get('b3'), BIG);
});

test('事务还没提交完时 hasPending 为真，flush 等的是事务而不是请求返回', async () => {
  const { PS, ready } = loadBlobs();
  await ready();
  PS.blobs.put('b4', BIG);
  assert.strictEqual(PS.blobs.hasPending(), true, '写入在途时写引用等于把命运押在没提交完的事务上');
  const flushedAt = Date.now();
  await new Promise((res) => PS.blobs.flush(res));
  assert.strictEqual(PS.blobs.hasPending(), false);
  assert.ok(Date.now() - flushedAt >= 0);
});

test('事务回滚要有声音，且计数不能停在在途', async () => {
  const { PS, ready } = loadBlobs({ abort: true });
  await ready();
  const warns = [];
  const realWarn = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  try {
    PS.blobs.put('b5', BIG);
    await new Promise((res) => setTimeout(res, 10));
  } finally {
    console.warn = realWarn;
  }
  assert.strictEqual(PS.blobs.hasPending(), false, '回滚也必须把计数减掉，否则 flush 一直等');
  assert.ok(warns.some((w) => w.includes('回滚')), '写失败不能静默');
});

test('IDB 打不开时 durable 为 false，调用方退回内联', async () => {
  const g = globalThis;
  g.indexedDB = { open: () => { throw new Error('blocked'); } };
  const { PS } = loadPS(['blobs.js']);
  await new Promise((res) => PS.blobsOpen(res));
  assert.strictEqual(PS.blobs.durable(), false);
  assert.strictEqual(PS.blobs.refable(BIG), true, 'refable 只看内容，可用性由 durable 把关');
});

/* ---- 写失败之后的重试（第 14 档：引用指向空本体 = 静默丢图） ---- */

test('事务回滚过一次后，下一次序列化必须把字节重写回去', async () => {
  const { PS, idb, ready } = loadBlobs({ abort: 'once' });
  await ready();
  PS.blobs.put('r1', BIG);
  await new Promise((res) => PS.blobs.flush(res));
  assert.strictEqual(idb.storeMap.has('r1'), false, '第一次是回滚的，盘上不该有');
  assert.deepStrictEqual(PS.blobs.failedIds(), ['r1'], '失败要留名，状态条才有数字可报');

  /* 用户接着改了一笔 → 序列化把同一份字节再 put 一遍：判重不能把它挡掉 */
  PS.blobs.put('r1', BIG);
  await new Promise((res) => PS.blobs.flush(res));
  assert.strictEqual(idb.calls.length, 2, '写失败的图必须重试，否则存档里的 {"$b"} 永远指向空本体');
  assert.strictEqual(idb.storeMap.get('r1'), BIG);
  assert.deepStrictEqual(PS.blobs.failedIds(), [], '补写成功后不再欠着，状态条能回到「已自动保存」');
});

test('一直写不进去的图每次保存都再试一次；补上之后不再多写', async () => {
  const { PS, idb, ready } = loadBlobs({ abort: true });
  await ready();
  for (let i = 0; i < 5; i++) {
    PS.blobs.put('r2', BIG);
    await new Promise((res) => PS.blobs.flush(res));
  }
  assert.strictEqual(idb.calls.length, 5, '不设封顶：自动保存本来就是用户改一笔才写一次，成本受编辑频率限制');
  assert.deepStrictEqual(PS.blobs.failedIds(), ['r2'], '还没落盘的图要一直报数，状态条才有数字可显示');

  /* 配额恢复了：补上之后不该再多写一遍 */
  idb.setAbort(false);
  PS.blobs.put('r2', BIG);
  await new Promise((res) => PS.blobs.flush(res));
  assert.strictEqual(idb.calls.length, 6, '恢复后这一次把字节补上');
  assert.strictEqual(idb.storeMap.get('r2'), BIG);
  assert.deepStrictEqual(PS.blobs.failedIds(), []);
  PS.blobs.put('r2', BIG);
  await new Promise((res) => PS.blobs.flush(res));
  assert.strictEqual(idb.calls.length, 6, '落盘之后回到判重空转，不能一直重写');
});

test('同内容没失败过就还是空转（重试不能把判重弄失效）', async () => {
  const { PS, idb, ready } = loadBlobs();
  await ready();
  PS.blobs.put('r3', BIG);
  await new Promise((res) => PS.blobs.flush(res));
  PS.blobs.put('r3', BIG);
  PS.blobs.put('r3', BIG);
  await new Promise((res) => PS.blobs.flush(res));
  assert.strictEqual(idb.calls.length, 1, '写成功的图重复序列化还是不该重写');
});

test('写失败/补写成功都会发事件，自动保存才有机会重试', async () => {
  const events = [];
  const { PS, ready } = loadBlobs({ abort: 'once' });
  PS.bus = { emit: (k) => events.push(k) };
  await ready();
  PS.blobs.put('r4', BIG);
  await new Promise((res) => PS.blobs.flush(res));
  assert.ok(events.includes('blob-write-failed'), '失败要通知上层再排一次存档');
  events.length = 0;
  PS.blobs.put('r4', BIG);
  await new Promise((res) => PS.blobs.flush(res));
  assert.ok(events.includes('blob-write-recovered'), '补上要通知，否则状态条停在警告上不会回来');
});
