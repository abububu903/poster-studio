/* 浏览器测试脚手架：起服务、开 headless Chrome、连 CDP、在页里跑表达式。
   零 npm 依赖——Node 自带 http 起本地服务、自带 WebSocket 连调试端口（没装 Playwright）。
   冒烟（tests/smoke.js）和临时测量脚本都从这里拿，别各抄一份：
   上次「测了个假场景」就是两份代码各改一半造成的。 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const CHROME = process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 项目目录的静态服务：必须 no-store，否则改完代码测的是旧包。
   port 留 0 = 随机端口（冒烟用）；给人工目测时给固定端口，见 tests/serve.js ---------- */
function startServer(rootDir, port) {
  const ROOT_DIR = rootDir ? path.resolve(rootDir) : ROOT;
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      let p;
      try { p = decodeURIComponent(req.url.split('?')[0]); } catch (e) { p = '/'; }
      if (p === '/') p = '/index.html';
      if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      const file = path.join(ROOT_DIR, p);
      if (!file.startsWith(ROOT_DIR + path.sep)) { res.writeHead(403); res.end(); return; }
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, {
        'Cache-Control': 'no-store, must-revalidate', Pragma: 'no-store', Expires: '0',
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream'
      });
      fs.createReadStream(file).pipe(res);
    });
    srv.on('error', reject);
    srv.listen(port || 0, '127.0.0.1', () => resolve(srv));
  });
}

/* ---------- 造一张够大的真照片：随机噪声 PNG，压不小，必定超过内联门槛进图片池 ---------- */
function noisePng(w, h) {
  const crcT = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcT[n] = c;
  }
  const crc = (buf) => {
    let c = -1;
    for (let i = 0; i < buf.length; i++) c = crcT[(c ^ buf[i]) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const chunk = (type, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const stride = 1 + w * 3;
  const raw = Buffer.alloc(h * stride);
  let s = 20260930;
  for (let i = 0; i < raw.length; i++) {
    if (i % stride === 0) { raw[i] = 0; continue; }
    s = (s * 1664525 + 1013904223) >>> 0;
    raw[i] = s >>> 24;
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
  ]);
}

/* ---------- 极简 CDP 客户端 ---------- */
async function connectCdp(wsUrl) {
  const ws = await new Promise((resolve, reject) => {
    const s = new WebSocket(wsUrl);
    s.onopen = () => resolve(s);
    s.onerror = (e) => reject(new Error('CDP 连不上: ' + ((e && e.message) || 'websocket error')));
  });
  const pending = new Map();
  const listeners = [];
  let seq = 0;
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data.toString());
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.rej(new Error(msg.error.message)); else p.res(msg.result);
    } else if (msg.method) {
      listeners.forEach((fn) => fn(msg.method, msg.params));
    }
  };
  return {
    send(method, params) {
      return new Promise((res, rej) => {
        const id = ++seq;
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params: params || {} }));
      });
    },
    on(fn) { listeners.push(fn); },
    close() { ws.close(); }
  };
}

/* 页面导航期间执行上下文会销毁，这类报错重试就行，别当成产品失败 */
async function evalIn(cdp, expr, label) {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) {
        const d = r.exceptionDetails.exception;
        throw new Error((label || '页内') + ' 抛错: ' + ((d && d.description) || r.exceptionDetails.text));
      }
      return r.result.value;
    } catch (e) {
      if (!/context was destroyed|Not found|navigation|Execution context/i.test(String(e.message))) throw e;
      await sleep(150);
    }
  }
  throw new Error((label || '页内') + ' 反复取不到执行上下文');
}

/* waitFor 自己管超时，不套 evalIn 的重试：否则页内 Promise 超时会伪装成启动失败 */
async function evalNow(cdp, expr, label) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails.exception;
    throw new Error((label || '页内') + ' 抛错: ' + ((d && d.description) || r.exceptionDetails.text));
  }
  return r.result.value;
}

async function waitFor(cdp, expr, ms, label) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await evalIn(cdp, '(' + expr + ')', label)) return true;
    await sleep(120);
  }
  throw new Error('等超时：' + label + '（' + ms + 'ms 内条件没成立）');
}

async function devPort(udata) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const f = path.join(udata, 'DevToolsActivePort');
    if (fs.existsSync(f)) {
      const port = parseInt(fs.readFileSync(f, 'utf8').split('\n')[0], 10);
      if (port) return port;
    }
    await sleep(120);
  }
  throw new Error('Chrome 没起（拿不到 DevToolsActivePort）');
}

async function launchChrome(udata) {
  const proc = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + udata,
    '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-gpu',
    '--disable-extensions', '--mute-audio', '--window-size=1600,1000', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  proc.stderr.resume();                    /* 不接住 stderr 的话缓冲写满会把 Chrome 卡住 */
  return { proc, port: await devPort(udata) };
}

async function pageTargetWs(port, targetId) {
  const list = async () => {
    const res = await fetch('http://127.0.0.1:' + port + '/json/list');
    return res.json();
  };
  for (let i = 0; i < 30; i++) {
    try {
      const tabs = await list();
      const page = targetId
        ? tabs.find((t) => t.id === targetId && t.webSocketDebuggerUrl)
        : tabs.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch (e) { /* 调试端口还没开 */ }
    await sleep(200);
  }
  throw new Error(targetId ? '新标签页还没出现在 target 列表里' : '拿不到 page target');
}
/* Chrome 退出前 profile 还在被写，直接删会 ENOTEMPTY */
function killAndWait(proc) {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null) return resolve();
    const t = setTimeout(resolve, 4000);
    proc.once('exit', () => { clearTimeout(t); resolve(); });
    proc.kill('SIGKILL');
  });
}
function rmTmp(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 25, retryDelay: 200 }); }
  catch (e) { console.log('临时目录没删干净（不影响结果）: ' + dir); }
}

module.exports = { ROOT, CHROME, sleep, startServer, noisePng, connectCdp, evalIn, evalNow,
  waitFor, devPort, launchChrome, pageTargetWs, killAndWait, rmTmp };
