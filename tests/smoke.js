/* 浏览器冒烟：真 Chrome + CDP 跑一条用户流程（插元素 → 放照片 → 重开 → 撤销 → 导出 →
   图片池打不开）。脚手架在 tests/browser.js，这里只有场景和断言。
   跑法：node tests/run-all.js smoke          全量（33 段 / 203 条）
         node tests/run-all.js smoke 28       只跑 28 段，其余段跳过（见段公共夹具的 want/scene）
         PS_SMOKE_ONLY=28 node tests/smoke.js 同一件事，不经过闸门那条路
   纯函数层测的是「算得对不对」，这里测的是「模块拼起来还跑不跑得通」——
   上次那个丢图的 bug 单看每个模块都自洽，只有真开一次浏览器才露出来。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ROOT, CHROME, sleep, startServer, noisePng, connectCdp, evalIn, evalNow,
  waitFor, launchChrome, pageTargetWs, killAndWait, rmTmp } = require('./browser');

/* 负向对照用：PS_ROOT=旧的 git worktree 跑同一份用例，看它是不是真的会红
   （不看对照就等于测了个假场景） */
const SERVE_ROOT = process.env.PS_ROOT || ROOT;

/* ---------- 用例主体 ---------- */
const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  —— ' + detail : ''));
}

/* ---------- 真实输入事件（CDP Input.*） ----------
   dispatchEvent 合成的 mousedown 不会把焦点从 contenteditable 移走，所以「点右侧面板
   控件 → 编辑区失焦 → 选区被浏览器折叠」这一整类真实故障，合成事件永远测不到
   （13 档曾经全绿而用户实报两个 bug，就是栽在这儿）。要验浏览器行为就用这一组。 */
async function mouseAt(cdp, type, x, y, clickCount, modifiers) {
  await cdp.send('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', clickCount: clickCount || 0,
    buttons: type === 'mouseReleased' ? 0 : 1, modifiers: modifiers || 0
  });
}
async function realClick(cdp, x, y, modifiers) {
  await mouseAt(cdp, 'mousePressed', x, y, 1, modifiers);
  await mouseAt(cdp, 'mouseReleased', x, y, 1, modifiers);
}
async function realDrag(cdp, from, to, modifiers) {
  await mouseAt(cdp, 'mousePressed', from.x, from.y, 1, modifiers);
  await mouseAt(cdp, 'mouseMoved', (from.x + to.x) / 2, from.y, 0, modifiers);
  await mouseAt(cdp, 'mouseMoved', to.x, to.y, 0, modifiers);
  await mouseAt(cdp, 'mouseReleased', to.x, to.y, 1, modifiers);
}
/* modifiers 位：alt=1 / ctrl=2 / meta=4 / shift=8（⌘ 系快捷键要带上 meta 才像真人敲的） */
async function realKey(cdp, key, code, vk, text, modifiers) {
  const m = modifiers || 0;
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers: m });
  if (text) {
    await cdp.send('Input.dispatchKeyEvent',
      { type: 'char', key, text, unmodifiedText: text, modifiers: m });
  }
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: m });
}
/* 回车要带 text:'\\r' 发：真实浏览器就是靠这个字段判断「这是一次会输入字符的回车」，
   渲染进程据此自己生成 keypress/char。不带 text 的 keyDown 在 headless 里什么都不输入，
   上一版的用例正是这样才漏掉了「回车把选中的字吃掉」。别再用单独的 char 事件模拟：
   那种发法绕过了 keydown 的 preventDefault，测出来的是另一回事。 */
async function realEnter(cdp) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter',
    windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter',
    windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
}
/* 触控板捏合与 ⌘/Ctrl+滚轮在 Chrome 里都表现为 wheel（捏合自带 ctrlKey）。
   modifiers 位：ctrl=2 / alt=1 / shift=8 / meta=4 */
async function realWheel(cdp, x, y, deltaY, ctrl) {
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x, y, deltaX: 0, deltaY,
    modifiers: ctrl ? 2 : 0, button: 'none'
  });
}
/* 在编辑节点里按字符下标量出一段选区的两个端点（视口坐标，直接喂给真鼠标） */
const CHAR_ENDPOINTS = `(function (from, to) {
  var node = PS.view.nodeOf(PS.text.editingId());
  var tn = (function w(x) { while (x.firstChild) x = x.firstChild; return x; })(node);
  var a = document.createRange(); a.setStart(tn, from); a.setEnd(tn, from + 1);
  var b = document.createRange(); b.setStart(tn, to - 1); b.setEnd(tn, to);
  var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
  return { from: { x: ra.left + 1, y: ra.top + ra.height / 2 },
    to: { x: rb.right - 1, y: rb.top + rb.height / 2 } };
})`;
const BOX_CENTER = `(function (role) {
  var r = document.querySelector('[data-role="' + role + '"]').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})`;
/* 按词量端点：局部改动后文字被拆进不同节点，按「第几个字符」走会走错节点，
   所以直接找包含该词的那个文本节点 */
const WORD_ENDPOINTS = `(function (word) {
  var node = PS.view.nodeOf(PS.text.editingId());
  var w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), tn, hit = null;
  while ((tn = w.nextNode())) if (tn.nodeValue && tn.nodeValue.indexOf(word) >= 0) { hit = tn; break; }
  if (!hit) return { 找不到: word };
  var i = hit.nodeValue.indexOf(word);
  var a = document.createRange(); a.setStart(hit, i); a.setEnd(hit, i + 1);
  var b = document.createRange(); b.setStart(hit, i + word.length - 1); b.setEnd(hit, i + word.length);
  var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
  return { from: { x: ra.left + 1, y: ra.top + ra.height / 2 },
    to: { x: rb.right - 1, y: rb.top + rb.height / 2 } };
})`;
/* 逐字符敲进字号框：三击把框里已有的数字全选上（真实用户就是这么重来一遍的），
   再敲新值整体替换，最后回车提交。固定次数的 Backspace 删不干净三位以上的残留，
   残留会和新数字拼成 36064 这种值，被上限夹住后测试会假红。 */
async function typeSize(cdp, pt, value) {
  for (const n of [1, 2, 3]) {
    await mouseAt(cdp, 'mousePressed', pt.x, pt.y, n);
    await mouseAt(cdp, 'mouseReleased', pt.x, pt.y, n);
  }
  await sleep(60);
  for (const d of String(value)) await realKey(cdp, d, 'Digit' + d, 48 + Number(d), d);
  await realKey(cdp, 'Enter', 'Enter', 13);
  await sleep(250);
}
/* 回声层核对：独立量一遍目标词的行矩形（直接查 DOM，不用 latch/savedRange），
   再跟 #sel-echo 里那些块自己的视口矩形比。旋转/缩放下也成立，因为两边都是视口坐标 */
const ECHO_MATCH = `(function (word) {
  var node = PS.view.nodeOf(PS.text.editingId());
  var w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), tn, hit = null;
  while ((tn = w.nextNode())) if (tn.nodeValue && tn.nodeValue.indexOf(word) >= 0) { hit = tn; break; }
  if (!hit) return { 找不到: word };
  var i = hit.nodeValue.indexOf(word);
  var r = document.createRange(); r.setStart(hit, i); r.setEnd(hit, i + word.length);
  var want = Array.prototype.slice.call(r.getClientRects())
    .filter(function (q) { return q.width > 0.5 && q.height > 0.5; });
  var host = document.getElementById('sel-echo');
  var got = host ? Array.prototype.slice.call(host.children)
    .map(function (d) { return d.getBoundingClientRect(); }) : [];
  var dev = 0, n = Math.max(want.length, got.length), k;
  for (k = 0; k < n; k++) {
    if (!want[k] || !got[k]) { dev = Math.max(dev, 9999); continue; }
    dev = Math.max(dev, Math.abs(want[k].left - got[k].left), Math.abs(want[k].top - got[k].top),
      Math.abs(want[k].right - got[k].right), Math.abs(want[k].bottom - got[k].bottom));
  }
  return { 文字块: want.length, 回声块: got.length, 偏差: Math.round(dev * 10) / 10,
    焦点: document.activeElement.tagName, 原生选区: String(getSelection()) };
})`;
/* 画布上每段文字的字符与实际字号 */
const TEXT_SEGMENTS = `(function () {
  var node = PS.view.nodeOf(PS.text.editingId());
  var segs = [], w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), x;
  while ((x = w.nextNode())) {
    if (!x.nodeValue) continue;
    var cs = getComputedStyle(x.parentElement || node);
    segs.push({ t: x.nodeValue, size: cs.fontSize, font: cs.fontFamily });
  }
  return { 分段: segs, html: node.innerHTML, 高亮: String(getSelection()),
    焦点: document.activeElement.tagName,
    整框: PS.byId(PS.text.editingId()).style.size,
    整框字体: PS.byId(PS.text.editingId()).style.font };
})`;
/* 回车那一步的现场：字有没有被吃掉、焦点落在哪儿、选区还在不在 */
const ENTER_DUMP = `(function () {
  var id = PS.text.editingId() || PS.state.elements[0].id;
  var node = PS.view.nodeOf(id);
  return { 文本: node.textContent, html: node.innerHTML, 焦点: document.activeElement.tagName,
    选区: String(getSelection()) };
})`;

async function main() {
  if (!fs.existsSync(CHROME)) {
    console.error('找不到 Chrome：' + CHROME + '\n可用 CHROME_PATH=/path/to/chrome 指定。');
    process.exit(2);
  }
  const srv = await startServer(SERVE_ROOT);
  const base = 'http://127.0.0.1:' + srv.address().port + '/index.html';
  const udata = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-smoke-profile-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-smoke-'));
  const photo = path.join(work, 'photo.png');
  fs.writeFileSync(photo, noisePng(700, 700));
  console.log('冒烟开始：' + base + '（照片 ' + (fs.statSync(photo).size / 1024).toFixed(0) +
    ' KB → dataURL 约 ' + (fs.statSync(photo).size * 1.34 / 1024).toFixed(0) + ' KB）');

  const consoleErrs = [];
  const pageErrs = [];
  const netFails = [];
  /* 页面上漏出来的原生弹窗：不接住的话整个 CDP 会话会冻死在这里（整_suite 挂住、
     看不出卡在哪一步），接住并当成一条失败记录报出来 */
  const dialogs = [];
  const diskTag = />(r\d+)</.exec(fs.readFileSync(path.join(SERVE_ROOT, "index.html"), "utf8"));
  let proc = null, cdp = null, dbgPort = 0;

  /* 启动是异步的：图片池开完 → 读存档 → panels.init 挂监听。
     属性面板出现内容才算就绪，早一步点按钮等于点空气。 */
  const BOOT_READY = "(function(){var b=document.getElementById('insp-body');" +
    "return !!(window.PS && PS.state && PS.blobs.stats().durable && b && b.children.length);})()";

  async function attach(target) {
    cdp = await connectCdp(await pageTargetWs(dbgPort, target));
    cdp.on((method, params) => {
      if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
        consoleErrs.push((params.args || []).map((a) => a.value || a.description || '').join(' '));
      } else if (method === 'Runtime.exceptionThrown') {
        const d = params.exceptionDetails;
        pageErrs.push(((d.exception && d.exception.description) || d.text || '').split('\n')[0]);
      } else if (method === 'Log.entryAdded' && params.entry.level === 'error') {
        consoleErrs.push(params.entry.text);
      } else if (method === 'Network.loadingFailed') {
        netFails.push(params.errorText || 'failed');
      } else if (method === 'Network.responseReceived') {
        const r = params.response;
        if (r.status >= 400) netFails.push(r.status + ' ' + r.url.replace(/^.*\/\/[^/]+/, ''));
      } else if (method === 'Page.javascriptDialogOpening') {
        dialogs.push(params.type + ': ' + (params.message || ''));
        cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      }
    });
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: work }).catch(() => {});
  }

  async function openBrowser() {
    const started = await launchChrome(udata);
    proc = started.proc;
    dbgPort = started.port;
    await attach();
    await cdp.send('Page.navigate', { url: base });
    await waitFor(cdp, BOOT_READY, 20000, '应用启动');
  }

  /* 同一进程里另开标签页：新页面有独立的 JS 堆，图片池的内存缓存必然是空的，
     读的又是上一个标签页写好的引用式存档 —— 这就是「用户第二天重开软件」的状态。
     不用刷新/关进程：刷新会走 pagehide 的全内联兜底、把引用这条路绕开；
     SIGKILL 又让 localStorage 来不及落盘，重启读到的是空存档。 */
  async function openColdTab() {
    const prev = cdp;
    const { targetId } = await prev.send('Target.createTarget', { url: base });
    await attach(targetId);
    await waitFor(cdp, BOOT_READY, 20000, '冷启动标签页');
    prev.close();                 /* 只断调试连接；标签页留着，关它就等于关页 */
  }


  /* ================= 段公共夹具 =================
     段独立性的前提：任意一段单独跑都成立。所以凡被两段以上用到的夹具都集中在这儿，
     不许再藏在某一段的函数体里——那样「只跑 28 段」会直接 ReferenceError。 */

  /* 页内小工具：按真实事件序列驱动右面板控件、在编辑节点里划选区 */
  const SETUP = `(function (html) {
      if (PS.text.end) PS.text.end();
      PS.newState(); PS.view.renderAll();
      PS.add(PS.makeText({ html: html, x: 100, y: 100, w: 600 }));
      PS.view.renderAll(); PS.history.reset();
      var n = document.querySelector('#el-layer .el-text');
      n.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      window.C13 = function (role, v, commit) {
        var i = document.querySelector('[data-role="' + role + '"]');
        if (!i) return '没有控件 ' + role;
        i.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        i.value = String(v);
        i.dispatchEvent(new Event('input', { bubbles: true }));
        if (commit) i.dispatchEvent(new Event('change', { bubbles: true }));
        return i.value;
      };
      window.S13 = function (from, to) {
        var node = PS.view.nodeOf(PS.text.editingId());
        var w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), acc = 0, st = null, en = null, x;
        while ((x = w.nextNode())) {
          var len = x.nodeValue.length;
          if (!st && acc + len >= from) st = [x, from - acc];
          if (!en && acc + len >= to) { en = [x, to - acc]; break; }
          acc += len;
        }
        var r = document.createRange();
        r.setStart(st[0], st[1]); r.setEnd(en[0], en[1]);
        var s = getSelection(); s.removeAllRanges(); s.addRange(r);
        document.dispatchEvent(new Event('selectionchange'));
        return r.toString();
      };
      /* 有选区→局部，无选区→整框，所以清选区要放一个折叠光标，不能 removeAllRanges
         （那样编辑态里残留的选区快照会被当成有效选区） */
      window.P13 = function (i) {
        var node = PS.view.nodeOf(PS.text.editingId());
        var w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), acc = 0, x;
        while ((x = w.nextNode())) {
          if (acc + x.nodeValue.length >= i) {
            var r = document.createRange(); r.setStart(x, i - acc); r.collapse(true);
            var s = getSelection(); s.removeAllRanges(); s.addRange(r);
            document.dispatchEvent(new Event('selectionchange'));
            /* 旧版本没有这个 API：返回 false 让对照跑出红，而不是整档中断 */
            return !!PS.text.localState && PS.text.localState() === null;
          }
          acc += x.nodeValue.length;
        }
        return false;
      };
      window.G13 = function () {   /* 画布上逐段实际颜色 */
        var n = document.querySelector('.el-text'), out = [];
        if (!n) return out;
        var w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), x;
        while ((x = w.nextNode())) {
          if (!x.nodeValue) continue;
          out.push(getComputedStyle(x.parentElement || n).color + '|' + x.nodeValue);
        }
        return out;
      };
      return { editing: PS.text.editingId() !== null, ce: n.getAttribute('contenteditable') };
    })`;

  /* 像素/裁剪面板上的按钮就是这个调用（js/form-image.js），这里直接调它，
     图用 canvas 现造，避免依赖前面阶段的上传状态 */
  const IMG = `(function () {
      if (PS.text.editingId()) PS.text.abort();
      if (PS.pixel && PS.pixel.isActive()) PS.pixel.cancel();
      if (PS.crop && PS.crop.isActive()) PS.crop.cancel();
      PS.newState(); PS.view.renderAll();
      var c = document.createElement('canvas'); c.width = 200; c.height = 160;
      var g = c.getContext('2d'); g.fillStyle = '#2266aa'; g.fillRect(0, 0, 200, 160);
      var el = PS.makeImage({ src: c.toDataURL('image/png'), imgW: 200, imgH: 160,
        w: 200, h: 160, x: 60, y: 60 });
      PS.add(el); PS.view.renderAll(); PS.history.reset();
      return el.id;
    })()`;

  const CLEAR = `(function(){ if (PS.text.end) PS.text.end(); PS.newState(); PS.view.renderAll(); return 1;})()`;

  const ctr = (id) => `(function () {
      var r = document.getElementById('${id}').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`;

  /* 换项目之后按一次真 Delete：模式没收干净的话，keyboard 会一路提前 return */
  async function deleteWorks(label) {
    await evalIn(cdp, `document.getElementById('tool-rect').click()`, label + '：插一个矩形');
    await sleep(150);
    const before = await evalIn(cdp, `PS.state.elements.length`, label + '：元素数');
    await evalIn(cdp, `PS.selectSingle(PS.state.elements[PS.state.elements.length - 1].id)`,
      label + '：选中矩形');
    for (const type of ['rawKeyDown', 'keyUp']) {
      await cdp.send('Input.dispatchKeyEvent', { type: type, key: 'Delete', code: 'Delete',
        windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 });
    }
    await sleep(300);
    return { before, after: await evalIn(cdp, `PS.state.elements.length`, label + '：按 Delete 之后') };
  };

  /* 段前重置：上一段留下的现场必须收干净，否则跳段跑拿到的是假绿
     （可能的残留有编辑态、像素/裁剪模式、三个侧栏面板、非 1 倍缩放、选中框和一堆元素）。
     原生 confirm 在这儿统一桩掉：headless 里它会把后续 CDP 调用整段卡住（实测卡过两次）。 */
  async function scene() {
    await evalIn(cdp, `(function () {
      window.confirm = function () { return true; };
      if (PS.text.end) PS.text.end();
      if (PS.pixel && PS.pixel.isActive()) PS.pixel.cancel();
      if (PS.crop && PS.crop.isActive()) PS.crop.cancel();
      if (PS.tpl) PS.tpl.close();
      if (PS.materialPanel) PS.materialPanel.close();
      if (PS.shapePanel) PS.shapePanel.close();
      PS.sel = null; PS.selIds = [];
      /* 重置到「刚打开文档」那个视野：renderAll(true) 走 fitZoom，再把滚动拉回正中。
         这里不能用 setZoom(1)：默认画布比视口高，1:1 时画布上半截在视野外，
         段里按 getBoundingClientRect 算出来的真鼠标点会落到顶栏上（实测段 31 双击形状，
         命中 HEADER，面板开不了）。fit 之后整幅都在，坐标怎么算都点得到。 */
      PS.newState(); PS.view.renderAll(true);
      var vp = document.getElementById('viewport');
      vp.scrollLeft = (vp.scrollWidth - vp.clientWidth) / 2;
      vp.scrollTop = (vp.scrollHeight - vp.clientHeight) / 2;
      PS.history.reset();
      return 1;
    })()`, '段前重置');
    await sleep(200);
  }

  /* 选段：PS_SMOKE_ONLY=28 / 13,31；留空就是全量。
     [1]–[12] 是冷启动故事链（插元素→放照片→重开→撤销→导出→双标签抢存档），
     前后互为前提，拆不开也不该拆，实测只花 3 秒，所以恒跑；
     [11] 控制台与网络审计看的就是这一趟会话攒下来的日志，也恒跑。 */
  const ONLY = (process.env.PS_SMOKE_ONLY || '').split(/[\s,]+/).filter(Boolean);
  const picked = [], seen = [];
  function want(id) {
    seen.push(id);
    const on = !ONLY.length || ONLY.some(function (k) {
      return k === id || id.indexOf(k + '-') === 0;   /* 选 13 连它两个子段一起跑 */
    });
    if (on) picked.push(id);
    return on;
  }

  try {
    await openBrowser();
    /* --- 1. 干净 origin 打开（独立 profile，localStorage/IndexedDB 都是空的） --- */
    console.log('\n[1] 首次打开');
    const boot = await evalIn(cdp, `({
      tag: document.querySelector('.build-tag').textContent.trim(),
      els: PS.state.elements.length,
      durable: PS.blobs.stats().durable,
      domEls: document.querySelectorAll('#el-layer .el').length
    })`, '启动状态');
    record('构建号与服务端一致', boot.tag === diskTag[1], boot.tag + ' vs ' + diskTag[1]);
    record('空画布启动', boot.els === 0 && boot.domEls === 0, '元素 ' + boot.els + ' 个 / DOM ' + boot.domEls + ' 个');
    record('图片池走的是 IndexedDB', boot.durable === true, 'durable=' + boot.durable);

    /* --- 2. 点按钮插元素（走真实点击，不走内部函数） --- */
    console.log('\n[2] 插入矩形与文字');
    await evalIn(cdp, `document.getElementById('tool-rect').click(); document.getElementById('tool-text').click();`, '插入');
    await waitFor(cdp, 'PS.state.elements.length === 2 && document.querySelectorAll("#el-layer .el").length === 2', 8000, '插元素');
    record('两个元素上屏', true);

    /* --- 3. 真文件选择器塞一张超过内联门槛的照片 --- */
    console.log('\n[3] 放照片');
    await cdp.send('DOM.enable');
    const { root } = await cdp.send('DOM.getDocument');
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#file-image' });
    if (!nodeId) throw new Error('找不到 #file-image');
    await cdp.send('DOM.setFileInputFiles', { files: [photo], nodeId: nodeId });
    await waitFor(cdp, 'PS.state.elements.some(function(e){return e.type==="image" && e.src && e.src.length > PS.BLOB_MIN_INLINE;})',
      20000, '照片读入');
    const img = await evalIn(cdp, `(function(){
      var e = PS.state.elements.filter(function(x){return x.type==='image';})[0];
      var im = document.querySelector('#el-layer img');
      return { srcLen: e.src.length, srcId: e.srcId, natural: im ? im.naturalWidth : -1 };
    })()`, '照片状态');
    record('照片进的是引用池', !!img.srcId && img.srcLen > 4096, 'srcId=' + img.srcId + '，内联 ' + Math.round(img.srcLen / 1024) + ' KB');
    record('照片真的画出来了', img.natural > 0, 'naturalWidth=' + img.natural);

    /* --- 4. 自动保存落的是引用，不是几 MB 的 base64 --- */
    console.log('\n[4] 自动保存');
    await waitFor(cdp, "(function(){var s=localStorage.getItem(PS.STORAGE_KEY)||'';return s.indexOf('\"$b\"')>=0;})()", 15000, '引用式存档');
    const saved = await evalIn(cdp, `(function(){
      var s = localStorage.getItem(PS.STORAGE_KEY) || '';
      var o = JSON.parse(s);
      var im = o.elements.filter(function(e){return e.type==='image';})[0];
      return { len: s.length, srcType: typeof im.src, hasRef: !!(im.src && im.src.$b),
        pending: PS.blobs.stats().pending, pool: PS.blobs.stats().count };
    })()`, '存档内容');
    record('存档只存引用，体积没被图片撑爆', saved.srcType === 'object' && saved.hasRef, '结构 ' + (saved.len / 1024).toFixed(1) + ' KB');
    record('图片写入没有停在半路', saved.pending === 0);

    /* --- 5. 冷启动重开：上次丢图就发生在这条路上 --- */
    console.log('\n[5] 冷启动重开');
    await openColdTab();
    const onDisk = await evalIn(cdp, "(function(){var q=String.fromCharCode(34);var s=localStorage.getItem(PS.STORAGE_KEY)||'';" +
      "return {len:s.length, ref:s.indexOf(q+'$b'+q)>=0};})()", '存档形态');
    record('冷启动读到的确实是引用式存档', onDisk.ref === true,
      (onDisk.len / 1024).toFixed(1) + ' KB · 含引用=' + onDisk.ref);
    await waitFor(cdp, "(function(){return !!(window.PS && PS.state && PS.state.elements.length === 3);})()",
      20000, '冷启动后恢复');
    await waitFor(cdp, "(function(){var b=document.getElementById('insp-body');" +
      "return !!(b && b.children.length && PS.state.elements.every(function(e){return e.type!=='image' || (e.src && e.src.length);}));})()",
      15000, '引用解析（冷启动）');
    const after = await evalIn(cdp, `(function(){
      var e = PS.state.elements.filter(function(x){return x.type==='image';})[0];
      var im = document.querySelector('#el-layer img');
      return { srcLen: e.src.length, srcId: e.srcId, natural: im ? im.naturalWidth : -1,
        pool: PS.blobs.stats().count, lost: PS.state.elements.filter(function(x){return x.type==='image' && !x.src;}).length };
    })()`, '冷启动后');
    record('冷启动后图片本体回来', after.srcLen === img.srcLen, after.srcLen + ' 字符（关页前 ' + img.srcLen + '）');
    record('冷启动后画布上不是空图', after.natural > 0 && after.lost === 0, 'naturalWidth=' + after.natural + '，缺图 ' + after.lost);
    record('srcId 稳定，没换 key', after.srcId === img.srcId);
    record('图片池没被重复写入撑大', after.pool === saved.pool, '上个标签页 ' + saved.pool + ' 条 / 冷启动 ' + after.pool + ' 条');

    /* --- 6. 正常刷新：关页兜底不能把存档写成全内联 --- */
    console.log('\n[6] 刷新一次');
    await cdp.send('Page.reload', { ignoreCache: true });
    await waitFor(cdp, BOOT_READY, 20000, '刷新后启动');
    await waitFor(cdp, "(function(){return !!(PS.state.elements.length === 3 &&" +
      " PS.state.elements.every(function(e){return e.type !== 'image' || (e.src && e.src.length);}));})()",
      15000, '刷新后图片');
    const flushed = await evalIn(cdp, "(function(){var q=String.fromCharCode(34);var s=localStorage.getItem(PS.STORAGE_KEY)||'';" +
      "return {len:s.length, ref:s.indexOf(q+'$b'+q)>=0, inline:s.indexOf('data:image')>=0};})()", '刷新后存档');
    /* 关页时若还有图片在写盘，兜底会退回内联式：一张照片就是几 MB，几张就把
       localStorage 配额（每个 origin 约 5 MB）顶穿，setitem 抛错、那一次改动整个丢掉。
       不查 inline 标志是因为形状/素材的小 SVG 本来就该内联，看体积才是重点。 */
    record('刷新后存档仍是引用式', flushed.ref === true, (flushed.len / 1024).toFixed(1) + ' KB · 含引用=' + flushed.ref);
    record('存档体积没被图片撑大', flushed.len < 100 * 1024, (flushed.len / 1024).toFixed(1) + ' KB');
    record('刷新后图片还是那张图', await evalIn(cdp,
      "(function(){var im=document.querySelector('#el-layer img');return !!(im && im.naturalWidth > 0);})()"), 'naturalWidth 检查');

    /* --- 7. 撤销：真按 Ctrl+Z --- */
    console.log('\n[7] 撤销');
    await evalIn(cdp, `document.getElementById('tool-rect').click();`, '再插一个');
    await waitFor(cdp, 'PS.state.elements.length === 4', 8000, '插入第 4 个');
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: 2
    });
    await waitFor(cdp, 'PS.state.elements.length === 3', 8000, '撤销生效');
    const undo = await evalIn(cdp, `(function(){
      var im = PS.state.elements.filter(function(x){return x.type==='image';})[0];
      return { els: PS.state.elements.length, srcLen: im.src.length, dom: document.querySelectorAll('#el-layer .el').length };
    })()`, '撤销后');
    record('Ctrl+Z 撤掉刚插的元素', undo.els === 3 && undo.dom === 3, 'DOM ' + undo.dom + ' 个');
    record('撤销没有把照片抹空', undo.srcLen === img.srcLen);

    /* --- 8. 导出：把 DOM 栅格化成 PNG --- */
    console.log('\n[8] 导出 PNG');
    /* 不动画布尺寸：元素都按原画布居中，改小画布等于把它们全挪到画外，白图是真因不是 bug */
    const shot = await evalNow(cdp, `PS.exporter.png(1).then(function(url){
      if (!url) return { ok: false, why: 'png() 返回空' };
      return new Promise(function (r) {
        var im = new Image();
        im.onload = function () {
          var c = document.createElement('canvas');
          c.width = im.naturalWidth; c.height = im.naturalHeight;
          var g = c.getContext('2d'); g.drawImage(im, 0, 0);
          var d = g.getImageData(0, 0, c.width, c.height).data;
          var colors = {}, plain = 0;
          for (var i = 0; i < d.length; i += 4 * 7) {
            var k = d[i] + ',' + d[i + 1] + ',' + d[i + 2];
            colors[k] = 1;
            if (k === '255,255,255') plain += 1;
          }
          r({ ok: true, kb: Math.round(url.length / 1024), w: c.width, h: c.height,
            sampled: Math.round(d.length / (4 * 7)), uniqColors: Object.keys(colors).length,
            whiteShare: Math.round(plain / (d.length / (4 * 7)) * 100) });
        };
        im.onerror = function () { r({ ok: false, why: '导出的 dataURL 自己加载不了' }); };
        im.src = url;
      });
    })`, '导出');
    /* 阈值不是随手写的：噪声照片进得了导出图，取样里就该有上百种颜色；
       只有矩形+文字的照片会是寥寥几种平色，等于照片没被栅格化进去 */
    record('导出得到非空 PNG', shot.ok === true && shot.uniqColors > 40 && shot.whiteShare < 90,
      shot.ok ? (shot.kb + ' KB · ' + shot.w + '×' + shot.h + ' · 取样 ' + shot.sampled +
        ' 点里 ' + shot.uniqColors + ' 种颜色 · 白底 ' + shot.whiteShare + '%') : shot.why);

    /* 用户拿到的是磁盘上的文件，不只是页面里的 dataURL */
    let downloaded = null;
    const dlDeadline = Date.now() + 8000;
    while (Date.now() < dlDeadline && !downloaded) {
      downloaded = fs.readdirSync(work).find((f) => /^poster-.*\.png$/.test(f));
      if (!downloaded) await sleep(200);
    }
    const dlKb = downloaded ? Math.round(fs.statSync(path.join(work, downloaded)).size / 1024) : 0;
    record('导出文件落到磁盘', !!downloaded && dlKb > 100, (downloaded || '没有文件') + ' ' + dlKb + ' KB');

    /* --- 9. 图片池打不开：无痕模式 / 浏览器拦本地存储的那一次会话 ---
       这条流程丢图最狠：引用读不出来 → 画布空白 → 自动保存把引用写成空串 →
       下次连自愈的线索都没了。两头都要钉住：存档不许退化，用户要看得见原因。 */
    console.log('\n[9] 图片池打不开的一次会话');
    const { targetId: blockedId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    await attach(blockedId);
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source:
      "Object.defineProperty(window,'indexedDB',{configurable:true,get:function(){" +
      "throw new DOMException('blocked','SecurityError');}});" });
    await cdp.send('Page.navigate', { url: base });
    /* 就绪判据不能要 durable：这页的池子就是打不开的 */
    await waitFor(cdp, "(function(){var b=document.getElementById('insp-body');" +
      "return !!(window.PS && PS.state && PS.state.elements.length === 3 && b && b.children.length);})()",
      20000, '池子不可用时启动');
    const blocked = await evalIn(cdp, `(function(){
      var e = PS.state.elements.filter(function(x){return x.type==='image';})[0];
      var im = document.querySelector('#el-layer img');
      var h = document.getElementById('hud');
      return { durable: PS.blobs.stats().durable, srcLen: (e.src || '').length, srcId: e.srcId || null,
        natural: im ? im.naturalWidth : -1, hud: h && !h.hidden ? h.textContent : '' };
    })()`, '池子不可用时');
    record('这页确实读不到图片池', blocked.durable === false && blocked.srcLen === 0,
      'durable=' + blocked.durable + ' · src ' + blocked.srcLen + ' 字符');
    record('空图不是静默的，界面说清了原因', blocked.hud.indexOf('没显示出来') >= 0, '「' + blocked.hud + '」');
    record('没解析出来的图仍带 srcId', blocked.srcId === img.srcId, 'srcId=' + blocked.srcId);

    await evalIn(cdp, `document.getElementById('tool-rect').click();`, '池子不可用时插一个');
    await waitFor(cdp, 'PS.state.elements.length === 4', 15000, '自动保存生效');
    await sleep(900);
    const degraded = await evalIn(cdp, "(function(){var q=String.fromCharCode(34);var s=localStorage.getItem(PS.STORAGE_KEY)||'';" +
      "return {len:s.length, ref:s.indexOf(q+'$b'+q)>=0};})()", '退化检查');
    record('自动保存没把引用写成空串', degraded.ref === true,
      (degraded.len / 1024).toFixed(1) + ' KB · 含引用=' + degraded.ref);

    /* --- 10. 换回普通窗口：引用还在，图应当自己回来 --- */
    console.log('\n[10] 池子恢复后再开一次');
    const { targetId: backId } = await cdp.send('Target.createTarget', { url: base });
    await attach(backId);
    await waitFor(cdp, BOOT_READY, 20000, '恢复后启动');
    await waitFor(cdp, "(function(){var im=document.querySelector('#el-layer img');" +
      "return !!(im && im.naturalWidth > 0);})()", 15000, '引用自愈');
    const recovered = await evalIn(cdp, `(function(){
      var e = PS.state.elements.filter(function(x){return x.type==='image';})[0];
      var im = document.querySelector('#el-layer img');
      return { srcLen: (e.src || '').length, natural: im ? im.naturalWidth : -1 };
    })()`, '恢复后');
    record('图片池恢复后图自己回来了', recovered.srcLen === img.srcLen && recovered.natural > 0,
      recovered.srcLen + ' 字符 · naturalWidth=' + recovered.natural);

    /* --- 12. 两个标签页同时开着：谁都不许被静默覆盖 ---
       实测过的事故：B 里存好的三条编辑，只因为切回 A 又把标签页切走，
       A（什么都没改）就把自己开机时那份旧内容整包写回主存档，B 的改动没了，界面一句提示都没有。
       现在写之前先比指纹：磁盘在本页开机后动过、又不是本页写的 → 这次改动转到本页专属副本。
       谁赢取决于两次可见性事件和脚本加载的先后，断言因此盯「不变量」而不是固定归属：
       主存档必须是某一个标签页的完整版本，另一个版本必须完整躺在它自己的副本里。 */
    console.log('\n[12] 两个标签页抢同一份存档');
    /* 顺序在这一步是结论的一部分，不是随手排的：
       1) 先找个空白页当司机，把前 11 个阶段攒下的标签页全关掉（它们都还会在可见性事件里写主存档）；
       2) 等它们写完、指纹稳定，再开 A —— A 开机读的指纹才是「最后一次写」那枚；
       3) 开 A 之后先用空白页把 A 挤成隐藏，让 A 的关页式落盘先发生，再开 B。
          少了这一步，B 读到的指纹可能是 A 隐藏前那枚，B 的首次写会被判成冲突，这一阶段就会时红时绿。 */
    async function newTab(url) {
      const prev = cdp;
      const { targetId } = await prev.send('Target.createTarget', { url: url });
      await attach(targetId);
      prev.close();
      return targetId;
    }
    /* 换标签页做操作：先 activate 让它到前台（真实的覆盖就是这么发生的），
       再重新接一条会话——activateTarget 不会把已有会话挪到那个标签页。 */
    async function focus(targetId) {
      const prev = cdp;
      await prev.send('Target.activateTarget', { targetId: targetId });
      await attach(targetId);
      prev.close();
      await sleep(300);
    }

    const driver = await newTab('about:blank');
    const { targetInfos } = await cdp.send('Target.getTargets');
    for (const t of targetInfos) {
      if (t.type === 'page' && /index\.html/.test(t.url)) {
        try { await cdp.send('Target.closeTarget', { targetId: t.targetId }); } catch (e) {}
      }
    }
    await sleep(900);                        /* 它们临死各写一次，等写稳 */

    const tabA = await newTab(base);
    await waitFor(cdp, BOOT_READY, 20000, '标签页 A');
    const n0 = await evalIn(cdp, 'PS.state.elements.length', 'A 基线');

    const thief = await newTab('about:blank');
    await sleep(900);                        /* A 被挤成隐藏，关页式落盘已经写完 */
    const tabB = await newTab(base);
    await waitFor(cdp, BOOT_READY, 20000, '标签页 B');
    await cdp.send('Target.closeTarget', { targetId: thief }).catch(() => {});
    await cdp.send('Target.closeTarget', { targetId: driver }).catch(() => {});
    await sleep(400);

    await focus(tabB);
    await evalIn(cdp, `for (var i = 0; i < 3; i++) document.getElementById('tool-rect').click();`, 'B 插 3 个');
    await waitFor(cdp, 'PS.state.elements.length === ' + (n0 + 3), 20000, 'B 插入生效');
    await sleep(1500);                       /* 等自动保存（隐藏页的定时器会被对齐到 1 秒） */
    const nB = await evalIn(cdp, 'PS.state.elements.length', 'B 元素数');
    const indB = await evalIn(cdp, "document.getElementById('save-indicator').textContent", 'B 状态条');
    const markB = await evalIn(cdp, 'localStorage.getItem(PS.WRITE_MARK) || ""', 'B 落盘后的指纹');
    await focus(tabA);                       /* A 到前台 → B 转隐藏，B 会做一次关页式落盘 */
    await evalIn(cdp, `for (var i = 0; i < 2; i++) document.getElementById('tool-rect').click();`, 'A 插 2 个');
    await waitFor(cdp, 'PS.state.elements.length === ' + (n0 + 2), 20000, 'A 插入生效');
    await sleep(1500);
    const nA = await evalIn(cdp, 'PS.state.elements.length', 'A 元素数');
    const indA = await evalIn(cdp, "document.getElementById('save-indicator').textContent", 'A 状态条');
    /* 指纹是 <tabId>:<序号>，序号每写一次都变，所以比归属只能比前半段 */
    const markA = await evalIn(cdp, 'localStorage.getItem(PS.WRITE_MARK) || ""', 'A 写之后的指纹');

    const disk = await evalIn(cdp, `(function(){
      var out = { main: null, mainMark: localStorage.getItem(PS.WRITE_MARK), copies: {} };
      try { out.main = JSON.parse(localStorage.getItem(PS.STORAGE_KEY)).elements.length; } catch (e) {}
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(PS.CONFLICT_PREFIX) === 0) {
          try { out.copies[k] = JSON.parse(localStorage.getItem(k)).elements.length; } catch (e) { out.copies[k] = '坏存档'; }
        }
      }
      return out;
    })()`, '磁盘上的存档与副本');
    const copyVals = Object.keys(disk.copies).map((k) => disk.copies[k]);
    record('主存档没被后台标签页退回旧版本', disk.main === nA || disk.main === nB,
      '主存档 ' + disk.main + ' 个元素（A ' + nA + ' / B ' + nB + ' / 旧基线 ' + n0 + '）');
    record('两版内容都在磁盘上，一个都没蒸发',
      copyVals.length >= 1 && (disk.main === nA ? copyVals.indexOf(nB) >= 0 : copyVals.indexOf(nA) >= 0),
      '主存档 ' + disk.main + ' · 副本 ' + JSON.stringify(disk.copies));
    /* 指纹比的是「谁的页」：后缀序号每写一次都变，所以只比 tabId 那一段。
       A 若真把主存档覆盖了，磁盘上留的就会是 A 的 tabId。 */
    record('后写那一页没能把主存档的归属换走',
      /^t/.test(markA.split(':')[0]) && markA.split(':')[0] === markB.split(':')[0],
      'B 落盘后 ' + markB + ' · A 写过后 ' + markA + '（前半段换了主人就是覆盖）');
    /* 被挤到副本的那一页必须说清楚为什么（静默改写会让用户以为改动已经保存了） */
    const loserInd = disk.main === nA ? indB : indA;
    const loserName = disk.main === nA ? 'B' : 'A';
    record(loserName + ' 那一页的状态条给了冲突说法',
      loserInd.indexOf('副本') >= 0, '「' + loserInd + '」');
    record('写过的页面留下指纹', typeof disk.mainMark === 'string' && /^t/.test(disk.mainMark), 'mark=' + disk.mainMark);

    /* 冷开第三个标签页：它读到的必须是磁盘上那一版的完整内容（图也得回来） */
    const tabC = (await cdp.send('Target.createTarget', { url: base })).targetId;
    await attach(tabC);
    await waitFor(cdp, BOOT_READY, 20000, '标签页 C');
    const coldC = await evalIn(cdp, `(function(){
      var im = document.querySelector('#el-layer img');
      return { els: PS.state.elements.length, lost: PS.lostImages(),
        natural: im ? im.naturalWidth : -1 };
    })()`, 'C 冷开');
    record('重开读到的是完整那一版，图也在', coldC.els === disk.main && coldC.lost === 0 && coldC.natural > 0,
      '元素 ' + coldC.els + ' · 缺图 ' + coldC.lost + ' · naturalWidth=' + coldC.natural);
    await focus(tabB);
    const stillB = await evalIn(cdp, 'PS.state.elements.length', 'B 内容没被回滚');
    record('前台那一页内存里的内容没被对方改动回滚', stillB === nB, 'B ' + stillB + ' 个（应为 ' + nB + '）');

    /* 出路：冲突那页做「新建 / 打开存档」这种明确换整包内容的动作时必须能重新拿回主存档，
       而且自己那份副本要跟着清掉——留着不光占容量，图片池回收还会把里面的引用当成还有人用 */
    await focus(tabA);
    const took = await evalIn(cdp, `(function(){
      /* 摘掉修复跑对照时要让它红，不是把整个冒烟炸掉 */
      if (typeof PS.claimAndSave !== 'function') return { missing: true };
      PS.claimAndSave();
      return { main: JSON.parse(localStorage.getItem(PS.STORAGE_KEY)).elements.length,
        mark: localStorage.getItem(PS.WRITE_MARK), tab: PS.tabId(),
        ownCopy: !!localStorage.getItem(PS.CONFLICT_PREFIX + PS.tabId()),
        ind: document.getElementById('save-indicator').textContent };
    })()`, 'A 接管主存档');
    record('冲突那页能显式接管主存档，副本同时清掉',
      !took.missing && took.main === nA && String(took.mark || '').indexOf(took.tab + ':') === 0 &&
      took.ownCopy === false && took.ind === '',
      took.missing ? '没有 PS.claimAndSave（接管路径不存在）'
        : ('主存档 ' + took.main + ' 个 · 指纹 ' + took.mark + ' · 副本还在=' + took.ownCopy +
          ' · 状态条「' + took.ind + '」'));

    /* --- 13. 文字编辑：一次撤销不该吃掉没提交的内容 --- */
    if (want('13')) {
        await scene();
        console.log('\n[13] 文字编辑：局部样式、撤销粒度与编辑态收尾');
        const opened = await evalIn(cdp, SETUP + "('海报标题')", '双击进编辑');
        record('双击文字进入就地编辑', opened.editing === true && opened.ce === 'true', JSON.stringify(opened));

        await evalIn(cdp, `S13(0, 2)`, '选前两字');
        await evalIn(cdp, `C13('text-color', '#ff8800', true)`, '局部改色');
        const segs1 = await evalIn(cdp, `G13()`, '选区分段');
        record('面板颜色只作用于选区', segs1.length === 2 &&
          /rgb\(255, 136, 0\)/.test(segs1[0]) && /^rgb\(51, 51, 51\)/.test(segs1[1]), JSON.stringify(segs1));

        await evalIn(cdp, `P13(4)`, '清选区');
        await evalIn(cdp, `C13('text-size', 60, true)`, '整框改字号');
        await evalIn(cdp, `document.getElementById('btn-undo').click()`, '撤销一步');
        await sleep(350);
        const keepColor = await evalIn(cdp, `(function(){var e = PS.state.elements[0];
      return { size: e.style.size, segs: G13(), editing: PS.text.editingId() };})()`, '撤销后');
        /* 这一条是第 12 档的主钉子：撤销粒度错了，用户看到的就是「撤销把我的配色吃了」 */
        record('撤销整框字号没吃掉刚做的局部颜色',
          keepColor.size === 36 && /rgb\(255, 136, 0\)/.test(keepColor.segs[0] || ''),
          '字号 ' + keepColor.size + ' · 分段 ' + JSON.stringify(keepColor.segs));

        await evalIn(cdp, SETUP + "('原句')", '重新进编辑');
        try { await cdp.send('Input.insertText', { text: '新加的半句话' }); } catch (e) { /* 记在下面那条 */ }
        await sleep(200);
        await evalIn(cdp, `C13('text-size', 44, true)`, '整框改字号');
        await evalIn(cdp, `document.getElementById('btn-undo').click()`, '撤销字号');
        await sleep(350);
        const keepTyped = await evalIn(cdp, `(function(){var n = document.querySelector('.el-text');
      return { dom: n ? n.textContent : null, model: PS.state.elements[0].html };})()`, '撤销后');
        record('撤销整框字号没吃掉刚打的字',
          !!keepTyped.dom && keepTyped.dom.indexOf('新加的半句话') >= 0 &&
          keepTyped.model.indexOf('新加的半句话') >= 0, JSON.stringify(keepTyped));

        await evalIn(cdp, SETUP + "('整段撤销靶子')", '再进编辑一次');
        try { await cdp.send('Input.insertText', { text: '甲乙丙' }); } catch (e) {}
        await sleep(200);
        await evalIn(cdp, `(function(){PS.text.end();return true;})()`, '结束编辑');
        await sleep(200);
        await evalIn(cdp, `document.getElementById('btn-undo').click()`, '撤销整段');
        await sleep(350);
        const oneStep = await evalIn(cdp, `(function(){var n = document.querySelector('.el-text');
      return { 画布: n ? n.textContent : null, 模型: PS.state.elements[0].html };})()`, '撤销后');
        record('一整段输入在历史里算一步（撤销一次全退回，不是撤不掉）',
          oneStep.画布 === '整段撤销靶子' && oneStep.模型 === '整段撤销靶子', JSON.stringify(oneStep));

        /* 粘贴是文字功能里唯一「外来 HTML 直接进 DOM」的入口，清洗不能松 */
        const pasted = await evalIn(cdp, `(function(){
      if (PS.text.end) PS.text.end();
      PS.newState(); PS.view.renderAll();
      PS.add(PS.makeText({ html: '粘贴靶子', x: 100, y: 100, w: 500 }));
      PS.view.renderAll();
      var n = document.querySelector('.el-text');
      n.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      var node = PS.view.nodeOf(PS.text.editingId());
      if (!node) return { why: '没进编辑态' };
      var dt = new DataTransfer();
      dt.setData('text/html', '<div style="color:#FF0000">红字</div>' +
        '<script>window.__pwned = 1<\\/script>' +
        '<img src="nope.png" onerror="window.__pwned = 2">');
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return { html: node.innerHTML, pwned: window.__pwned || null,
        tags: Array.prototype.map.call(node.querySelectorAll('*'), function (e) { return e.tagName.toLowerCase(); }).join(',') };
    })()`, '粘贴脏 HTML');
        record('粘贴进来的脚本与图片被剪掉、且没执行',
          pasted.pwned === null && !/script|img/.test(pasted.tags || '') && /红字/.test(pasted.html || ''),
          JSON.stringify(pasted));

        /* 编辑态点「新建」：editId 挂在正要被清掉的元素上时，全局快捷键会全灭 */
        await evalIn(cdp, SETUP + "('要被新建清掉的句子')", '进编辑后准备新建');
        await evalIn(cdp, `document.getElementById('btn-new').click()`, '点新建');
        await sleep(350);
        const orphan = await evalIn(cdp, `(function(){return { editing: PS.text.editingId(),
      els: PS.state.elements.length, ce: document.querySelectorAll('[contenteditable]').length };})()`, '新建后');
        record('新建不留无主编辑态', orphan.editing === null && orphan.els === 0 && orphan.ce === 0,
          JSON.stringify(orphan));
        await evalIn(cdp, `document.getElementById('tool-rect').click()`, '插一个矩形');
        await sleep(150);
        const nBefore = await evalIn(cdp, `PS.state.elements.length`, '矩形数');
        await evalIn(cdp, `PS.selectSingle(PS.state.elements[PS.state.elements.length - 1].id)`, '选中矩形');
        for (const type of ['rawKeyDown', 'keyUp']) {
          await cdp.send('Input.dispatchKeyEvent', { type: type, key: 'Delete', code: 'Delete',
            windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 });
        }
        await sleep(300);
        const nAfter = await evalIn(cdp, `PS.state.elements.length`, '按 Delete 之后');
        record('Delete 快捷键没被编辑态吞掉', nAfter === nBefore - 1,
          nBefore + ' 个元素 → 按 Delete → ' + nAfter + ' 个');

        /* --- 13-R. 同一件事用真实鼠标键盘再做一遍（合成事件测不到失焦折叠选区） ---
           用户实报的两个现象：① 点右侧字号框，刚选中的高亮没了；② 想改选中的那段，
           结果没选中的段变了。两个都只在真焦点转移 + 真逐字符输入时才现形。 */
    }

    if (want('13-R')) {
        await scene();
        console.log('\n[13-R] 真鼠标真键盘：点面板改字号，只该改选中的那段');
        await evalIn(cdp, SETUP + "('海报标题文字内容')", '重建场景');
        const seg24 = await evalIn(cdp, CHAR_ENDPOINTS + '(2, 4)', '量「标题」端点');
        await realDrag(cdp, seg24.from, seg24.to);
        await sleep(150);
        const dragged = await evalIn(cdp, `String(getSelection())`, '拖出的选区');
        record('真鼠标能在编辑区拖出选区', dragged === '标题', '拖到「' + dragged + '」');

        const 拖选时 = await evalIn(cdp, `(function () {
      var h = document.getElementById('sel-echo');
      return { 回声块: h ? h.children.length : 0, 焦点: document.activeElement.tagName,
        原生选区: String(getSelection()) };
    })()`, '拖选时的回声层');
        record('焦点在编辑区时不画回声（原生高亮还在）', 拖选时.回声块 === 0 && 拖选时.原生选区 === '标题',
          JSON.stringify(拖选时));

        const boxPt = await evalIn(cdp, BOX_CENTER + "('text-size')", '字号框中心');
        await realClick(cdp, boxPt.x, boxPt.y);
        await sleep(150);
        const 回声 = await evalIn(cdp, ECHO_MATCH + "('标题')", '回声核对');
        record('点进字号框后目标段有可见回声，且与文字矩形贴合（问题1）',
          回声.回声块 >= 1 && 回声.偏差 <= 1.5, JSON.stringify(回声));
        await typeSize(cdp, boxPt, 80);
        const one = await evalIn(cdp, TEXT_SEGMENTS + '()', '提交 80 之后');
        const 只选中段变 = one.分段.length === 3 &&
          one.分段.every(function (s) { return s.size === (s.t === '标题' ? '80px' : '36px'); });
        record('改选中那段的字号，未选中的段一字不动（问题2）', 只选中段变,
          JSON.stringify(one.分段) + ' · 整框 ' + one.整框 + ' · ' + one.html);
        record('提交后选区高亮回到编辑区，用户看得见改的是哪段（问题1）',
          one.高亮 === '标题' && one.焦点 === 'DIV', '高亮「' + one.高亮 + '」· 焦点 ' + one.焦点);
        const 提交后 = await evalIn(cdp, `(function () {
      var h = document.getElementById('sel-echo');
      return { 回声块: h ? h.children.length : 0, 焦点: document.activeElement.tagName };
    })()`, '提交后的回声层');
        record('提交后回声收掉，不跟原生高亮叠两层', 提交后.回声块 === 0 && 提交后.焦点 === 'DIV',
          JSON.stringify(提交后));
        record('逐字符的中间值没刷进 DOM（无 8px 以下的字号）',
          !/font-size:\s*[0-7]px/.test(one.html), one.html);

        /* 不清空直接敲：聚焦时该全选，敲进去的就是替换值。
           少了这道全选，在「80」后面敲 52 会拼成 8052，被上限夹成 400 打上去（实测过） */
        await realClick(cdp, boxPt.x, boxPt.y);
        await sleep(150);
        for (const d of '52') await realKey(cdp, d, 'Digit' + d, 48 + Number(d), d);
        await realKey(cdp, 'Enter', 'Enter', 13);
        await sleep(300);
        const 直接敲 = await evalIn(cdp, TEXT_SEGMENTS + '()', '直接敲 52 之后');
        record('聚焦即全选：不清空直接敲出的就是替换值，不拼成 400',
          直接敲.分段.length === 3 && 直接敲.分段.every(function (s) {
            return s.size === (s.t === '标题' ? '52px' : '36px'); }),
          JSON.stringify(直接敲.分段) + ' · 框里 ' + 直接敲.整框);

        /* 连续多轮调整：模式不能在第二轮悄悄漂成整框（这是问题2 的第二次触发） */
        const seen = [];
        for (const v of [48, 20, 64]) {
          await realClick(cdp, boxPt.x, boxPt.y);
          await sleep(120);
          seen.push(v + ':框里 ' + await evalIn(cdp,
            `document.querySelector('[data-role=\"text-size\"]').value`, '框里的值'));
          await typeSize(cdp, boxPt, v);
        }
        /* 每一轮进框时看到的都该是上一轮提交的值。面板同步若覆盖正在输入的框，
           这里就会出现 36 / 360 这类残留值（真实用户表现为「刚打的数字自己变回去」） */
        const 同步跟上 = seen.map(function (l) { return l.split('框里 ')[1]; }).join(',') === '52,48,20';
        record('下一轮进框时框里显示的就是上轮提交的值（同步不覆盖正在输入的框）',
          同步跟上, seen.join(' → '));
        const many = await evalIn(cdp, TEXT_SEGMENTS + '()', '连改三次之后');
        record('连改三次仍只作用于最初选中的那段，且最后一值胜出',
          many.分段.length === 3 &&
          many.分段.every(function (s) { return s.size === (s.t === '标题' ? '64px' : '36px'); }),
          JSON.stringify(many.分段) + ' · 整框 ' + many.整框 + ' · ' + seen.join(' → '));
        const spanCount = await evalIn(cdp,
          `PS.view.nodeOf(PS.text.editingId()).querySelectorAll('span').length`, '包装层数');
        record('连续局部调整不累积嵌套包装', spanCount === 1, spanCount + ' 枚 span · ' + many.html);
        record('三轮下来整框字号没被顺带改掉', many.整框 === 36, '整框 ' + many.整框 + 'px');
        /* 旋转的元素：回声层是「未旋转量一次 + 绕元素中心转回去」，这一步盯住那个换算 */
        await evalIn(cdp, `(function () {
      PS.byId(PS.text.editingId()).rotation = 30;
      PS.view.updateEl(PS.text.editingId());
      return true;
    })()`, '旋转 30°');
        await sleep(150);
        const boxR = await evalIn(cdp, BOX_CENTER + "('text-size')", '字号框中心(旋转后)');
        await realClick(cdp, boxR.x, boxR.y);
        await sleep(150);
        const 旋转回声 = await evalIn(cdp, ECHO_MATCH + "('标题')", '回声核对(旋转)');
        record('元素旋转 30° 后回声仍贴在那段文字上',
          旋转回声.回声块 >= 1 && 旋转回声.偏差 <= 1.5, JSON.stringify(旋转回声));

        /* 字体下拉是同一类毛病的第三个实例：点开下拉会让编辑区失焦、选区折叠，
           旧写法于是把字体打到整框。原生弹层 CDP 点不到，所以真鼠标只负责制造
           那次失焦，选中项用 change 事件驱动（要测的是目标段，不是弹层）。 */
        await evalIn(cdp, `(function () {
      PS.byId(PS.text.editingId()).rotation = 0;
      PS.view.updateEl(PS.text.editingId());
      return true;
    })()`, '旋回转 0°');
        await sleep(150);
        const fontPt = await evalIn(cdp, BOX_CENTER + "('text-font')", '字体框中心');
        await realClick(cdp, fontPt.x, fontPt.y);
        await sleep(150);
        const 字体回声 = await evalIn(cdp, ECHO_MATCH + "('标题')", '回声核对(字体)');
        record('点字体下拉后目标段仍有可见回声（失焦没把选区挤没）',
          字体回声.回声块 >= 1 && 字体回声.偏差 <= 1.5, JSON.stringify(字体回声));
        await evalIn(cdp, `(function () {
      var s = document.querySelector('[data-role="text-font"] select');
      s.value = 'Microsoft YaHei';
      s.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`, '选雅黑');
        await sleep(250);
        const 字体后 = await evalIn(cdp, TEXT_SEGMENTS + '()', '换字体之后');
        const 只选中段换字体 = 字体后.分段.length === 3 && 字体后.分段.every(function (s) {
          return s.font.indexOf('"' + (s.t === '标题' ? 'Microsoft YaHei' : 'PingFang SC') + '"') === 0;
        });
        record('改选中那段的字体，未选中的段一字不动', 只选中段换字体,
          JSON.stringify(字体后.分段.map(function (s) { return s.t + '→' + s.font; })));
        record('整框字体没被顺带改掉', 字体后.整框字体 === 'PingFang SC', '整框 ' + 字体后.整框字体);
        /* 下拉显示要跟选区走。只在改完后读一次不算数：面板没重建，读到的就是刚才
           自己写进去的那个值，测不出同步有没有生效——所以要把选区挪到别的段再看。 */
        const 挪开 = await evalIn(cdp, WORD_ENDPOINTS + "('文字内容')", '「文字内容」端点');
        await realDrag(cdp, 挪开.from, 挪开.to);
        await sleep(200);
        const 下拉未选中段 = await evalIn(cdp,
          `document.querySelector('[data-role="text-font"] select').value`, '选到未改动那段时');
        record('选区挪到未改动的段，下拉跟着显示该段的字体',
          下拉未选中段 === 'PingFang SC', '显示 ' + 下拉未选中段);
        const 挪回 = await evalIn(cdp, WORD_ENDPOINTS + "('标题')", '「标题」端点');
        await realDrag(cdp, 挪回.from, 挪回.to);
        await sleep(200);
        const 下拉显示 = await evalIn(cdp,
          `document.querySelector('[data-role="text-font"] select').value`, '选回改动那段时');
        record('选区回到改动过的那段，下拉显示它自己的字体（不是整框的）',
          下拉显示 === 'Microsoft YaHei', '显示 ' + 下拉显示);
        const 还在 = await evalIn(cdp, `String(getSelection())`, '改完字体后的选区');
        record('改完字体后选区还钉在那段上', 还在 === '标题', '高亮「' + 还在 + '」');

        /* 退出编辑：局部字体要落到模型那串 html 里，并且过得了白名单清洗。
           只在编辑态 DOM 里对，一存档就丢，等于给用户一个假象。 */
        const tid = await evalIn(cdp, `PS.text.editingId()`, '编辑中的元素 id');
        const 存盘后 = await evalIn(cdp, `(function (id) {
      PS.text.end();
      var node = PS.view.nodeOf(id);
      var segs = [], w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), x;
      while ((x = w.nextNode())) if (x.nodeValue) {
        var cs = getComputedStyle(x.parentElement || node);
        segs.push(x.nodeValue + '→' + cs.fontFamily.split(',')[0] + ' ' + cs.fontSize);
      }
      return { 分段: segs, 模型: PS.byId(id).html };
    })(` + JSON.stringify(tid) + ')', '退出编辑后');
        record('局部字体写进了模型，退出编辑后还在',
          存盘后.分段.join('|') === '海报→"PingFang SC" 36px|标题→"Microsoft YaHei" 64px|文字内容→"PingFang SC" 36px',
          JSON.stringify(存盘后));

        /* --- 13-E. 数字敲完按回车提交：这一次回车不能漏进编辑区，把刚选中的那段字吃掉 ---
           真键盘的 Enter 是带 text:'\r' 的（浏览器据此生成 keypress），CDP 不发 text 时不生成，
           于是「提交后焦点回到文字里 + 同一次按键的默认动作」这一类问题在原来的用例里看不见。 */
    }

    if (want('13-E')) {
        await scene();
        console.log('\n[13-E] 改完字号按回车，选中的那段字不能被吃掉');
        await evalIn(cdp, SETUP + "('海报标题文字内容')", '重建场景(回车)');
        const segE = await evalIn(cdp, CHAR_ENDPOINTS + '(2, 4)', '量「标题」端点(回车)');
        await realDrag(cdp, segE.from, segE.to);
        await sleep(150);
        const boxE = await evalIn(cdp, BOX_CENTER + "('text-size')", '字号框中心(回车)');
        await realClick(cdp, boxE.x, boxE.y);
        await sleep(150);
        for (const d of '52') await realKey(cdp, d, 'Digit' + d, 48 + Number(d), d);
        await realEnter(cdp);
        await sleep(300);
        const 一次回车 = await evalIn(cdp, ENTER_DUMP + '()', '一次回车后');
        record('回车提交字号：选中的那段字还在，也没被换成换行',
          一次回车.文本 === '海报标题文字内容' && !/<br|<div/i.test(一次回车.html),
          JSON.stringify(一次回车));
        /* 提交后焦点回到文字、选区还亮着（问题1 要的「看得见改的是哪段」）。这之后的第二下回车
           是用户自己在文字里按键，跟任何富文本编辑器一致：选中的那段被换行替掉。这条钉的是
           「面板不再偷按键」+「真编辑得撤销回来」，不是不许删。 */
        await realEnter(cdp);
        await sleep(300);
        const 两次回车 = await evalIn(cdp, ENTER_DUMP + '()', '在文字里再按一次回车');
        await evalIn(cdp, `PS.history.undo()`, '撤销那次换行');
        await sleep(300);
        const 撤后 = await evalIn(cdp, ENTER_DUMP + '()', '撤销换行后');
        record('焦点交回文字后，回车按正常编辑走（那一下换行撤销得回来）',
          两次回车.文本.indexOf('标题') < 0 && 撤后.文本 === '海报标题文字内容',
          JSON.stringify(两次回车) + ' → 撤销后 ' + JSON.stringify(撤后));

        /* 进框什么都没敲就回车（值没变 → 失焦不会发 change → 提交路径根本不走）：
           这一次回车同样不许漏进文字，目标段该由回声层继续标出来 */
        await evalIn(cdp, SETUP + "('海报标题文字内容')", '重建场景(空回车)');
        const segF = await evalIn(cdp, CHAR_ENDPOINTS + '(2, 4)', '量端点(空回车)');
        await realDrag(cdp, segF.from, segF.to);
        await sleep(150);
        const boxF = await evalIn(cdp, BOX_CENTER + "('text-size')", '字号框中心(空回车)');
        await realClick(cdp, boxF.x, boxF.y);
        await sleep(150);
        await realEnter(cdp);
        await sleep(300);
        const 空回车 = await evalIn(cdp, ENTER_DUMP + '()', '什么都没敲就回车');
        const 空回声 = await evalIn(cdp, `(function () {
      var h = document.getElementById('sel-echo');
      return h ? h.children.length : 0;
    })()`, '空回车后的回声');
        record('进框没改数字就按回车：字不能被删，目标段仍标得出来',
          空回车.文本 === '海报标题文字内容' && !/<br|<div/i.test(空回车.html) && 空回声 >= 1,
          JSON.stringify(空回车) + ' · 回声 ' + 空回声);
    }

    /* --- 14. 换项目要把就地编辑模式收干净，局部改色要按次算撤销 --- */

    if (want('14')) {
        await scene();
        console.log('\n[14] 换项目收尾与局部修改粒度');

        /* 打开存档：文字编辑中换整包内容（顶栏新建第 12 档已钉，这里补另一条路径） */
        await evalIn(cdp, SETUP + "('编辑中打开存档')", '进编辑');
        await sleep(150);
        await evalIn(cdp, `(function(){
      PS.archive.open(new File([JSON.stringify({ version: 1, canvas: PS.state.canvas,
        elements: [PS.makeText({ html: '存档第一层' }), PS.makeText({ html: '存档第二层' })] })],
        'probe.json', { type: 'application/json' }));
      return true;
    })()`, '打开存档');
        await waitFor(cdp, `PS.state.elements.length === 2`, 10000, '存档载入完成');
        await sleep(250);
        const afterOpen = await evalIn(cdp, `(function(){return { editing: PS.text.editingId(),
      ce: document.querySelectorAll('[contenteditable]').length, els: PS.state.elements.length };})()`, '打开存档后');
        record('打开存档不留无主编辑态',
          afterOpen.editing === null && afterOpen.ce === 0 && afterOpen.els === 2, JSON.stringify(afterOpen));
        const openDel = await deleteWorks('打开存档后');
        record('打开存档之后 Delete 快捷键没被吞掉', openDel.after === openDel.before - 1,
          openDel.before + ' 个 → Delete → ' + openDel.after + ' 个');

        /* 像素模式：状态记在图片元素上，新建/打开存档不收尾就一路吞着快捷键 */
        for (const path of ['新建', '打开存档']) {
          const imgId = await evalIn(cdp, IMG, '放一张图（' + path + '）');
          await waitFor(cdp, `(function(){var n = PS.view.nodeOf(${JSON.stringify(imgId)}), im = n && n.querySelector('img');` +
            `return !!(im && im.complete && im.naturalWidth);})()`, 10000, '图解码');
          await evalIn(cdp, `PS.pixel.begin(${JSON.stringify(imgId)})`, '进像素模式');
          await sleep(250);
          await evalIn(cdp, path === '新建'
            ? `document.getElementById('btn-new').click()`
            : `(function(){PS.archive.open(new File([JSON.stringify({ version: 1, canvas: PS.state.canvas,
            elements: [PS.makeText({ html: '存档第一层' }), PS.makeText({ html: '存档第二层' })] })],
            'probe.json', { type: 'application/json' }));return true;})()`, path);
          await waitFor(cdp, path === '新建' ? 'PS.state.elements.length === 0'
            : 'PS.state.elements.length === 2', 10000, path + '完成');
          await sleep(300);
          const left = await evalIn(cdp, `(function(){return { pixel: PS.pixel.isActive(),
        界面残留: document.querySelectorAll('.px-box,.px-mask,.px-cursor,.px-picker,.px-canvas,.px-srcmark').length };})()`, path + '后');
          record('像素模式中' + path + '：模式没残留、界面也没留下',
            left.pixel === false && left.界面残留 === 0, JSON.stringify(left));
          const pxDel = await deleteWorks('像素模式' + path + '后');
          record('像素模式中' + path + '：Delete 没被像素模式吞掉',
            pxDel.after === pxDel.before - 1, pxDel.before + ' 个 → Delete → ' + pxDel.after + ' 个');
        }

        for (const path of ['新建', '打开存档']) {
          const imgId = await evalIn(cdp, IMG, '放一张图（裁剪 ' + path + '）');
          await waitFor(cdp, `(function(){var n = PS.view.nodeOf(${JSON.stringify(imgId)}), im = n && n.querySelector('img');` +
            `return !!(im && im.complete && im.naturalWidth);})()`, 10000, '图解码');
          await evalIn(cdp, `PS.crop.begin(${JSON.stringify(imgId)})`, '进裁剪模式');
          await sleep(250);
          await evalIn(cdp, path === '新建'
            ? `document.getElementById('btn-new').click()`
            : `(function(){PS.archive.open(new File([JSON.stringify({ version: 1, canvas: PS.state.canvas,
            elements: [PS.makeText({ html: '存档第一层' }), PS.makeText({ html: '存档第二层' })] })],
            'probe.json', { type: 'application/json' }));return true;})()`, path);
          await waitFor(cdp, path === '新建' ? 'PS.state.elements.length === 0'
            : 'PS.state.elements.length === 2', 10000, path + '完成');
          await sleep(300);
          const left = await evalIn(cdp, `(function(){return { crop: PS.crop.isActive(),
        pixel: PS.pixel.isActive(), editing: PS.text.editingId() };})()`, '裁剪' + path + '后');
          record('裁剪中' + path + '：模式没残留',
            left.crop === false && left.pixel === false && left.editing === null, JSON.stringify(left));
          const crDel = await deleteWorks('裁剪' + path + '后');
          record('裁剪中' + path + '：Delete 没被裁剪模式吞掉',
            crDel.after === crDel.before - 1, crDel.before + ' 个 → Delete → ' + crDel.after + ' 个');
        }

        /* 撤销粒度：两次独立改色该两步；一次拖动（连发回调）该一步 */
        await evalIn(cdp, SETUP + "('粒度测试甲乙')", '进编辑');
        await evalIn(cdp, `S13(0, 2)`, '选前两字');
        await evalIn(cdp, `C13('text-color', '#ff8800', true)`, '局部橙');
        await evalIn(cdp, `S13(2, 4)`, '再选两字');
        await evalIn(cdp, `C13('text-color', '#00aa00', true)`, '局部绿');
        await evalIn(cdp, `PS.text.end()`, '结束编辑');
        await sleep(200);
        await evalIn(cdp, `document.getElementById('btn-undo').click()`, '撤销一次');
        await sleep(350);
        const twoOps = await evalIn(cdp, `(function(){return { segs: G13(), model: PS.state.elements[0].html };})()`, '撤销后');
        record('两次独立局部改色各算一步：撤销一次只退最近那次',
          /rgb\(255, 136, 0\)/.test((twoOps.segs[0] || '') + twoOps.model) &&
          !/rgb\(0, 170, 0\)|00aa00/i.test(twoOps.model), JSON.stringify(twoOps));

        await evalIn(cdp, SETUP + "('拖动连发测试')", '再进编辑');
        await evalIn(cdp, `S13(0, 2)`, '选前两字');
        for (const c of ['#ff0000', '#ee1111', '#dd2222', '#cc3333', '#bb4444']) {
          await evalIn(cdp, `C13('text-color', '${c}', false)`, '拖动中 ' + c);
        }
        await evalIn(cdp, `C13('text-color', '#bb4444', true)`, '松手');
        await sleep(150);
        const dragSteps = await evalIn(cdp, `(function(){PS.text.end();return PS.history.stats().undo;})()`, '步数');
        await evalIn(cdp, `document.getElementById('btn-undo').click()`, '撤销整次拖动');
        await sleep(350);
        const dragBack = await evalIn(cdp, `PS.state.elements[0].html`, '撤销后模型');
        record('一次拖动连发 5 个回调，在历史里只算一步',
          dragSteps === 1 && dragBack === '拖动连发测试', '步数 ' + dragSteps + ' · 撤销后「' + dragBack + '」');

        /* 结构卫生：反复改色留下的空壳会让存档里的 html 一路变长 */
        await evalIn(cdp, SETUP + "('空壳累积测试')", '进编辑测结构');
        const shells = [];
        for (let i = 0; i < 5; i++) {
          await evalIn(cdp, `S13(2, 6)`, '重选同一区');
          await evalIn(cdp, `C13('text-color', '#0a0${i}0b', true)`, '第 ' + (i + 1) + ' 次改色');
          shells.push(await evalIn(cdp, `(function(){var id = PS.text.editingId();
        return { span: PS.view.nodeOf(id).querySelectorAll('span').length,
          模型长度: (PS.byId(id).html || '').length };})()`, '结构'));
        }
        const lastShell = shells[shells.length - 1];
        record('同一区反复改色 5 次不留空壳（span 只剩 1 枚、模型里那串 html 不涨）',
          lastShell.span === 1 && lastShell.模型长度 < 200 &&
          shells[shells.length - 1].模型长度 <= shells[1].模型长度 + 20,
          shells.map((x) => x.span + '个/' + x.模型长度 + '字符').join(' → '));

        /* 「画布」那格是静态标记，不吃 renderInspector / state-reload 之外的重渲染：
           换掉整包 state 的两个入口（新建、打开存档）都得自己回刷，
           否则模型已经回默认值了，色板还挂着上一个项目的暗红 */
        const 画布格 = `(function(){var g=function(id){var e=document.getElementById(id);return e?e.value:null;};
      return { 色板:g('canvas-bg'), 宽:g('canvas-w'), 高:g('canvas-h'), 预设:g('canvas-preset'),
        模型:PS.state.canvas.background + ' ' + PS.state.canvas.width + '×' + PS.state.canvas.height };})()`;
        const 弄脏画布 = `(function(){var bg=document.getElementById('canvas-bg');
      bg.value='#8B4A4A'; bg.dispatchEvent(new Event('input',{bubbles:true}));
      bg.dispatchEvent(new Event('change',{bubbles:true}));
      var w=document.getElementById('canvas-w'); w.value='777';
      w.dispatchEvent(new Event('change',{bubbles:true})); return 1;})()`;
        for (const path of ['新建', '打开存档']) {
          const 期望 = path === '新建'
            ? { 色板: '#ffffff', 宽: '1000', 高: '1500', 预设: '1', 模型: '#FFFFFF 1000×1500' }
            : { 色板: '#123456', 宽: '800', 高: '1200', 预设: '0', 模型: '#123456 800×1200' };
          await evalIn(cdp, 弄脏画布, '把背景改成暗红、宽改成 777（' + path + '）');
          await sleep(250);
          const 脏 = await evalIn(cdp, 画布格, '弄脏之后');
          await evalIn(cdp, path === '新建'
            ? `document.getElementById('btn-new').click()`
            : `(function(){PS.archive.open(new File([JSON.stringify({ version: 1,
            canvas: { width: 800, height: 1200, background: '#123456' },
            elements: [PS.makeText({ html: '换项目回刷测试' })] })], 'probe.json',
            { type: 'application/json' })); return true;})()`, path);
          await waitFor(cdp, `PS.state.canvas.width === ${Number(期望.宽)}`, 10000, path + ' 换项目完成');
          await sleep(300);
          const 刷后 = await evalIn(cdp, 画布格, path + ' 之后');
          record(path + '之后「画布」格跟着新模型走，不是只剩上一个项目的色和尺寸',
            脏.色板 === '#8b4a4a' && 脏.宽 === '777' &&
            刷后.色板 === 期望.色板 && 刷后.宽 === 期望.宽 && 刷后.高 === 期望.高 &&
            刷后.预设 === 期望.预设 && 刷后.模型 === 期望.模型,
            JSON.stringify({ 脏: 脏.色板 + '/' + 脏.宽, 刷后: 刷后 }) );
        }
    }

    /* --- 15. 就地编辑进行中不许重建元素节点（面板按钮 / 层级 / 画布尺寸） --- */

    if (want('15')) {
        await scene();
        console.log('\n[15] 就地编辑 × 会重建节点的改动');
        const BAR = `(function(){var b = document.getElementById('insp-actions');` +
          `return !b.hidden && b.getClientRects().length > 0;})()`;
        const HIDDEN = `(function(){return [].slice.call(document.querySelectorAll('#el-layer .el'))` +
          `.filter(function(n){return n.style.visibility === 'hidden';}).length;})()`;

        /* 像素模式：面板顶部那排删除/复制/编组要收起来，而且就算被点到也不许动手。
           旧版会在这里把元素删掉：删除走 renderAll 重建节点，像素会话的盒子中不到新节点，
           焦点模式又把剩下的元素全藏起来 => 画布一片空白 + ⌘Z/Delete 全灭（实测过）。 */
        const px1 = await evalIn(cdp, IMG, '放图 1（模式孤儿）');
        await waitFor(cdp, `(function(){var n = PS.view.nodeOf(${JSON.stringify(px1)}), im = n && n.querySelector('img');` +
          `return !!(im && im.complete && im.naturalWidth);})()`, 10000, '图 1 解码');
        /* IMG 里带 newState（它要先清场），第二张只能直接加，否则等于把第一张又抹了 */
        await evalIn(cdp, `(function () {
      var c = document.createElement('canvas'); c.width = 200; c.height = 160;
      var g = c.getContext('2d'); g.fillStyle = '#aa6622'; g.fillRect(0, 0, 200, 160);
      var el = PS.makeImage({ src: c.toDataURL('image/png'), imgW: 200, imgH: 160, w: 200, h: 160, x: 300, y: 240 });
      PS.add(el); PS.view.renderAll(); PS.history.commit();
      return el.id;
    })()`, '放图 2（模式孤儿）');
        await waitFor(cdp, `PS.state.elements.length === 2`, 10000, '两张图上屏');
        await evalIn(cdp, `PS.select(${JSON.stringify(px1)}); PS.pixel.begin(${JSON.stringify(px1)})`, '进像素');
        await sleep(300);
        record('像素模式：面板顶部的删除/复制/编组收起来了',
          (await evalIn(cdp, BAR, '按钮条')) === false);
        /* 面板顺序（用户指定：换色排在笔刷之前）与「马赛克下换色整节隐藏」钉在一条断言里，
           有人把 appendChild 挪回去就会红 */
        const pxSecs = await evalIn(cdp, `(function () {
      return [].slice.call(document.querySelectorAll('#insp-body .insp-sec')).map(function (d) {
        var t = d.querySelector('.insp-sec-title');
        return (t ? t.textContent : '').replace(/[^一-龥]/g, '') +
          (d.style.display === 'none' ? '(隐)' : '');
      }).join(' → ');})()`, '面板顺序');
        record('像素面板顺序：工具 → 换色 → 笔刷（马赛克下换色整节隐藏）',
          /^工具 → 换色\(隐\) → 笔刷/.test(pxSecs), pxSecs);
        const pxKeep = await evalIn(cdp, `(function(){
      var before = PS.state.elements.length;
      document.getElementById('btn-insp-del').click();
      document.getElementById('btn-insp-dup').click();
      document.getElementById('btn-insp-group').click();
      return { before: before, after: PS.state.elements.length, pixel: PS.pixel.isActive(),
        藏起来的: document.querySelectorAll('#el-layer .el[style*="hidden"]').length };
    })()`, '硬点按钮之后');
        record('像素模式：按钮被硬点到也不会删/复制元素，模式还在',
          pxKeep.after === pxKeep.before && pxKeep.pixel === true, JSON.stringify(pxKeep));
        const pxShot = await evalIn(cdp, `PS.state.elements.length + '|' + (${HIDDEN})`, '焦点态');
        await evalIn(cdp, `PS.pixel.cancel()`, '退像素');
        await sleep(250);
        const barBack = await evalIn(cdp, BAR, '按钮条回来了吗');
        const pxDel = await deleteWorks('退出像素后');
        record('退出像素模式后：按钮条回来、Delete 快捷键照常生效（没有把功能锁死）',
          barBack === true && pxDel.after === pxDel.before - 1,
          '焦点态 ' + pxShot + ' · ' + pxDel.before + ' 个 → Delete → ' + pxDel.after + ' 个');

        /* 裁剪模式 + 改画布尺寸：裁剪没有焦点盒子，靠的是「原图藏起来」，
           节点一重建那层 hidden 就没了，原图和裁剪窗叠成两层影（旧版实测有）。 */
        const cr1 = await evalIn(cdp, IMG, '放图（裁剪尺寸）');
        await waitFor(cdp, `(function(){var n = PS.view.nodeOf(${JSON.stringify(cr1)}), im = n && n.querySelector('img');` +
          `return !!(im && im.complete && im.naturalWidth);})()`, 10000, '图解码');
        await evalIn(cdp, `PS.select(${JSON.stringify(cr1)}); PS.crop.begin(${JSON.stringify(cr1)})`, '进裁剪');
        await sleep(300);
        await evalIn(cdp, `(function(){var i = document.getElementById('canvas-w');i.value = '900';` +
          `i.dispatchEvent(new Event('change'));return 1;})()`, '改画布宽度');
        await sleep(450);
        const cropResize = await evalIn(cdp, `(function(){return { crop: PS.crop.isActive(),
      藏起来的: (${HIDDEN}), 裁剪窗: document.querySelectorAll('.crop-box').length,
      面板: !!document.querySelector('.crop-panel, #insp-body .crop-row') };})()`, '裁剪中改尺寸');
        record('裁剪中改画布尺寸：原图仍然藏着（不会两层影）、裁剪窗还在',
          cropResize.crop === true && cropResize.藏起来的 >= 1 && cropResize.裁剪窗 === 1,
          JSON.stringify(cropResize));
        await evalIn(cdp, `PS.crop.cancel()`, '退裁剪');
        await sleep(250);

        /* 文字编辑 + 面板「置顶」：置顶要重建节点，所以先把编辑收尾（内容写回模型），
           旧版留着 editId 挂在已销毁节点上，之后 ⌘Z 被编辑态吞掉。
           元素先摆好再进编辑 —— 编辑进行中用内部 API 加元素不是真实用户路径，
           而且它会让撤销的基线跨过这次插入，测出来的不是层级这条链。 */
        await evalIn(cdp, `(function(){
      if (PS.text.editingId()) PS.text.end();
      PS.newState(); PS.view.renderAll();
      PS.add(PS.makeText({ html: '下层', x: 100, y: 100, w: 400 }));
      PS.add(PS.makeText({ html: '上层', x: 100, y: 300, w: 400 }));
      PS.view.renderAll(); PS.history.reset();
      var n = document.querySelector('#el-layer .el-text');   /* 数组序自下而上：第一个就是下层 */
      n.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      return PS.text.editingId();
    })()`, '两个文字 + 进编辑');
        await sleep(250);
        const layerMove = await evalIn(cdp, `(function(){
      var id = PS.text.editingId();
      var btn = [].slice.call(document.querySelectorAll('#insp-body button'))
        .filter(function (b) { return b.textContent === '置顶'; })[0];
      if (!btn) return { err: '面板里没有置顶按钮' };
      PS.view.nodeOf(id).innerHTML = '改过的字';
      var order0 = PS.state.elements.map(function (e) { return e.id; }).join(',');
      btn.click();
      return { order0: order0, order1: PS.state.elements.map(function (e) { return e.id; }).join(','),
        editing: PS.text.editingId(), contenteditable: document.querySelectorAll('[contenteditable]').length,
        模型里: (PS.byId(id).html || '') };
    })()`, '编辑中点置顶');
        record('编辑中点「置顶」：先收尾编辑（内容写回模型），不留无主编辑态',
          !layerMove.err && layerMove.editing === null && layerMove.contenteditable === 0 &&
          /改过的字/.test(layerMove.模型里) && layerMove.order0 !== layerMove.order1,
          JSON.stringify(layerMove));
        for (const type of ['rawKeyDown', 'keyUp']) {
          await cdp.send('Input.dispatchKeyEvent', { type: type, key: 'z', code: 'KeyZ',
            windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: 2 });
        }
        await sleep(350);
        const layerUndo = await evalIn(cdp, `(function(){return { order: PS.state.elements.map(function (e) { return e.id; }).join(','),
      编辑态: PS.text.editingId(), dom: document.querySelectorAll('#el-layer .el').length };})()`, '撤销层级');
        record('编辑中点「置顶」之后 ⌘Z 还能撤销层级（快捷键没被编辑态吞掉）',
          layerUndo.order === layerMove.order0 && layerUndo.编辑态 === null && layerUndo.dom === 2,
          layerUndo.order + ' vs ' + layerMove.order0);

        /* 文字编辑 + 改画布尺寸：同一条规则（收尾而不是取消，用户刚打的字不能丢） */
        await evalIn(cdp, SETUP + "('改尺寸测试')", '再进编辑');
        await sleep(250);
        const sizeEdit = await evalIn(cdp, `(function(){
      var id = PS.text.editingId();
      PS.view.nodeOf(id).innerHTML = '尺寸改了字还在';
      var i = document.getElementById('canvas-h');
      i.value = '1600'; i.dispatchEvent(new Event('change'));
      return { id: id, 画布高: PS.state.canvas.height };
    })()`, '编辑中改画布高度');
        await sleep(450);
        const sizeAfter = await evalIn(cdp, `(function(){return { editing: PS.text.editingId(),
      contenteditable: document.querySelectorAll('[contenteditable]').length,
      模型里: (PS.byId(${JSON.stringify(sizeEdit.id)}) || {}).html,
      画布高: PS.state.canvas.height, dom: document.querySelectorAll('#el-layer .el').length };})()`, '改完尺寸');
        record('编辑中改画布尺寸：编辑收尾、刚打的字进了模型、节点没丢',
          sizeAfter.editing === null && sizeAfter.contenteditable === 0 &&
          /尺寸改了字还在/.test(String(sizeAfter.模型里)) && sizeAfter.画布高 === 1600 && sizeAfter.dom === 1,
          JSON.stringify(sizeAfter));
        const sizeDel = await deleteWorks('改尺寸之后');
        record('编辑中改过画布尺寸之后 Delete 快捷键没被吞掉',
          sizeDel.after === sizeDel.before - 1,
          sizeDel.before + ' 个 → Delete → ' + sizeDel.after + ' 个');
    }

    /* --- 16. 图片写盘失败：要能重试，而且要让用户看见 --- */

    if (want('16')) {
        await scene();
        console.log('\n[16] 图片写盘失败的重试与提示');
        /* 把 IndexedDB 的写事务改成「先回滚」，等用户补一笔改动再放开 ——
           模拟的就是配额抖一下 / 事务被回滚那一类环境退化（探针实测过这条路径会静默丢图） */
        await evalIn(cdp, `(function () {
      var orig = IDBObjectStore.prototype.put;
      window.__putCalls = 0;
      window.__allowPut = false;
      window.__origPut = orig;
      IDBObjectStore.prototype.put = function (rec) {
        window.__putCalls += 1;
        var r = orig.apply(this, arguments);
        /* 只对图片池下手：把别的库一起回滚会让 IDB 陷在「一直写不进去」的循环里，
           旧代码上实测能把整轮冒烟吊死（负向对照要能跑完才有意义） */
        if (!window.__allowPut && this.name === 'blobs') {
          var tx = this.transaction;
          setTimeout(function () { try { tx.abort(); } catch (e) {} }, 0);
        }
        return r;
      };
      return 1;
    })()`, '装写盘故障');
        /* 随机噪声图压不小，一定超过内联门槛，会走引用池 */
        const failId = await evalIn(cdp, `(function () {
      var c = document.createElement('canvas'); c.width = 300; c.height = 300;
      var g = c.getContext('2d'), d = g.createImageData(300, 300);
      for (var i = 0; i < d.data.length; i += 4) {
        d.data[i] = Math.random() * 255 | 0; d.data[i + 1] = Math.random() * 255 | 0;
        d.data[i + 2] = Math.random() * 255 | 0; d.data[i + 3] = 255;
      }
      g.putImageData(d, 0, 0);
      var el = PS.makeImage({ src: c.toDataURL('image/png'), imgW: 300, imgH: 300, w: 300, h: 300, x: 40, y: 60 });
      PS.add(el); PS.view.renderAll(); PS.history.commit();
      return el.srcId;
    })()`, '放一张噪声图');
        await sleep(1600);   /* 自动保存 400ms + 三次重试 */
        const failedOnce = await evalIn(cdp, `(function(){return {
      状态: document.getElementById('save-indicator').textContent,
      欠着: PS.blobs.failedIds(), durable: PS.blobs.durable(),
      存档是引用: localStorage.getItem(PS.STORAGE_KEY).indexOf('$b') >= 0 };})()`, '写失败之后');
        record('图片写盘被回滚：告警位亮出「没能存进本地」',
          /没能存进本地/.test(failedOnce.状态) && failedOnce.欠着.indexOf(failId) >= 0 &&
          failedOnce.durable === true && failedOnce.存档是引用 === true, failedOnce.状态);

        /* 环境恢复后必须补写上去：判重会把「内存里已经有这份字节」的图挡在门外，
           挡住的后果是存档里的 {"$b"} 永远指向空本体 */
        await evalIn(cdp, `(function () {
      window.__allowPut = true;
      document.getElementById('tool-rect').click();
      return 1;
    })()`, '补一笔改动');
        await sleep(1800);
        const idbBytes = await evalIn(cdp, `(function (id) {
      return new Promise(function (res) {
        /* 读不到也要给个结论：open 被卡住时这个 Promise 永远不 settle，
           awaitPromise 会把整轮冒烟吊死在这里（-3 = 直读本身超时） */
        var done = false, fin = function (v) { if (!done) { done = true; res(v); } };
        setTimeout(function () { fin(-3); }, 8000);
        var open = indexedDB.open('poster-studio', 1);
        open.onerror = function () { fin(-2); };
        open.onsuccess = function () {
          var q = open.result.transaction('blobs', 'readonly').objectStore('blobs').get(id);
          q.onsuccess = function () { fin(q.result ? q.result.data.length : 0); };
          q.onerror = function () { fin(-1); };
        };
      });
    })(${JSON.stringify(failId)})`, '直读 IndexedDB');
        const redoOk = await evalIn(cdp, `(function(){return {
      状态: document.getElementById('save-indicator').textContent, 欠着: PS.blobs.failedIds() };})()`, '补写之后');
        record('写失败的图在下一次保存时被补回 IndexedDB',
          idbBytes > 100000 && redoOk.欠着.indexOf(failId) < 0,
          '本体 ' + idbBytes + ' 字符 · 欠着 ' + JSON.stringify(redoOk.欠着));
        record('补写成功后告警位自动清空（平时顶栏不留字）',
          redoOk.状态 === '', redoOk.状态);
        await evalIn(cdp, `(function () {
      var o = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = window.__origPut || o;
      return 1;
    })()`, '撤掉写盘故障');
    }

    /* --- 17. 交互：点过的按钮不该偷走空格；缩放要钉住视点 --- */

    if (want('17')) {
        await scene();
        console.log('\n[17] 焦点与缩放锚定');
        await evalIn(cdp, `(function () {
      PS.state.elements.slice().forEach(function (e) { PS.remove(e.id); });
      PS.sel = null; PS.selIds = []; PS.view.renderAll(); PS.history.commit();
      return PS.state.elements.length;
    })()`, '清空画布');
        const c0 = await evalIn(cdp, `PS.state.elements.length`, '插入前');
        const rb = await evalIn(cdp, ctr('tool-rect'), '矩形按钮中心');
        await realClick(cdp, rb.x, rb.y);
        await sleep(120);
        const c1 = await evalIn(cdp, `(function () { return { n: PS.state.elements.length,
      焦点: document.activeElement.id || document.activeElement.tagName }; })()`, '点过插入按钮之后');
        record('真鼠标点「矩形」只插入一个，焦点已交还文档',
          c1.n === c0 + 1 && c1.焦点 !== 'tool-rect', `${c0}→${c1.n} 个 · 焦点 ${c1.焦点}`);
        await realKey(cdp, ' ', 'Space', 32, ' ');
        const c2 = await evalIn(cdp, `PS.state.elements.length`, '敲空格之后');
        record('插入之后敲空格不会凭空再多出一个元素', c2 === c1.n, `${c1.n} 个 → 空格 → ${c2} 个`);
        /* 反向对照：只该拦鼠标点出来的 click（detail>0），键盘那条路必须照旧能用 */
        await evalIn(cdp, `document.getElementById('tool-rect').focus()`, '键盘聚焦到按钮');
        await realKey(cdp, ' ', 'Space', 32, ' ');
        const c3 = await evalIn(cdp, `PS.state.elements.length`, '键盘空格之后');
        record('焦点在按钮上时空格仍能插入（没把键盘那条路改断）',
          c3 === c2 + 1, `${c2} 个 → 空格 → ${c3} 个`);

        /* 缩放：点「＋」之后，视口中心对着的那个画布点不能跑掉 */
        const atCenter = `(function () {
      var vp = document.getElementById('viewport'), st = document.getElementById('stage');
      var r = st.getBoundingClientRect(), v = vp.getBoundingClientRect();
      return { x: Math.round((v.left + v.width / 2 - r.left) / PS.view.zoom),
        y: Math.round((v.top + v.height / 2 - r.top) / PS.view.zoom),
        zoom: Math.round(PS.view.zoom * 100) };
    })()`;
        await evalIn(cdp, `(function () {
      PS.view.setZoom(1.6);
      var vp = document.getElementById('viewport');
      vp.scrollLeft = (vp.scrollWidth - vp.clientWidth) / 2;
      vp.scrollTop = (vp.scrollHeight - vp.clientHeight) / 2;
      return PS.view.zoom;
    })()`, '放大到 160% 并滚到中间');
        const z0 = await evalIn(cdp, atCenter, '点「＋」前视口中心对着');
        const zb = await evalIn(cdp, ctr('zoom-in'), '放大按钮中心');
        await realClick(cdp, zb.x, zb.y);
        await sleep(120);
        const z1 = await evalIn(cdp, atCenter, '点「＋」之后视口中心对着');
        record('点「＋」放大时正看着的那一点留在原地（锚定视口中心）',
          Math.abs(z0.x - z1.x) <= 1 && Math.abs(z0.y - z1.y) <= 1,
          `${z0.x},${z0.y} → ${z1.x},${z1.y} · 缩放 ${z0.zoom}%→${z1.zoom}%`);

        /* 捏合 / ⌘+滚轮：钉在指针底下缩放。不接这条的话 macOS 的捏合会被浏览器拿去整页缩放 */
        const atPoint = `(function (x, y) {
      var r = document.getElementById('stage').getBoundingClientRect();
      return { x: Math.round((x - r.left) / PS.view.zoom),
        y: Math.round((y - r.top) / PS.view.zoom), zoom: Math.round(PS.view.zoom * 100) };
    })`;
        const ptr = await evalIn(cdp, `(function () {
      var v = document.getElementById('viewport').getBoundingClientRect();
      return { x: Math.round(v.left + 150), y: Math.round(v.top + 200) };
    })()`, '指针落在画布上');
        const w0 = await evalIn(cdp, `(${atPoint})(${ptr.x}, ${ptr.y})`, '捏合前指针底下');
        await realWheel(cdp, ptr.x, ptr.y, -240, true);
        await sleep(120);
        const w1 = await evalIn(cdp, `(${atPoint})(${ptr.x}, ${ptr.y})`, '捏合之后指针底下');
        record('捏合 / ⌘+滚轮按指针位置缩放，指针那一点不动',
          w1.zoom > w0.zoom && Math.abs(w0.x - w1.x) <= 2 && Math.abs(w0.y - w1.y) <= 2,
          `${w0.zoom}%→${w1.zoom}% · ${w0.x},${w0.y}→${w1.x},${w1.y}`);
        const s0 = await evalIn(cdp, `document.getElementById('viewport').scrollTop`, '滚动前');
        await realWheel(cdp, ptr.x, ptr.y, 120, false);
        await sleep(120);
        const s1 = await evalIn(cdp, `(function () { return { t: document.getElementById('viewport').scrollTop,
      z: Math.round(PS.view.zoom * 100) }; })()`, '普通两指滚动之后');
        record('普通两指滚动仍只平移画布、不碰缩放',
          s1.t > s0 && s1.z === w1.zoom, `scrollTop ${s0}→${s1.t} · 缩放仍是 ${s1.z}%`);

        /* 1:1 的竖版海报一定比工作区高，居中方式一旦是「unsafe center」，上半截溢出就
           永久滚不回来（用户实报的「放大 100% 页面被裁、滚不到顶部」正是这个形状）。
           居中现在靠 #scaler 的 auto 外边距，所以两头都要能量到、有富余时又必须还居中 */
        const 留白 = `(function () {
      var vp = document.getElementById('viewport'), st = document.getElementById('stage');
      var vr = vp.getBoundingClientRect(), tr = st.getBoundingClientRect();
      return { 上: Math.round(tr.top - vr.top), 下: Math.round(vr.bottom - tr.bottom),
        左: Math.round(tr.left - vr.left), 右: Math.round(vr.right - tr.right),
        溢出高: vp.scrollHeight - vp.clientHeight };
    })`;
        await evalIn(cdp, `(function () {
      var vp = document.getElementById('viewport');
      PS.view.setZoom(1); vp.scrollTop = 0; vp.scrollLeft = 0; return 1;
    })()`, '回到 1:1 并滚到顶');
        const 顶 = await evalIn(cdp, `(${留白})()`, '1:1 滚到顶');
        await evalIn(cdp, `document.getElementById('viewport').scrollTop = 99999`, '滚到底');
        const 底 = await evalIn(cdp, `(${留白})()`, '1:1 滚到底');
        record('1:1 时画布上下两头都滚得到（上半截不是永久溢出）',
          顶.上 === 0 && 顶.溢出高 > 0 && 底.下 === 0,
          `滚到顶 上:${顶.上} · 滚到底 下:${底.下} · 可滚 ${顶.溢出高}px`);

        await evalIn(cdp, `PS.view.fitZoom()`, '缩回适应窗口');
        const 居中 = await evalIn(cdp, `(${留白})()`, '适应态的四周留白');
        record('有富余时画布仍居中（auto 边距没把居中弄丢）',
          居中.溢出高 <= 0 && Math.abs(居中.上 - 居中.下) <= 1 && Math.abs(居中.左 - 居中.右) <= 1,
          JSON.stringify(居中));
    }

    /* --- 18. 插入落点会错开、新增的快捷键能用真键盘敲出来 --- */

    if (want('18')) {
        await scene();
        console.log('\n[18] 插入落点与快捷键');
        await evalIn(cdp, `(function () {
      PS.state.elements.slice().forEach(function (e) { PS.remove(e.id); });
      PS.sel = null; PS.selIds = []; PS.view.renderAll(); PS.history.commit();
      return 1;
    })()`, '清空画布');
        const rb2 = await evalIn(cdp, ctr('tool-rect'), '矩形按钮中心');
        await realClick(cdp, rb2.x, rb2.y);
        await sleep(150);
        await realClick(cdp, rb2.x, rb2.y);
        await sleep(150);
        const 两矩形 = await evalIn(cdp, `(function () {
      var es = PS.state.elements;
      var n = PS.view.nodeOf(es[es.length - 1].id);
      return { n: es.length, a: [es[0].x, es[0].y], b: [es[1].x, es[1].y],
        回执: !!(n && n.classList.contains('el-flash')) };
    })()`, '连插两个矩形');
        record('连插两个矩形不叠在同一处，且新元素带可见回执',
          两矩形.n === 2 && (两矩形.a[0] !== 两矩形.b[0] || 两矩形.a[1] !== 两矩形.b[1]) && 两矩形.回执,
          JSON.stringify(两矩形));

        await realKey(cdp, 'a', 'KeyA', 65, null, 4);
        const 全选 = await evalIn(cdp, `({ sel: PS.selIds.length, n: PS.state.elements.length })`, '⌘A 之后');
        record('⌘A 全选', 全选.n >= 2 && 全选.sel === 全选.n, JSON.stringify(全选));

        await realKey(cdp, 'x', 'KeyX', 88, null, 4);
        await sleep(120);
        const 剪切 = await evalIn(cdp, `({ n: PS.state.elements.length, 板上有货: PS.commands.has() })`, '⌘X 之后');
        record('⌘X 剪切：画布清空，内容进了剪贴板',
          剪切.n === 0 && 剪切.板上有货 === true, JSON.stringify(剪切));
        await realKey(cdp, 'v', 'KeyV', 86, null, 4);
        await sleep(120);
        const 贴回 = await evalIn(cdp, `({ n: PS.state.elements.length })`, '⌘V 之后');
        record('剪切完 ⌘V 原样贴回来', 贴回.n === 2, JSON.stringify(贴回));

        const zoomOf = `(Math.round(PS.view.zoom * 100))`;
        await evalIn(cdp, `PS.view.zoomToFit()`, '先适应窗口');
        const zz0 = await evalIn(cdp, zoomOf, '缩放起点');
        await realKey(cdp, '=', 'Equal', 187, null, 4);
        const zz1 = await evalIn(cdp, zoomOf, '⌘= 之后');
        await realKey(cdp, '-', 'Minus', 189, null, 4);
        const zz2 = await evalIn(cdp, zoomOf, '⌘- 之后');
        await realKey(cdp, '0', 'Digit0', 48, null, 4);
        const zz3 = await evalIn(cdp, zoomOf, '⌘0 之后');
        record('⌘= 放大一档、⌘- 缩回一档、⌘0 回到 100%',
          zz1 > zz0 && Math.abs(zz2 - zz0) <= 1 && zz3 === 100,
          `${zz0}% → ⌘= ${zz1}% → ⌘- ${zz2}% → ⌘0 ${zz3}%`);
        await realKey(cdp, '!', 'Digit1', 49, null, 8);
        const zz4 = await evalIn(cdp, `(function () {
      var vp = document.getElementById('viewport'), c = PS.state.canvas, pad = 48;
      return { z: Math.round(PS.view.zoom * 100),
        fit: Math.round(Math.min((vp.clientWidth - pad) / c.width, (vp.clientHeight - pad) / c.height) * 100) };
    })()`, '⇧1 之后');
        record('⇧1 适应窗口（不带 ⌘：⌘1 是 Chrome 的「跳到第一个标签页」，抢不动）',
          zz4.z === zz4.fit, '当前 ' + zz4.z + '% · 适应应为 ' + zz4.fit + '%');

        /* 空格按住拖动 = 平移视口：元素一个像素都不许动，选中也不许变 */
        await evalIn(cdp, `(function () {
      /* 先放大到画布溢出视口：适应态下没有滚动范围，scrollLeft 会被浏览器夹回 0 */
      PS.view.setZoom(2);
      var vp = document.getElementById('viewport'); vp.scrollLeft = 200; vp.scrollTop = 200;
      PS.select(PS.state.elements[0].id); return 1;
    })()`, '放大两倍、把视口滚开并选中一个');
        const p0 = await evalIn(cdp, `(function () {
      var vp = document.getElementById('viewport');
      return { l: vp.scrollLeft, t: vp.scrollTop, 位置: PS.state.elements.map(function (e) { return e.x + ',' + e.y; }),
        sel: PS.selIds.length };
    })()`, '平移前');
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space',
          windowsVirtualKeyCode: 32, text: ' ', unmodifiedText: ' ' });
        const 抓手 = await evalIn(cdp, `document.body.classList.contains('space-pan')`, '按住空格');
        const from = await evalIn(cdp, `(function () {
      var v = document.getElementById('viewport').getBoundingClientRect();
      return { x: Math.round(v.left + v.width / 2), y: Math.round(v.top + v.height / 2) };
    })()`, '拖动起点');
        await realDrag(cdp, from, { x: from.x - 60, y: from.y - 60 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space',
          windowsVirtualKeyCode: 32 });
        const p1 = await evalIn(cdp, `(function () {
      var vp = document.getElementById('viewport');
      return { l: vp.scrollLeft, t: vp.scrollTop, 位置: PS.state.elements.map(function (e) { return e.x + ',' + e.y; }),
        sel: PS.selIds.length, 抓手: document.body.classList.contains('space-pan'),
        历史: PS.history.canUndo() };
    })()`, '松开之后');
        record('空格+拖动只平移视口：元素没动、选中没变、没留历史步',
          抓手 === true && p1.抓手 === false && p1.l === p0.l + 60 && p1.t === p0.t + 60 &&
          p1.位置.join('|') === p0.位置.join('|') && p1.sel === p0.sel,
          `scroll ${p0.l},${p0.t} → ${p1.l},${p1.t} · 元素 ${p1.位置.join(' ')} · 选中 ${p1.sel}`);
    }

    /* --- 19. 拖放要落在松手那一点；元素要看得出能拖 --- */

    if (want('19')) {
        await scene();
        console.log('\n[19] 拖放落点与可拖动光标');
        await evalIn(cdp, `(function () {
      PS.state.elements.slice().forEach(function (e) { PS.remove(e.id); });
      PS.sel = null; PS.selIds = []; PS.view.renderAll(); PS.history.commit();
      return 1;
    })()`, '清空画布');

        /* CDP 没有可靠的真文件拖放（dispatchDragEvent 要拦下整条拖放链），这里合成一个带真 File 的
           drop：验的是「落点跟着松手位置走」这条数据流，浏览器自己怎么派发拖放不在范围内。 */
        async function dropPng(fx, fy) {
          return evalIn(cdp, `(function () {
        var cv = document.createElement('canvas'); cv.width = 120; cv.height = 80;
        var g = cv.getContext('2d'); g.fillStyle = '#0aa06a'; g.fillRect(0, 0, 120, 80);
        var bin = atob(cv.toDataURL('image/png').split(',')[1]);
        var u8 = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        var dt = new DataTransfer(); dt.items.add(new File([u8], 'drop.png', { type: 'image/png' }));
        var r = document.getElementById('stage').getBoundingClientRect();
        document.getElementById('stage').dispatchEvent(new DragEvent('drop', {
          bubbles: true, cancelable: true, dataTransfer: dt,
          clientX: r.left + r.width * ${fx}, clientY: r.top + r.height * ${fy} }));
        return { 松手: [Math.round(PS.state.canvas.width * ${fx}), Math.round(PS.state.canvas.height * ${fy})] };
      })()`, '拖放一张图');
        }

        const d1 = await dropPng(0.25, 0.25);
        await waitFor(cdp, `PS.state.elements.length === 1`, 5000, '第一张拖放图落板');
        const 落点 = await evalIn(cdp, `(function () {
      var e = PS.state.elements[0];
      return { 类型: e.type, 中心: [Math.round(e.x + e.w / 2), Math.round(e.y + e.h / 2)] };
    })()`, '第一张的位置');
        record('拖放的图落在松手那一点，不再默认画布正中',
          落点.类型 === 'image' && Math.abs(落点.中心[0] - d1.松手[0]) <= 2 &&
          Math.abs(落点.中心[1] - d1.松手[1]) <= 2,
          `松手 ${d1.松手.join(',')} → 图中心 ${落点.中心.join(',')}`);

        await dropPng(0.25, 0.25);
        await waitFor(cdp, `PS.state.elements.length === 2`, 5000, '第二张拖放图落板');
        const 错开 = await evalIn(cdp, `(function () {
      var a = PS.state.elements[0], b = PS.state.elements[1];
      return { a: [a.x, a.y], b: [b.x, b.y],
        压住: a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h };
    })()`, '连放两张');
        record('同一处连放两张：第二张朝右下让开，不叠成一坨',
          错开.压住 === false && 错开.b[0] >= 错开.a[0] && 错开.b[1] >= 错开.a[1],
          JSON.stringify(错开));

        const 光标 = await evalIn(cdp, `getComputedStyle(PS.view.nodeOf(PS.state.elements[0].id)).cursor`, '元素光标');
        record('元素是 move 光标，鼠标一停就知道能拖', 光标 === 'move', 'cursor: ' + 光标);

        await evalIn(cdp, `PS.crop.begin(PS.state.elements[0].id)`, '进裁剪模式');
        const 裁剪中 = await evalIn(cdp, `(function () {
      return { 光标: getComputedStyle(PS.view.nodeOf(PS.state.elements[1].id)).cursor,
        挂上: document.body.classList.contains('crop-editing') };
    })()`, '裁剪期间看另一个元素');
        await evalIn(cdp, `PS.crop.cancel()`, '退出裁剪');
        const 退出后 = await evalIn(cdp, `(function () {
      return { 光标: getComputedStyle(PS.view.nodeOf(PS.state.elements[0].id)).cursor,
        残留: document.body.classList.contains('crop-editing') };
    })()`, '退出裁剪之后');
        record('裁剪期间元素不装作能拖，退出后恢复 move',
          裁剪中.挂上 === true && 裁剪中.光标 === 'default' && 退出后.光标 === 'move' && 退出后.残留 === false,
          JSON.stringify(裁剪中) + ' → ' + JSON.stringify(退出后));
    }

    /* --- 20. 模板多大就多大：插入一律不缩放 --- */

    if (want('20')) {
        await scene();
        console.log('\n[20] 模板按原尺寸插入（不缩小）');
        /* 种子模板的几何是仓库里的固定数据（2026-10-10 起 = 用户更新过的那套）：
           「背景模板」这套 1039×600，比默认画布宽 39px。旧代码会把它缩进画板，
           于是设计右边缘那条被压回去、看着就是错位的一条。 */
        async function insertTpl(name, tab, setup) {
          await evalIn(cdp, setup, '准备画布 ' + name);
          await evalIn(cdp, `PS.tpl.open('${tab}')`, '开 ' + tab + ' 面板');
          await waitFor(cdp, `(function(){ return [].slice.call(document.querySelectorAll('#tpl-list .tpl-name'))` +
            `.some(function (n) { return n.textContent === ${JSON.stringify(name)}; });})()`,
            15000, name + ' 卡片上屏');
          return evalIn(cdp, `(function () {
        var it = [].slice.call(document.querySelectorAll('#tpl-list .tpl-item')).filter(function (d) {
          var n = d.querySelector('.tpl-name'); return n && n.textContent === ${JSON.stringify(name)}; })[0];
        it.click();
        var b = PS.state.elements.reduce(function (a, e) {
          return { x1: Math.min(a.x1, e.x), y1: Math.min(a.y1, e.y),
            x2: Math.max(a.x2, e.x + e.w), y2: Math.max(a.y2, e.y + e.h) };
        }, { x1: 1e9, y1: 1e9, x2: -1e9, y2: -1e9 });
        return { 个数: PS.state.elements.length, 宽: b.x2 - b.x1, 高: b.y2 - b.y1,
          画布: PS.state.canvas.width + 'x' + PS.state.canvas.height,
          面板还开着: !document.getElementById('tpl-panel').hidden };
      })()`, '插入 ' + name);
        }
        /* 内置种子 = 用户在应用里更新过的那一套（2026-10-10），名字和数量都钉住，别悄悄丢条目 */
        const 内置名 = await evalIn(cdp, `(function () {
      var WANT = ['整版(整版)', '背景模板(组件)', '容器1(组件)', '容器2(组件)',
        '容器3(组件)', '标题(组件)', '标题-序号(组件)'];
      var rec = (JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]')).map(function (r) {
        return r.name + (r.kind === 'component' ? '(组件)' : '(整版)');
      });
      /* 不比顺序（中文排序跟着 locale 变），只比这一份是不是恰好那 7 条 */
      var 少 = WANT.filter(function (n) { return rec.indexOf(n) < 0; });
      var 多 = rec.filter(function (n) { return WANT.indexOf(n) < 0; });
      return JSON.stringify({ 条数: rec.length, 缺: 少, 多: 多 });
    })()`, '本机内置模板名单');
        record('首次开机的内置模板就是用户更新过的 7 条（6 组件 + 1 整版）',
          内置名 === '{"条数":7,"缺":[],"多":[]}', 内置名);
        /* 组件面板：分三档 + 卡片两列，缩略图不能被盒子裁掉 */
        await evalIn(cdp, `PS.tpl.open('component')`, '开组件面板');
        await waitFor(cdp, `document.querySelectorAll('#tpl-list .tpl-item').length === 6`, 20000, '组件卡片上屏');
        const 组件分档 = await evalIn(cdp, `(function () {
      return [].slice.call(document.querySelectorAll('#tpl-list > .tpl-sec')).map(function (h) {
        var g = h.nextElementSibling, cards = [].slice.call(g.querySelectorAll('.tpl-item'));
        return { 组: h.textContent, 个数: cards.length,
          列数: getComputedStyle(g).gridTemplateColumns.split(' ').length,
          被裁: cards.some(function (c) {
            var w = c.querySelector('.tpl-wrap'), t = c.querySelector('.tpl-thumb');
            return w && t && w.getBoundingClientRect().width > t.clientWidth + 0.6; }) };
      });
    })()`, '组件分档明细');
        record('组件分三档：头图 1 / 容器 3 / 标题 2，每档两列，缩略图没被裁',
          JSON.stringify(组件分档) === JSON.stringify([{ 组: '头图', 个数: 1, 列数: 2, 被裁: false },
            { 组: '容器', 个数: 3, 列数: 2, 被裁: false }, { 组: '标题', 个数: 2, 列数: 2, 被裁: false }]),
          JSON.stringify(组件分档));
        const 整版排版 = await evalIn(cdp, `(function () {
      PS.tpl.open('page');
      var g = document.querySelector('#tpl-list .tpl-grid');
      return { 排布: getComputedStyle(g).display, 有分档: !!document.querySelector('#tpl-list > .tpl-sec') };
    })()`, '整版仍一列');
        record('整版面板不变：一列、不分档', 整版排版.排布 === 'flex' && 整版排版.有分档 === false,
          JSON.stringify(整版排版));
        await evalIn(cdp, CLEAR, '分档后清场');
        const compBox = await insertTpl('背景模板', 'component', CLEAR);
        record('组件「背景模板」原尺寸插入：包围盒 1039×600，画板仍是 1000×1500（不缩、也不改画板）',
          compBox.个数 === 8 && compBox.宽 === 1039 && compBox.高 === 600 &&
          compBox.画布 === '1000x1500' && compBox.面板还开着 === false, JSON.stringify(compBox));

        /* 整版走的是另一条路（异尺寸时以前按等比缩放收口），换块小画布再测一次 */
        const pageBox = await insertTpl('整版', 'page', `(function () {
      if (PS.text.end) PS.text.end();
      PS.newState();
      PS.state.canvas.width = 800; PS.state.canvas.height = 1200;
      PS.view.renderAll();
      return 1;
    })()`);
        record('异尺寸画布上套整版也不缩：元素包围盒仍是 1039×1474，画板保持 800×1200',
          pageBox.个数 === 20 && pageBox.宽 === 1039 && pageBox.高 === 1474 &&
          pageBox.画布 === '800x1200', JSON.stringify(pageBox));
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 21. 素材库：首屏不拖 700 KB，打开面板才注入；点一下按原尺寸插 --- */

    if (want('21')) {
        await scene();
        console.log('\n[21] 素材库按需加载与原尺寸插入');
        record('没打开素材面板前不加载素材数据（首屏少解析 700 KB）',
          await evalIn(cdp, `window.PS_MATERIAL_SEED === undefined && PS.material.count() === 0`, '种子未加载'),
          '种子=' + await evalIn(cdp, `String(window.PS_MATERIAL_SEED === undefined ? 'undefined' : 'loaded')`, '种子状态'));

        await evalIn(cdp, `PS.materialPanel.open()`, '开素材面板');
        await waitFor(cdp, `PS.material.count() === 12`, 20000, '12 个素材上屏');
        const 素材组 = await evalIn(cdp, `(function () {
      return [].slice.call(document.querySelectorAll('#material-list > .tpl-sec')).map(function (h) {
        return { 组: h.textContent, 个数: h.nextElementSibling.querySelectorAll('.tpl-shape').length };
      });
    })()`, '素材分组');
        record('分组只有元素/背景/标题三档，数量 7/1/4（r149 删掉「背景01」，背景档只剩一条）',
          JSON.stringify(素材组) === JSON.stringify([{ 组: '元素', 个数: 7 }, { 组: '背景', 个数: 1 }, { 组: '标题', 个数: 4 }]),
          JSON.stringify(素材组));

        const 导入钮 = await evalIn(cdp, `(function () {
      var l = document.getElementById('material-list');
      var b = [].slice.call(l.querySelectorAll('button')).filter(function (x) {
        return !x.classList.contains('tpl-shape'); });
      return { 个数: b.length, 文案: b.map(function (x) { return x.textContent; }).join('|'),
        末项: l.lastElementChild ? l.lastElementChild.className : '' };
    })()`, '素材面板里除格子以外还有没有别的按钮');
        record('素材面板没有「导入自定义素材」那枚按钮（r140 撤掉，加图走侧栏「图片」）',
          导入钮.个数 === 0 && 导入钮.末项 === 'tpl-shgrid', JSON.stringify(导入钮));

        const 素材插入 = await evalIn(cdp, `(function () {
      var b = document.querySelector('#material-list > .tpl-sec').nextElementSibling.querySelector('.tpl-shape');
      var nat = (function () { var i = b.querySelector('img'); return i.naturalWidth + 'x' + i.naturalHeight; })();
      b.click();
      var e = PS.state.elements[PS.state.elements.length - 1];
      return { 类型: e.type, 原图: e.imgW + 'x' + e.imgH, 元素: e.w + 'x' + e.h, 缩略: nat };
    })()`, '点第一个素材');
        record('素材多大插多大：元素尺寸 = 原图尺寸 = 缩略图 naturalSize',
          素材插入.类型 === 'image' && 素材插入.元素 === 素材插入.原图 && 素材插入.原图 === 素材插入.缩略,
          JSON.stringify(素材插入));
        await evalIn(cdp, `PS.materialPanel.close(); ` + CLEAR, '关面板清场');
    }

    /* --- 22. 侧栏面板：收起只认 ×，点画布不关；说明挪进 (i) 悬浮 --- */

    if (want('22')) {
        await scene();
        console.log('\n[22] 面板 × 关闭与 (i) 悬浮说明');
        const 面板件 = await evalIn(cdp, `(function () {
      var h = { 形状: '#shape-panel .tpl-head', 素材: '#material-panel .tpl-head', 模板: '#tpl-panel .tpl-tabs' };
      var out = {};
      Object.keys(h).forEach(function (k) {
        var el = document.querySelector(h[k]);
        out[k] = { i: !!el.querySelector('.panel-info'), x: !!el.querySelector('.panel-close') };
      });
      return out;
    })()`, '标题行两件套');
        const 都要 = { 形状: { i: false, x: true }, 素材: { i: false, x: true }, 模板: { i: false, x: true } };
        record('形状/素材/模板标题行只剩 ×，(i) 已去掉',
          JSON.stringify(面板件) === JSON.stringify(都要), JSON.stringify(面板件));

        /* 面板开关走各自的入口 API；点画布（事件冒泡到 document）不该把面板收掉 */
        async function 开合(名, 面板, 打开) {
          const r = await evalIn(cdp, `(function () {
        ${打开};
        var p = document.querySelector('${面板}');
        var 开着 = !p.hidden;
        var vp = document.getElementById('viewport');
        /* 顺序照真实浏览器：down → up → click。少了 pointerup 会把 interaction.js 里
           模块级的 drag 钉住，下一段第一次真点击先跑这个陈旧 up（= 凭空取消选中）。 */
        ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (t) {
          vp.dispatchEvent(new MouseEvent(t, { bubbles: true, clientX: 620, clientY: 430 }));
        });
        var 点完画布 = !p.hidden;
        p.querySelector('.panel-close').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        return { 开着: 开着, 点画布后: 点完画布, 点叉后: !p.hidden };
      })()`, 名 + '开合');
          record(名 + '：点画布不收、点 × 才收',
            r.开着 === true && r.点画布后 === true && r.点叉后 === false, JSON.stringify(r));
        }
        await 开合('形状', '#shape-panel', 'PS.shapePanel.open()');
        await 开合('素材', '#material-panel', 'PS.materialPanel.open()');
        await 开合('模板', '#tpl-panel', 'PS.tpl.open("page")');

        /* 说明整块撤掉：既没有 (i)，也不该有常驻灰条（空列表那两条不在本轮路径上） */
        const 说明残留 = await evalIn(cdp, `(function () {
      PS.shapePanel.open(); PS.materialPanel.open(); PS.tpl.open('component');
      var n = document.querySelectorAll('.panel-info, #shape-list .tpl-note, #material-list .tpl-note, #tpl-list .tpl-note').length;
      PS.shapePanel.close(); PS.materialPanel.close(); PS.tpl.close();
      return n;
    })()`, '说明残留');
        record('三块面板没有 (i)、也没有常驻灰色说明条', 说明残留 === 0, '残留=' + 说明残留);

        /* 「色块」这一对：背景色块后面那枚 (i)（本轮唯一保留的 (i)）+ 填充·颜色 做成同一个长相 */
        const 色块对 = await evalIn(cdp, `(function () {
      var 相 = function (n) { var r = n.getBoundingClientRect(), s = getComputedStyle(n);
        return [Math.round(r.width), Math.round(r.height), s.borderTopWidth + ' ' + s.borderTopColor,
          s.borderTopLeftRadius, s.paddingTop + '/' + s.paddingLeft, s.backgroundColor].join('|'); };
      var hint = document.querySelector('#canvas-sec .tf-hint');
      var tip = document.querySelector('#canvas-sec .tf-tip');
      var bg = document.getElementById('canvas-bg');
      var lab = document.querySelector('#canvas-sec .tf-hint-text');
      var 字 = null;
      if (lab && hint) {
        var a = lab.getBoundingClientRect(), b = hint.getBoundingClientRect();
        字 = { 内容: lab.textContent.trim(), 在吸管左侧: a.right <= b.left + 1,
          同一行: Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)) < 6,
          /* 四个字挤成两行 = 这一行撑破了容器：拿「背景」那个标签的高度当尺子 */
          不折行: a.height <= document.querySelector('#canvas-sec .tf-row > span').getBoundingClientRect().height + 2,
          字号一致: getComputedStyle(lab).fontSize ===
            getComputedStyle(document.querySelector('#canvas-sec .tf-row > span')).fontSize };
      }
      document.getElementById('tool-rect').click();
      var t = document.querySelector('#insp-body .fp-trigger');
      return { 提示语: tip ? tip.dataset.tip : null, 在label里: tip ? !!tip.closest('label') : null,
        吸管取色: 字,
        背景: bg ? 相(bg) : null, 填充: t ? 相(t) : null,
        触发钮里几件: t ? t.children.length : null, 有文字: !!(t && t.querySelector('.fp-label')) };
    })()`, '色块同款与 (i)');
        record('背景「色块」后面那枚 (i)：悬浮提示是防截图软件那句话，且不在 label 里（点它不会打开取色器）',
          色块对.提示语 === '吸色不准时，请缩小或关闭防截图保护的软件' && 色块对.在label里 === false,
          JSON.stringify(色块对));
        record('(i) 左边那四个字：「吸管取色」，跟 (i) 同一行、在它左侧、字号跟「背景」一致、没折成两行',
          !!色块对.吸管取色 && 色块对.吸管取色.内容 === '吸管取色' &&
          色块对.吸管取色.在吸管左侧 === true && 色块对.吸管取色.同一行 === true &&
          色块对.吸管取色.不折行 === true && 色块对.吸管取色.字号一致 === true,
          JSON.stringify(色块对.吸管取色));
        record('填充·颜色的色块跟画布背景色块同款：40×28、边框/圆角/内边距/底色逐条相等，里面只剩色块',
          色块对.填充 === 色块对.背景 && 色块对.触发钮里几件 === 1 && 色块对.有文字 === false,
          JSON.stringify(色块对));

        /* 悬浮要真出字：原生 title 悬停近一秒才出、只有 14px 圆点能触发（用户报「悬浮没有文字」），
           所以换成 CSS 气泡。真鼠标移上去读 ::after，光查属性不算验过。 */
        const 未悬浮 = await evalIn(cdp, `(function(){var t=document.querySelector('#canvas-sec .tf-tip');
          if (!t) return { 可见: null, 内容: null };
          var s=getComputedStyle(t,'::after');
          return { 可见: s.visibility, 内容: String(s.content).replace(/["\\\\]/g,'') };})()`, '移开时');
        const 气泡位 = await evalIn(cdp, `(function(){var t=document.querySelector('#canvas-sec .tf-tip');
          if (!t) return { x: 0, y: 0 };
          var r=t.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };})()`, '气泡触发点');
        await mouseAt(cdp, 'mouseMoved', 气泡位.x, 气泡位.y);
        await sleep(250);
        const 悬浮中 = await evalIn(cdp, `(function(){var t=document.querySelector('#canvas-sec .tf-tip');
          if (!t) return { 可见: null, 内容: null, 横滚: null, 左缘: null, 面板内容左缘: null };
          var s=getComputedStyle(t,'::after'), i=document.getElementById('inspector');
          var tr=t.getBoundingClientRect();
          return { 可见: s.visibility, 内容: String(s.content).replace(/["\\\\]/g,''),
            字号: s.fontSize, 横滚: i.scrollWidth - i.clientWidth,
            左缘: Math.round(tr.right - parseFloat(s.width)),
            面板内容左缘: Math.round(i.getBoundingClientRect().left + 14) };})()`, '悬浮时');
        await mouseAt(cdp, 'mouseMoved', 260, 760);
        record('真鼠标移到「吸管取色」上 → CSS 气泡出字，文案一字不差；移开就收',
          未悬浮.可见 === 'hidden' && 悬浮中.可见 === 'visible' &&
          悬浮中.内容 === '吸色不准时，请缩小或关闭防截图保护的软件' &&
          未悬浮.内容 === '吸色不准时，请缩小或关闭防截图保护的软件',
          JSON.stringify({ 移开: 未悬浮.可见, 悬浮: 悬浮中.可见, 内容: 悬浮中.内容 }));
        record('气泡整块收在面板里（往左溢出会被 #inspector 的 overflow 静默裁掉，横滚量不到）',
          悬浮中.横滚 === 0 && 悬浮中.左缘 >= 悬浮中.面板内容左缘,
          JSON.stringify({ 横滚: 悬浮中.横滚, 左缘: 悬浮中.左缘, 面板内容左缘: 悬浮中.面板内容左缘 }));
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 23. 「模板」挂进「插入」；保存入口搬到右侧属性面板就地录入 --- */

    if (want('23')) {
        await scene();
        console.log('\n[23] 侧栏入口与右侧「模板」保存流');
        const 入口 = await evalIn(cdp, `(function () {
      var body = document.querySelector('#grp-insert .tool-group-body');
      var t = document.getElementById('btn-tpl-open');
      return {
        顺序: [].slice.call(body.querySelectorAll('.tool-btn span')).map(function (s) { return s.textContent; }).join('/'),
        是插入子项: !!t.closest('#grp-insert .tool-group-body'),
        同风格: t.classList.contains('tool-btn') && !!t.querySelector('svg'),
        独立分组已撤: !document.getElementById('grp-tpl'),
        旧样式类已清: !document.querySelector('.tpl-open-btn')
      };
    })()`, '侧栏入口');
        record('「模板」是「插入」里素材之后的同风格子项，独立分组已撤',
          入口.是插入子项 && 入口.同风格 && 入口.独立分组已撤 && 入口.旧样式类已清 &&
          /素材\/模板$/.test(入口.顺序), JSON.stringify(入口));

        const 点开入口 = await evalIn(cdp, `(function () {
      document.getElementById('btn-tpl-open').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return { 面板开了: !document.getElementById('tpl-panel').hidden,
        入口高亮: document.getElementById('btn-tpl-open').classList.contains('is-open') };
    })()`, '点侧栏模板');
        record('点侧栏「模板」开面板、按钮跟着高亮（和形状/素材一路）',
          点开入口.面板开了 && 点开入口.入口高亮, JSON.stringify(点开入口));
        await evalIn(cdp, `PS.tpl.close()`, '收面板');

        const 分区 = `(function () { return [].slice.call(document.querySelectorAll('#insp-body .insp-sec')).filter(function (s) {
      var t = s.querySelector('.insp-sec-title'); return t && t.textContent.indexOf('模板') >= 0; })[0] || null; })()`;
        const 区内按钮 = (txt) => `(function () { var s = ${分区};
      return !!s && [].slice.call(s.querySelectorAll('button')).some(function (b) { return b.textContent === ${JSON.stringify(txt)}; }); })()`;

        /* 左侧面板两档都只剩「补回内置模板」 */
        const 左侧剩 = await evalIn(cdp, `(function () {
      function btns() { return [].slice.call(document.querySelectorAll('#tpl-list .tpl-savebar button')).map(function (b) { return b.textContent; }).join('/'); }
      PS.tpl.open('page'); var p = btns();
      PS.tpl.open('component'); var c = btns();
      PS.tpl.close();
      return { 整版档: p, 组件档: c };
    })()`, '左侧保存栏');
        record('左侧面板不再有保存入口，两档只剩「补回内置模板」',
          左侧剩.整版档 === '补回内置模板' && 左侧剩.组件档 === '补回内置模板', JSON.stringify(左侧剩));

        /* 空选中 → 右侧「模板」分区给「保存为整版模板」，点一下原地录入 */
        /* 空选中 ≠ 空画布：整版要存的是画布上的内容，所以插一个矩形再把选中清掉 */
        await evalIn(cdp, `(function () { ${CLEAR}; PS.commands.insertRect(); PS.setSelection([]); PS.bus.emit('inspector-refresh'); return 1; })()`, '有内容但没选中');
        await waitFor(cdp, 区内按钮('保存为整版模板'), 15000, '右侧出现保存整版按钮');
        await evalIn(cdp, `(function () { var s = ${分区};
      [].slice.call(s.querySelectorAll('button')).filter(function (b) { return b.textContent === '保存为整版模板'; })[0].click();
      return 1; })()`, '点保存为整版模板');
        await waitFor(cdp, `(function(){var s=${分区};return !!s.querySelector('input.tpl-input');})()`, 15000, '原地变输入行');
        const 录入位置 = await evalIn(cdp, `(function () {
      var s = ${分区};
      return { 默认名: s.querySelector('input.tpl-input').value,
        焦点在输入框: document.activeElement === s.querySelector('input.tpl-input'),
        左侧录入: document.querySelectorAll('#tpl-list input.tpl-input').length };
    })()`, '录入行位置');
        record('录入行就在右侧「模板」分区里并自动聚焦，左侧不再放录入',
          录入位置.默认名 === '我的整版 2' && 录入位置.焦点在输入框 && 录入位置.左侧录入 === 0,
          JSON.stringify(录入位置));
        await evalIn(cdp, `(function () { var i = document.querySelector('#insp-body input.tpl-input');
      i.value = '探针整版'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`, '改名');
        await evalIn(cdp, `(function () { var s = ${分区};
      [].slice.call(s.querySelectorAll('button')).filter(function (b) { return b.textContent === '确定'; })[0].click();
      return 1; })()`, '点确定');
        await waitFor(cdp, `(JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY)||'[]')).some(function(r){return r.name==='探针整版'&&r.kind==='page';})`,
          15000, '整版存进 localStorage');
        await waitFor(cdp, 区内按钮('保存为整版模板'), 15000, '录入行退回按钮');
        const 整版存好 = await evalIn(cdp, `(function () {
      var rec = (JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]')).filter(function (r) { return r.name === '探针整版'; })[0];
      return { 档: rec.kind, 元素: (rec.elements || []).length, 画布: rec.canvas && rec.canvas.width + 'x' + rec.canvas.height };
    })()`, '整版记录');
        record('存进去的是一条整版（带画板尺寸），录完原地变回按钮',
          整版存好.档 === 'page' && !!整版存好.画布, JSON.stringify(整版存好));

        /* 编组 → 右侧「保存为组件模板」同一套；取消不该留条目 */
        await evalIn(cdp, `(function () { ${CLEAR};
      PS.commands.insertRect(); PS.commands.insertRect();
      PS.setSelection(PS.state.elements.map(function (e) { return e.id; }));
      PS.group();
      PS.bus.emit('inspector-refresh');
      return PS.state.elements.length;
    })()`, '两个矩形编组');
        await waitFor(cdp, 区内按钮('保存为组件模板'), 15000, '右侧出现保存组件按钮');
        await evalIn(cdp, `(function () { var s = ${分区};
      [].slice.call(s.querySelectorAll('button')).filter(function (b) { return b.textContent === '保存为组件模板'; })[0].click();
      return 1; })()`, '点保存为组件模板');
        await waitFor(cdp, `(function(){var s=${分区};var i=s.querySelector('input.tpl-input');return !!i && i.value==='我的组件 7';})()`,
          15000, '组件录入行上屏');
        await evalIn(cdp, `(function () { var s = ${分区};
      [].slice.call(s.querySelectorAll('button')).filter(function (b) { return b.textContent === '取消'; })[0].click();
      return 1; })()`, '点取消');
        await waitFor(cdp, 区内按钮('保存为组件模板'), 15000, '取消后退回按钮');
        const 取消后 = await evalIn(cdp, `(function () {
      var rec = JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]');
      return { 条数: rec.length, 有半成品: rec.some(function (r) { return r.kind === 'component'; }) === false };
    })()`, '取消之后');
        record('取消不写盘：条数还是 8（7 内置 + 刚存的探针整版）',
          取消后.条数 === 8, JSON.stringify(取消后));
        await evalIn(cdp, `(function () { var s = ${分区};
      [].slice.call(s.querySelectorAll('button')).filter(function (b) { return b.textContent === '保存为组件模板'; })[0].click();
      return 1; })()`, '再点保存为组件模板');
        await waitFor(cdp, `(function(){var s=${分区};return !!s.querySelector('input.tpl-input');})()`, 15000, '组件录入行再次上屏');
        await evalIn(cdp, `(function () { var i = document.querySelector('#insp-body input.tpl-input');
      i.value = '探针组件'; i.dispatchEvent(new Event('input', { bubbles: true }));
      var s = ${分区};
      [].slice.call(s.querySelectorAll('button')).filter(function (b) { return b.textContent === '确定'; })[0].click();
      return 1; })()`, '改名并确定');
        await waitFor(cdp, `(JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY)||'[]')).some(function(r){return r.name==='探针组件'&&r.kind==='component';})`,
          15000, '组件存进 localStorage');
        const 组件存好 = await evalIn(cdp, `(function () {
      var rec = (JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]')).filter(function (r) { return r.name === '探针组件'; })[0];
      var b = (rec.elements || []).reduce(function (a, e) {
        return { x1: Math.min(a.x1, e.x), y1: Math.min(a.y1, e.y), x2: Math.max(a.x2, e.x + e.w), y2: Math.max(a.y2, e.y + e.h) };
      }, { x1: 1e9, y1: 1e9, x2: -1e9, y2: -1e9 });
      return { 档: rec.kind, 元素: rec.elements.length, 起点: b.x1 + ',' + b.y1, 画布字段: rec.canvas ? '有' : '无' };
    })()`, '组件记录');
        record('组件按选区存：元素归零到左上角、不带画板尺寸',
          组件存好.档 === 'component' && 组件存好.元素 === 2 && 组件存好.起点 === '0,0' && 组件存好.画布字段 === '无',
          JSON.stringify(组件存好));

        /* 批 P：面板里「一行就一个动作」的按钮——拉长到右缘齐平、长相照抄「层级」那排的「置顶」 */
        const 样式面 = `function (b) { var c = getComputedStyle(b), r = b.getBoundingClientRect();
      return { 高: c.height, 边框: c.borderTopWidth + ' ' + c.borderTopStyle + ' ' + c.borderTopColor,
        圆角: c.borderRadius, 底: c.backgroundColor, 字: c.color, 字号: c.fontSize, 内边距: c.padding,
        右缘: Math.round(r.right), 宽: Math.round(r.width) }; }`;
        await evalIn(cdp, `(function () { ${CLEAR}; PS.commands.insertRect();
      PS.select(PS.state.elements[0].id); PS.bus.emit('inspector-refresh'); return 1; })()`, '单选一个矩形（开「层级」那排）');
        await waitFor(cdp, `(function () { return [].slice.call(document.querySelectorAll('#insp-body .ip-actions')).some(function (x) {
      return [].slice.call(x.querySelectorAll('button')).some(function (b) { return b.textContent.trim() === '置顶'; }); }); })()`,
          15000, '置顶那排上屏');
        const 置顶基准 = await evalIn(cdp, `(function () {
      var 排 = [].slice.call(document.querySelectorAll('#insp-body .ip-actions')).filter(function (x) {
        return [].slice.call(x.querySelectorAll('button')).some(function (b) { return b.textContent.trim() === '置顶'; }); })[0];
      var r = ${样式面}(排.querySelector('button'));
      r.排右缘 = Math.round(排.getBoundingClientRect().right);
      return r; })()`, '置顶基准');
        await evalIn(cdp, `(function () { PS.setSelection([]); PS.bus.emit('inspector-refresh'); return 1; })()`, '清空选中');
        await waitFor(cdp, 区内按钮('保存为整版模板'), 15000, '保存整版按钮回来');
        const 整版拉长 = await evalIn(cdp, `(function () { var s = ${分区};
      var b = [].slice.call(s.querySelectorAll('button')).filter(function (x) { return x.textContent === '保存为整版模板'; })[0];
      var r = ${样式面}(b); r.分区右缘 = Math.round(s.getBoundingClientRect().right); return r; })()`, '保存整版拉长');
        await evalIn(cdp, `PS.tpl.open('page')`, '开模板面板');
        await waitFor(cdp, `(function () { return [].slice.call(document.querySelectorAll('#tpl-list button')).some(function (x) {
      return x.textContent.trim() === '补回内置模板'; }); })()`, 15000, '补回按钮上屏');
        const 补回拉长 = await evalIn(cdp, `(function () {
      var b = [].slice.call(document.querySelectorAll('#tpl-list button')).filter(function (x) {
        return x.textContent.trim() === '补回内置模板'; })[0];
      var list = document.getElementById('tpl-list'), bar = b.closest('.tpl-savebar');
      var r = ${样式面}(b);
      r.行右缘 = Math.round(bar.getBoundingClientRect().right);
      r.列表内容右缘 = Math.round(list.getBoundingClientRect().right - parseFloat(getComputedStyle(list).paddingRight));
      return r; })()`, '补回内置拉长');
        await evalIn(cdp, `PS.tpl.close()`, '收模板面板');
        const 同置顶 = (样) => ['高', '边框', '圆角', '底', '字', '字号', '内边距']
          .filter(function (k) { return 样[k] !== 置顶基准[k]; });
        record('「保存为整版模板」拉长到跟分区右缘齐平（原来只占文字那么宽）',
          Math.abs(整版拉长.右缘 - 整版拉长.分区右缘) <= 1 && 整版拉长.宽 > 150,
          JSON.stringify({ 按钮右缘: 整版拉长.右缘, 分区右缘: 整版拉长.分区右缘, 宽: 整版拉长.宽 }));
        record('它的长相逐条等于「置顶」（高/边框/圆角/底色/字色/字号/内边距）',
          同置顶(整版拉长).length === 0, '不一致的项：' + JSON.stringify(同置顶(整版拉长)) + ' 基准=' + JSON.stringify(置顶基准));
        record('「补回内置模板」拉长到跟列表内容右缘齐平，长相同「置顶」',
          Math.abs(补回拉长.右缘 - 补回拉长.列表内容右缘) <= 1 && 同置顶(补回拉长).length === 0,
          JSON.stringify({ 按钮右缘: 补回拉长.右缘, 列表内容右缘: 补回拉长.列表内容右缘, 不一致: 同置顶(补回拉长) }));

        await evalIn(cdp, `(function () { ${CLEAR}; PS.tpl.close(); return 1; })()`, '收尾清场');
    }

    /* --- 24. 顶栏收进「文件」下拉、缩放搬进顶栏、画布搬进属性上方 --- */

    if (want('24')) {
        await scene();
        console.log('\n[24] 文件下拉 / 缩放搬顶栏 / 画布在属性上方');
        const 布局 = await evalIn(cdp, `(function () {
      var drop = document.getElementById('file-menu-list');
      var sec = document.getElementById('canvas-sec');
      var title = document.querySelector('#inspector .insp-title');
      return {
        条目: [].slice.call(drop.querySelectorAll('.tb-item')).map(function (b) { return b.id; }).join(','),
        条目在顶栏: !!drop.querySelector('#btn-new') && drop.closest('#topbar') === document.getElementById('topbar'),
        平铺已撤: !document.querySelector('.tb-left > #btn-new, .tb-left > #btn-save-json, .tb-left > #btn-open-json'),
        默认收起: drop.hidden,
        缩放全在顶栏: ['zoom-in', 'zoom-out', 'zoom-1to1', 'zoom-fit'].every(function (id) {
          var el = document.getElementById(id); return !!el && !!el.closest('#topbar'); }),
        侧栏分组已撤: !document.getElementById('grp-view') && !document.getElementById('grp-canvas'),
        画布在属性上方: !!sec && sec.parentElement.id === 'inspector' &&
          !!(sec.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING),
        默认展开: !!sec && !sec.classList.contains('collapsed'),
        四个控件齐: !!document.getElementById('canvas-preset') && !!document.getElementById('canvas-w') &&
          !!document.getElementById('canvas-h') && !!document.getElementById('canvas-bg')
      };
    })()`, '顶栏与属性面板布局');
        record('新建/存档/打开收进顶栏「文件」下拉、默认收起，平铺按钮已撤',
          布局.条目 === 'btn-new,btn-save-json,btn-open-json' && 布局.条目在顶栏 && 布局.平铺已撤 && 布局.默认收起,
          JSON.stringify(布局));
        record('视图缩放四个按钮搬进顶栏，侧栏「视图 / 画布」分组撤掉',
          布局.缩放全在顶栏 && 布局.侧栏分组已撤, JSON.stringify(布局));
        record('画布设置贴在属性上方、默认展开，四个控件都在',
          布局.画布在属性上方 && 布局.默认展开 && 布局.四个控件齐, JSON.stringify(布局));

        const 开合菜单 = await evalIn(cdp, `(function () {
      var m = document.getElementById('file-menu-list'), b = document.getElementById('btn-file-menu');
      b.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      var 开了 = !m.hidden, 高亮 = b.classList.contains('is-open');
      /* 点条目本身的容器：冒泡到「点完就收」那条监听，不会触发文件选择框 */
      m.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      var 收了 = m.hidden, 取消高亮 = !b.classList.contains('is-open');
      return { 开了: 开了, 高亮: 高亮, 收了: 收了, 取消高亮: 取消高亮 };
    })()`, '文件下拉开合');
        record('点「文件」展开并高亮，选完条目自动收起、高亮跟着退',
          开合菜单.开了 && 开合菜单.高亮 && 开合菜单.收了 && 开合菜单.取消高亮,
          JSON.stringify(开合菜单));

        const 新建还管用 = await evalIn(cdp, `(function () {
      PS.commands.insertRect();
      document.getElementById('btn-file-menu').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      document.getElementById('btn-new').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return { 元素: PS.state.elements.length, 菜单收了: document.getElementById('file-menu-list').hidden };
    })()`, '下拉里的新建');
        record('下拉里的「新建项目」还是原来的动作：清空画布并收起菜单',
          新建还管用.元素 === 0 && 新建还管用.菜单收了, JSON.stringify(新建还管用));

        const 缩放还管用 = await evalIn(cdp, `(function () {
      var before = document.getElementById('zoom-label').textContent;
      document.getElementById('zoom-in').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      var after = document.getElementById('zoom-label').textContent;
      document.getElementById('zoom-fit').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      var fit = document.getElementById('zoom-label').textContent;
      return { 前: before, 后: after, 适应: fit, 变了: after !== before || fit !== before };
    })()`, '顶栏缩放');
        record('顶栏缩放按钮仍驱动 PS.view：放大/适应会改 % 读数',
          缩放还管用.变了, JSON.stringify(缩放还管用));

        const 画布还管用 = await evalIn(cdp, `(function () {
      var i = document.getElementById('canvas-w');
      i.value = '900'; i.dispatchEvent(new Event('change', { bubbles: true }));
      var 尺寸 = PS.state.canvas.width;
      var sec = document.getElementById('canvas-sec');
      sec.querySelector('.insp-sec-title').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      var 收了 = sec.classList.contains('collapsed');
      var 表单高 = sec.querySelector('.tool-form').getBoundingClientRect().height;
      sec.querySelector('.insp-sec-title').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return { 尺寸: 尺寸, 收了: 收了, 表单高: Math.round(表单高),
        又展开: !sec.classList.contains('collapsed') };
    })()`, '画布表单');
        record('画布表单在右侧照样改尺寸，标题点了能折叠（表单真的收起）再展开',
          画布还管用.尺寸 === 900 && 画布还管用.收了 && 画布还管用.表单高 === 0 && 画布还管用.又展开,
          JSON.stringify(画布还管用));
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 25. 顶栏瘦身、侧栏上下布局、属性面板不再放说明文字 --- */

    if (want('25')) {
        await scene();
        console.log('\n[25] 顶栏 / 侧栏 / 属性面板瘦身');
        const 顶栏 = await evalIn(cdp, `(function () {
      var ind = document.getElementById('save-indicator');
      return { 倍率选择器: !!document.getElementById('export-scale'),
        倍率label: !!document.querySelector('.tb-scale'),
        状态条有字: ind.textContent, 状态条收起: ind.hidden,
        导出标题: document.getElementById('btn-export').title };
    })()`, '顶栏');
        record('倍率选择器撤掉，导出按钮改标 1:1；状态条平时没字且整个收起',
          !顶栏.倍率选择器 && !顶栏.倍率label && 顶栏.状态条有字 === '' && 顶栏.状态条收起 === true &&
          /1:1/.test(顶栏.导出标题), JSON.stringify(顶栏));

        /* 导出按钮左边的作者署名：r146 起是纯文字，那枚 (i) 悬浮按用户要求撤了。
           所以这里验的是「撤干净」：DOM 里没有 .tf-tip/.tf-hint，真鼠标移上去 ::after 也不出内容。 */
        const 署名 = await evalIn(cdp, `(function () {
      var lab = document.querySelector('#topbar .tb-author');
      if (!lab) return { 有: false };
      var lr = lab.getBoundingClientRect(), ls = getComputedStyle(lab);
      var ex = document.getElementById('btn-export').getBoundingClientRect();
      var 右 = document.querySelector('.tb-right').getBoundingClientRect();
      return { 有: true, 文字: lab.textContent.trim(),
        悬浮节点: document.querySelectorAll('#topbar .tf-tip, #topbar .tf-hint').length,
        在导出左侧: lr.right <= ex.left + 1,
        同一行: Math.abs((lr.top + lr.height / 2) - (ex.top + ex.height / 2)) < 6,
        不折行: lr.height <= parseFloat(ls.lineHeight === 'normal' ? ls.fontSize : ls.lineHeight) * 1.6,
        字号色: ls.fontSize + ' ' + ls.color,
        顶栏没撑破: 右.right <= innerWidth + 1 && ex.right <= innerWidth + 1,
        x: Math.round(lr.left + lr.width / 2), y: Math.round(lr.top + lr.height / 2) };
    })()`, '作者署名');
        record('导出左边是纯文字「作者：abububu903」：同一行、没折行、不撑破顶栏、字号颜色没变，且顶栏不再有 (i) 圆点/气泡节点',
          署名.有 === true && 署名.文字 === '作者：abububu903' &&
          署名.悬浮节点 === 0 && 署名.在导出左侧 === true && 署名.同一行 === true &&
          署名.不折行 === true && 署名.字号色 === '12px rgb(136, 146, 160)' &&
          署名.顶栏没撑破 === true, JSON.stringify(署名));

        await mouseAt(cdp, 'mouseMoved', 署名.x || 0, 署名.y || 0);
        await sleep(250);
        const 署名悬浮 = await evalIn(cdp, `(function () { var t = document.querySelector('#topbar .tb-author');
      if (!t) return { 有: false };
      var s = getComputedStyle(t, '::after');
      return { 有: true, 内容: String(s.content), 可见: s.visibility,
        全站剩几枚: document.querySelectorAll('.tf-tip').length }; })()`, '署名悬浮时');
        await mouseAt(cdp, 'mouseMoved', 260, 760);
        record('真鼠标移到署名上不再冒气泡（::after 没内容），全站悬浮只剩「吸管取色」那一枚',
          署名悬浮.有 === true && (署名悬浮.内容 === 'none' || 署名悬浮.可见 === 'hidden') &&
          署名悬浮.全站剩几枚 === 1, JSON.stringify(署名悬浮));

        /* 不数磁盘文件：同一页第二次自动下载会被 Chrome 的「允许下载多个文件」拦掉，
           这里要钉的是「按钮不再读那个已删除的选择器，并且按 1× 出图」 */
        await evalIn(cdp, `(function () {
      window.__psScale = [];
      window.__原png = PS.exporter.png;
      PS.exporter.png = function (s) { window.__psScale.push(s); return window.__原png.call(PS.exporter, s); };
      document.getElementById('btn-export').click();
      return 1;
    })()`, '点导出');
        await sleep(900);
        const 导出参数 = await evalIn(cdp, `(function () {
      var a = (window.__psScale || []).slice();
      PS.exporter.png = window.__原png;      /* 打桩只服务这一条断言 */
      return a;
    })()`, '导出参数');
        record('倍率选择器撤掉后点导出照样走栅格化，且固定按 1× 出图',
          导出参数.length === 1 && 导出参数[0] === 1, JSON.stringify(导出参数));

        const 侧栏 = await evalIn(cdp, `(function () {
      var t = document.getElementById('tool-rect'), cs = getComputedStyle(t);
      var g = t.querySelector('svg').getBoundingClientRect(), s = t.querySelector('span').getBoundingClientRect();
      var w = Math.round(document.getElementById('toolbar').getBoundingClientRect().width);
      var 溢出 = [].slice.call(document.querySelectorAll('#toolbar .tool-btn'))
        .filter(function (b) { return b.scrollWidth > b.clientWidth + 1; }).map(function (b) { return b.textContent; }).join('/');
      return { 方向: cs.flexDirection, 宽: w, 图标在上: g.bottom <= s.top + 1, 按钮高: Math.round(t.getBoundingClientRect().height), 溢出: 溢出 };
    })()`, '侧栏布局');
        record('侧栏「插入」改成图标在上文字在下，宽度收到 70px 且不挤掉字',
          侧栏.方向 === 'column' && 侧栏.宽 === 70 && 侧栏.图标在上 && 侧栏.按钮高 >= 44 && 侧栏.溢出 === '',
          JSON.stringify(侧栏));

        /* 面板是 rAF 合并重渲染的：先只改状态，等渲染落地之后再读快照，否则读到的是上一轮 */
        await evalIn(cdp, `(function(){PS.setSelection([]);PS.bus.emit('inspector-refresh');return 1;})()`, '清空选中');
        await waitFor(cdp, `(function(){return document.getElementById('insp-title').hidden === true &&
      [].slice.call(document.querySelectorAll('#insp-body .insp-sec-title'))
        .filter(function (t) { return t.textContent.trim() === '模板'; }).length === 1;})()`,
          15000, '空选中重渲染');
        const 空选中 = await evalIn(cdp, `(function () {
      return { 标题隐藏: document.getElementById('insp-title').hidden,
        灰字块: document.querySelectorAll('#insp-body .insp-empty').length,
        分区: [].slice.call(document.querySelectorAll('#insp-body .insp-sec-title')).map(function (t) { return t.textContent.trim(); }).join('/'),
        画布在上面: !!document.querySelector('#inspector > #canvas-sec') };
    })()`, '空选中面板');
        record('什么都没选 → 「属性」整块（标题 + 上手灰字）不出现，只剩「模板」分区',
          空选中.标题隐藏 === true && 空选中.灰字块 === 0 && 空选中.分区 === '模板' && 空选中.画布在上面,
          JSON.stringify(空选中));

        await evalIn(cdp, `(function(){PS.commands.insertRect();PS.setSelection([PS.state.elements[0].id]);
      PS.bus.emit('inspector-refresh');return 1;})()`, '选一个矩形');
        await waitFor(cdp, `document.getElementById('insp-title').hidden === false`, 15000, '单选标题回来');
        const 单选 = await evalIn(cdp, `(function () {
      return { 标题隐藏: document.getElementById('insp-title').hidden,
        灰字块: document.querySelectorAll('#insp-body .insp-empty').length };
    })()`, '单选');
        record('选中一个元素 → 「属性」标题和按钮条照常出现', 单选.标题隐藏 === false, JSON.stringify(单选));

        await evalIn(cdp, `(function(){PS.commands.insertRect();
      PS.setSelection(PS.state.elements.map(function (e) { return e.id; }));
      PS.group(); PS.bus.emit('inspector-refresh');return PS.state.elements.length;})()`, '两个矩形编组');
        await waitFor(cdp, `(function(){return PS.selGroupInfo().whole === true &&
      [].slice.call(document.querySelectorAll('#insp-body .insp-sec-title')).some(function(t){return t.textContent.indexOf('选中位置')>=0;});})()`,
          15000, '多选分区上屏');
        /* setSelection 自己会同步渲染一次（那时还没编组，没有「模板」分区），group 之后补的
           那次走 rAF —— 等一帧再读，否则读到的是编组前那一版 */
        await sleep(400);
        const 多选 = await evalIn(cdp, `(function () {
      var els = PS.selected();
      return { 标题隐藏: document.getElementById('insp-title').hidden,
        灰字块: document.querySelectorAll('#insp-body .insp-empty').length,
        元素数: PS.state.elements.length, 选中数: els.length, 组信息: PS.selGroupInfo(),
        分区: [].slice.call(document.querySelectorAll('#insp-body .insp-sec-title')).map(function (t) { return t.textContent.trim(); }).join('/') };
    })()`, '多选编组');
        record('编组多选 → 标题在、只剩「选中位置 / 模板」两块，那段「已选中 N 个元素」灰字撤了',
          多选.标题隐藏 === false && 多选.灰字块 === 0 && /选中位置/.test(多选.分区) && /模板/.test(多选.分区),
          JSON.stringify(多选));
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 26. ⌥+拖拽复制：拖出去的是副本，原件得留在原地 --- */

    if (want('26')) {
        await scene();
        console.log('\n[26] ⌥+拖拽复制');
        await evalIn(cdp, `(function(){PS.view.setZoom(1);PS.commands.insertRect();
      PS.select(PS.state.elements[0].id);return 1;})()`, '1:1 插一个矩形并选中');
        await sleep(250);
        const 拖前 = await evalIn(cdp, `(function(){var e = PS.state.elements[0];
      var r = PS.view.nodeOf(e.id).getBoundingClientRect();
      return { id: e.id, n: PS.state.elements.length, x: e.x, y: e.y,
        p: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } };})()`, '拖之前');

        /* ⌥ 单点是「只选组内单件」那条既有路，不能掉出副本 */
        await realClick(cdp, 拖前.p.x, 拖前.p.y, 1);
        const 单点 = await evalIn(cdp, `(function(){var a = PS.byId('${拖前.id}');
      return { n: PS.state.elements.length, sel: PS.selIds.length, x: a.x, y: a.y };})()`, '⌥ 单点之后');
        record('⌥ 单点不生成副本：元素数没变、原件没动、仍是单选',
          单点.n === 拖前.n && 单点.sel === 1 && 单点.x === 拖前.x && 单点.y === 拖前.y,
          JSON.stringify(单点));

        await realDrag(cdp, 拖前.p, { x: 拖前.p.x + 90, y: 拖前.p.y + 50 }, 1);
        const 拖后 = await evalIn(cdp, `(function(){var a = PS.byId('${拖前.id}');
      var c = PS.state.elements.filter(function (e) { return e.id !== '${拖前.id}'; })[0];
      return { n: PS.state.elements.length, 原: a.x + ',' + a.y,
        副: c ? c.x + ',' + c.y : '没副本', dx: c ? c.x - a.x : null, dy: c ? c.y - a.y : null,
        sel: PS.selIds.length, 选中副本: !!c && PS.selIds.indexOf(c.id) >= 0 };})()`, '⌥ 拖之后');
        record('⌥+拖出副本：元素数 +1，原件分毫未动',
          拖后.n === 拖前.n + 1 && 拖后.原 === 拖前.x + ',' + 拖前.y, JSON.stringify(拖后));
        record('副本落在松手处（留 6px 吸附余量），选中集换到副本',
          Math.abs(拖后.dx - 90) <= 8 && Math.abs(拖后.dy - 50) <= 8 && 拖后.sel === 1 && 拖后.选中副本 === true,
          JSON.stringify(拖后));

        /* 一次手势只占一步撤销：撤销下去副本消失、原件回到原位 */
        await evalIn(cdp, `(function(){PS.history.undo();return 1;})()`, '撤销一步');
        const 撤销 = await evalIn(cdp, `(function(){var a = PS.byId('${拖前.id}');
      return { n: PS.state.elements.length, 原: a ? a.x + ',' + a.y : '原件没了' };})()`, '撤销之后');
        record('一次 ⌥ 拖 = 一步历史：副本被撤掉、原件回到原位',
          撤销.n === 拖前.n && 撤销.原 === 拖前.x + ',' + 拖前.y, JSON.stringify(撤销));

        /* ⌥ 起手会把选中收到组内单件，所以拖组里一件时副本必须独立出去，
           不能挂进原组当新成员 */
        await evalIn(cdp, `(function(){PS.commands.insertRect();PS.commands.insertRect();
      PS.setSelection(PS.state.elements.map(function (e) { return e.id; }));
      PS.group(); return PS.state.elements.length;})()`, '再插两个矩形并整组编组');
        await sleep(250);
        const 组前 = await evalIn(cdp, `(function(){var e = PS.state.elements[0];
      var r = PS.view.nodeOf(e.id).getBoundingClientRect();
      return { n: PS.state.elements.length, 位置: PS.state.elements.map(function (x) { return x.x + ',' + x.y; }),
        p: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } };})()`, '拖组内一件之前');
        await realDrag(cdp, 组前.p, { x: 组前.p.x + 70, y: 组前.p.y - 40 }, 1);
        const 组后 = await evalIn(cdp, `(function(){var a = PS.state.elements[0];
      var 副本 = PS.state.elements.filter(function (e) { return !e.g; });
      return { n: PS.state.elements.length, 原位置: PS.state.elements.slice(0, ${组前.n}).map(function (x) { return x.x + ',' + x.y; }),
        原组件数: PS.idsOfGroup(a.g).length, 副本数: 副本.length, 副本带组: 副本.length ? !!副本[0].g : null,
        sel: PS.selIds.length };})()`, '拖完组内一件');
        record('⌥ 拖组内一件：副本独立不成组，原组件数与原件位置都没变',
          组后.n === 组前.n + 1 && 组后.副本数 === 1 && 组后.副本带组 === false &&
          组后.原组件数 === 组前.n && 组后.原位置.join('|') === 组前.位置.join('|'),
          JSON.stringify(组后));
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 27. 侧栏「插入」标题撤掉常显、宽高并一行、对齐换图标 --- */

    if (want('27')) {
        await scene();
        console.log('\n[27] 侧栏常显 / 宽高一行 / 对齐图标');
        const 侧栏常显 = await evalIn(cdp, `(function () {
      var btns = [].slice.call(document.querySelectorAll('#toolbar .tool-btn'));
      var svg = btns[0].querySelector('svg').getBoundingClientRect();
      return {
        标题没了: document.querySelectorAll('#toolbar .tool-group-title').length,
        项数: btns.length,
        全可见: btns.every(function (b) { var r = b.getBoundingClientRect();
          return b.offsetParent !== null && r.height > 20 && r.width > 20; }),
        宽: Math.round(document.getElementById('toolbar').getBoundingClientRect().width),
        图标: Math.round(svg.width) + 'x' + Math.round(svg.height),
        溢出: btns.filter(function (b) { return b.scrollWidth > b.clientWidth + 1; })
          .map(function (b) { return b.textContent; }).join('/')
      };
    })()`, '侧栏常显');
        record('「插入」标题撤掉后六项常显（没有折叠开关），侧栏 70px、图标 24px、不挤字',
          侧栏常显.标题没了 === 0 && 侧栏常显.项数 === 6 && 侧栏常显.全可见 && 侧栏常显.宽 === 70 &&
          侧栏常显.图标 === '24x24' && 侧栏常显.溢出 === '', JSON.stringify(侧栏常显));

        const 宽高 = await evalIn(cdp, `(function () {
      var w = document.getElementById('canvas-w'), h = document.getElementById('canvas-h');
      var rw = w.getBoundingClientRect(), rh = h.getBoundingClientRect();
      return { 同一行: Math.abs(rw.top - rh.top) < 2, 并排: rw.right < rh.left,
        角标: [].slice.call(document.querySelectorAll('#canvas-sec .ip-pair .u'))
          .map(function (u) { return u.dataset.u; }).join('/'),
        行数: document.querySelectorAll('#canvas-sec .tf-row').length,
        值: w.value + ',' + h.value };
    })()`, '宽高一行');
        record('画布宽/高并成一行：照「坐标」那行的 pair 结构，后缀角标 宽/高，表单四行变三行',
          宽高.同一行 && 宽高.并排 && 宽高.角标 === '宽/高' && 宽高.行数 === 3, JSON.stringify(宽高));

        /* 真键盘敲进新行里的两个框：并成一行只是改了 DOM 结构，提交链不能跟着断 */
        const 宽高点 = await evalIn(cdp, `(function () {
      function c(id) { var r = document.getElementById(id).getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; }
      return { w: c('canvas-w'), h: c('canvas-h') };
    })()`, '宽高框中心');
        await typeSize(cdp, 宽高点.w, '820');
        const 新宽 = await evalIn(cdp, `PS.state.canvas.width`, '敲完宽');
        await typeSize(cdp, 宽高点.h, '640');
        const 新高 = await evalIn(cdp, `(function(){return [PS.state.canvas.width, PS.state.canvas.height,
      document.getElementById('canvas-w').value].join(',');})()`, '敲完高');
        record('新行里的宽/高用真键盘改，画布跟着走（宽不串到高框、值不回显成残留）',
          新宽 === 820 && 新高 === '820,640,820', `${新宽} / ${新高}`);

        await evalIn(cdp, `(function () {
      PS.commands.insertRect(); PS.commands.insertRect(); PS.commands.insertRect();
      var es = PS.state.elements;
      es[0].x = 100; es[0].y = 100; es[1].x = 250; es[1].y = 250; es[2].x = 400; es[2].y = 400;
      PS.view.renderAll(); PS.setSelection(es.map(function (e) { return e.id; }));
      /* 错位是直接改模型的，不提交进历史的话「对齐前」那一步的快照还是 insertRect 的落点，
         下面撤两步撤到的就不是这个基线 */
      PS.history.commit();
      return 1;
    })()`, '三个错位矩形并多选');
        await sleep(400);
        const 对齐条 = await evalIn(cdp, `(function () {
      var bs = [].slice.call(document.querySelectorAll('#insp-body .ip-align button'));
      return { 个数: bs.length, 文字: bs.map(function (b) { return b.textContent.trim(); }).join('|'),
        图标: bs.every(function (b) { return !!b.querySelector('svg'); }),
        提示: bs.map(function (b) { return b.title; }).join('/'),
        键: bs.map(function (b) { return b.dataset.align; }).join('/'),
        溢出: bs.filter(function (b) { return b.scrollWidth > b.clientWidth + 1; }).length,
        中心: bs.map(function (b) { var r = b.getBoundingClientRect();
          return { k: b.dataset.align, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; }) };
    })()`, '对齐图标条');
        record('对齐换成六个图标按钮：不带文字、名称只留在 title、顺序还是左中右顶垂直底、一排放得下',
          对齐条.个数 === 6 && 对齐条.文字 === '|||||' && 对齐条.图标 === true && 对齐条.溢出 === 0 &&
          对齐条.键 === 'left/hcenter/right/top/vcenter/bottom' &&
          /左对齐\/水平居中\/右对齐\/顶对齐\/垂直居中\/底对齐/.test(对齐条.提示), JSON.stringify(对齐条));

        async function 点对齐(k) {
          const t = 对齐条.中心.filter(function (o) { return o.k === k; })[0];
          await realClick(cdp, t.x, t.y);
          await sleep(250);
          return evalIn(cdp, `(function(){var e=PS.state.elements;return {
        xs: e.map(function (x) { return x.x; }).join(','),
        ys: e.map(function (x) { return x.y; }).join(',')};})()`, '点完 ' + k);
        }
        const 左 = await 点对齐('left');
        record('真鼠标点「左对齐」图标：三个元素 x 全贴到最左，y 一个没动',
          左.xs === '100,100,100' && 左.ys === '100,250,400', JSON.stringify(左));
        const 垂中 = await 点对齐('vcenter');
        record('真鼠标点「垂直居中」图标：三个元素 y 落到同一条中线',
          new Set(垂中.ys.split(',')).size === 1 && 垂中.ys !== '100,250,400', JSON.stringify(垂中));
        const 撤两次 = await evalIn(cdp, `(function(){PS.history.undo();PS.history.undo();
      return PS.state.elements.map(function (e) { return e.x + ',' + e.y; }).join('|');})()`, '撤销两步');
        record('两次对齐各占一步撤销：撤两步回到对齐前的位置',
          撤两次 === '100,100|250,250|400,400', 撤两次);
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 28. 「启用」勾选挪到分区标题右边（描边 / 阴影），未启用时标题不给点 --- */

    if (want('28')) {
        await scene();
        console.log('\n[28] 描边 / 阴影的「启用」上到标题行');
        await evalIn(cdp, `(function(){PS.newState();PS.view.renderAll();PS.commands.insertRect();
      PS.select(PS.state.elements[0].id);return 1;})()`, '插一个矩形并单选');
        await sleep(450);
        const 读启用 = `(function (名) {
      var t = [].slice.call(document.querySelectorAll('#insp-body .insp-sec-title'))
        .filter(function (x) { return x.textContent.trim() === 名; })[0];
      if (!t) return { 有分区: false };
      var sec = t.closest('.insp-sec'), head = sec.querySelector('.insp-sec-head');
      var lab = head ? [].slice.call(head.querySelectorAll('.ip-check')).filter(function (l) {
        return /启用/.test(l.textContent); })[0] : null;
      var 正文里的 = [].slice.call(sec.querySelectorAll('.ip-check'))
        .filter(function (l) { return !head || !head.contains(l); });
      var r = { 有分区: true, 在标题行: !!lab, 文字: lab ? lab.textContent.trim() : 正文里的.length ? 正文里的[0].textContent.trim() : '',
        正文残留勾选: 正文里的.length, 已折叠: sec.classList.contains('collapsed'), 标题可点: !t.disabled };
      var tr = t.getBoundingClientRect();
      r.标题中心 = { x: Math.round(tr.left + tr.width / 2), y: Math.round(tr.top + tr.height / 2) };
      if (lab) {
        var cr = lab.querySelector('input').getBoundingClientRect();
        r.同一行 = Math.abs((tr.top + tr.height / 2) - (cr.top + cr.height / 2)) < 8;
        r.在标题右侧 = cr.left > tr.right - 4;
        r.勾选左 = Math.round(cr.left);
        r.中心 = { x: Math.round(cr.left + cr.width / 2), y: Math.round(cr.top + cr.height / 2) };
      }
      return r;
    })`;
        const 描边位 = await evalIn(cdp, `(${读启用})('描边')`, '描边');
        const 阴影位 = await evalIn(cdp, `(${读启用})('阴影')`, '阴影');
        const 控件列 = await evalIn(cdp, `(function(){var t=[].slice.call(document.querySelectorAll('#insp-body .insp-sec-title'))
      .filter(function(x){return x.textContent.trim()==='填充';})[0];
      var c=t.closest('.insp-sec').querySelector('.ip-row .fp-trigger, .ip-row input');
      return Math.round(c.getBoundingClientRect().left);})()`, '上面控件的起始线');
        record('「描边」的启用勾选在标题同一行、标题右侧，正文里不再占一行',
          描边位.有分区 && 描边位.在标题行 && 描边位.文字 === '启用' && 描边位.同一行 && 描边位.在标题右侧 &&
          描边位.正文残留勾选 === 0, JSON.stringify(描边位));
        record('「启用」不顶到面板最右，而是落在上面「颜色」控件那条起始线上',
          Math.abs(描边位.勾选左 - 控件列) <= 1 && Math.abs(阴影位.勾选左 - 控件列) <= 1,
          JSON.stringify({ 起始线: 控件列, 描边: 描边位.勾选左, 阴影: 阴影位.勾选左 }));
        record('「阴影」同款：文字从「启用阴影」缩成「启用」',
          阴影位.有分区 && 阴影位.在标题行 && 阴影位.文字 === '启用' && 阴影位.同一行 && 阴影位.在标题右侧 &&
          阴影位.正文残留勾选 === 0, JSON.stringify(阴影位));
        /* 没启用就没有参数可看，展开收起是空转 → 默认收起 + 标题 disabled */
        record('未启用的分区默认收起、标题不给点（描边和阴影都是）',
          描边位.已折叠 && !描边位.标题可点 && 阴影位.已折叠 && !阴影位.标题可点,
          JSON.stringify({ 描边: [描边位.已折叠, 描边位.标题可点], 阴影: [阴影位.已折叠, 阴影位.标题可点] }));
        /* 真鼠标去点收起状态的标题：整块标题（含箭头）都不该有反应 */
        await realClick(cdp, 描边位.标题中心.x, 描边位.标题中心.y);
        await sleep(250);
        const 点标题后 = await evalIn(cdp, `(${读启用})('描边')`, '未启用时真点标题');
        record('未启用时真鼠标点标题：不展开、开关也不被带着打开',
          点标题后.已折叠 && !点标题后.标题可点 && 点标题后.正文残留勾选 === 0,
          JSON.stringify(点标题后));

        /* 真鼠标点标题行里的勾选：开 = 展开，参数行出现 */
        await realClick(cdp, 描边位.中心.x, 描边位.中心.y);
        await sleep(400);
        const 开后 = await evalIn(cdp, `(function(){var e=PS.byId(PS.sel);
      var 参数=[].slice.call(document.querySelectorAll('#insp-body .ip-row')).filter(function(r){
        return /描边/.test(r.closest('.insp-sec').querySelector('.insp-sec-title').textContent);});
      var r=(${读启用})('描边');
      r.开=e.stroke.on; r.参数行=参数.length;
      r.可见=参数.every(function(x){return x.getBoundingClientRect().height>0;});
      return r;})()`, '点开描边');
        record('真鼠标点「启用」→ stroke.on 为真，颜色+粗细并成的那一行出现并可见，分区跟着展开',
          开后.开 === true && 开后.参数行 === 1 && 开后.可见 && !开后.已折叠 && 开后.标题可点,
          JSON.stringify(开后));
        /* 展开之后开合权交回标题：真鼠标点标题收得掉，再点展得开 */
        await realClick(cdp, 开后.标题中心.x, 开后.标题中心.y);
        await sleep(250);
        const 手动收起 = await evalIn(cdp, `(function(){var r=(${读启用})('描边');
      var sec=[].slice.call(document.querySelectorAll('#insp-body .insp-sec-title'))
        .filter(function(x){return x.textContent.trim()==='描边';})[0].closest('.insp-sec');
      r.参数高=Math.round(sec.querySelector('.ip-row').getBoundingClientRect().height);return r;})()`, '启用后真点标题');
        record('启用后标题恢复可点：真鼠标点标题收起正文，「启用」仍常显在标题行',
          手动收起.已折叠 && 手动收起.参数高 === 0 && 手动收起.在标题行 && 手动收起.正文残留勾选 === 0,
          JSON.stringify(手动收起));
        await realClick(cdp, 手动收起.标题中心.x, 手动收起.标题中心.y);
        await sleep(250);
        const 手动展开 = await evalIn(cdp, `(${读启用})('描边')`, '再点标题展开');
        record('收起后再点标题又展开（开合权确实在标题手上）', !手动展开.已折叠, JSON.stringify(手动展开));
        /* 取消勾选 → 强制回到收起 + 标题再次不给点 */
        await realClick(cdp, 手动展开.中心.x, 手动展开.中心.y);
        await sleep(400);
        const 关后 = await evalIn(cdp, `(function(){var r=(${读启用})('描边');
      r.开=PS.byId(PS.sel).stroke.on; return r;})()`, '取消勾选');
        record('取消「启用」→ 开关转真为假、分区强制收起、标题重新不给点',
          关后.开 === false && 关后.已折叠 && !关后.标题可点, JSON.stringify(关后));
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 29. 旋转+圆角并一行、阴影四行变三行；文字面板撤提示、对齐行留气口 --- */

    if (want('29')) {
        await scene();
        console.log('\n[29] 变换行并格 + 阴影并行 + 文字面板留白与提示');
        const 行读 = `(function (行名, 角) {
      var r = [].slice.call(document.querySelectorAll('#insp-body .ip-row'))
        .filter(function (x) { var l = x.querySelector('.lab'); return l && l.textContent.trim() === 行名; })[0];
      if (!r) return { 有: false };
      var sec = r.closest('.insp-sec');
      var us = [].slice.call(r.querySelectorAll('.ip-pair .u'));
      var u = 角 ? us.filter(function (x) { return x.dataset.u === 角; })[0] : (us[0] || null);
      var i = u ? u.querySelector('input') : r.querySelector('input');
      if (!i) return { 有: false };
      var b = i.getBoundingClientRect();
      return { 有: true, 分区: sec.querySelector('.insp-sec-title').textContent.trim(),
        角标: us.map(function (x) { return x.dataset.u; }).join('/'),
        控件: r.querySelectorAll('input').length, 值: i.value, 上限: i.max,
        中心: { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } };
    })`;
        await evalIn(cdp, `(function(){PS.newState();PS.view.renderAll();PS.commands.insertRect();
      var e=PS.byId(PS.state.elements[0].id); e.radius=12; PS.view.updateEl(e.id);
      PS.select(e.id);return 1;})()`, '插矩形并给圆角 12');
        await sleep(450);
        const 圆角格 = await evalIn(cdp, `(${行读})('变换','圆')`, '读圆角格');
        const 旋转格 = await evalIn(cdp, `(${行读})('变换','旋')`, '读旋转格');
        const 上限对 = await evalIn(cdp, `(function(){var e=PS.byId(PS.sel);
      return Math.round(Math.min(e.w, e.h) / 2);})()`, '算短边一半');
        record('旋转和圆角并成「变换」一行：两个格子、角标 旋/圆、圆角回显 12、上限仍是短边一半',
          圆角格.有 && 旋转格.有 && 圆角格.分区 === '位置与尺寸' && 圆角格.角标 === '旋/圆' &&
          圆角格.控件 === 2 && 圆角格.值 === '12' && Number(圆角格.上限) === 上限对,
          JSON.stringify({ 圆: 圆角格, 旋: 旋转格.值, 上限: 圆角格.上限, 应为: 上限对 }));
        const 独立圆角 = await evalIn(cdp, `(function(){return [].slice.call(
      document.querySelectorAll('#insp-body .insp-sec-title')).filter(function(t){
      return t.textContent.trim()==='圆角';}).length;})()`, '还有没有圆角分区');
        const 半径行 = await evalIn(cdp, `(${行读})('半径')`, '读半径行');
        const 旋转独行的 = await evalIn(cdp, `(${行读})('旋转')`, '读独立旋转行');
        record('旧的「圆角」分区、「半径」行、单占一行的「旋转」都没了',
          独立圆角 === 0 && !半径行.有 && !旋转独行的.有,
          JSON.stringify({ 分区: 独立圆角, 半径: 半径行.有, 旋转独行: 旋转独行的.有 }));
        /* 真键盘改圆角：写进模型、画到节点上、算一步撤销 */
        await typeSize(cdp, { x: 圆角格.中心.x, y: 圆角格.中心.y }, 30);
        await sleep(400);
        const 改完 = await evalIn(cdp, `(function(){var e=PS.byId(PS.sel);
      var n=PS.view.nodeOf(e.id);
      return {半径:e.radius, 旋转:e.rotation, 节点:n?getComputedStyle(n).borderRadius:''};})()`, '真键盘改圆角');
        record('真键盘在圆角格里敲 30 → 模型和节点都跟上了，旋转那位没被带着动',
          改完.半径 === 30 && /30px/.test(改完.节点) && 改完.旋转 === 0, JSON.stringify(改完));
        await evalIn(cdp, `PS.history.undo();1`, '撤一步');
        await sleep(350);
        const 撤圆角 = await evalIn(cdp, `(function(){var e=PS.byId(PS.sel);var n=PS.view.nodeOf(e.id);
      return {半径:e.radius, 节点:n?getComputedStyle(n).borderRadius:''};})()`, '撤销圆角');
        record('一次圆角改动占一步撤销：撤回去还是 12', 撤圆角.半径 === 12 && /12px/.test(撤圆角.节点), JSON.stringify(撤圆角));
        /* 同一行的另一个格子：敲旋转只动 rotation，圆角不串味 */
        await typeSize(cdp, { x: 旋转格.中心.x, y: 旋转格.中心.y }, 45);
        await sleep(400);
        const 串味 = await evalIn(cdp, `(function(){var e=PS.byId(PS.sel);
      return {旋转:e.rotation, 半径:e.radius};})()`, '真键盘改旋转');
        record('并成一行后两个格子各管各的：在旋转格敲 45 → rotation 45、radius 还是 12',
          串味.旋转 === 45 && 串味.半径 === 12, JSON.stringify(串味));
        /* 阴影：颜色+模糊并一行之后正文只剩三行 */
        await evalIn(cdp, `(function(){var e=PS.byId(PS.sel);e.shadow.on=true;PS.view.updateEl(e.id);
      PS.bus.emit('inspector-refresh');return 1;})()`, '开阴影');
        await sleep(450);
        const 阴影行 = await evalIn(cdp, `(function(){var t=[].slice.call(document.querySelectorAll('#insp-body .insp-sec-title'))
      .filter(function(x){return x.textContent.trim()==='阴影';})[0];
      var rows=[].slice.call(t.closest('.insp-sec').querySelectorAll('.ip-row'));
      return {行数:rows.length, 行名:rows.map(function(r){return r.querySelector('.lab').textContent.trim();}).join('/'),
        角标:rows.map(function(r){var u=r.querySelector('.ip-pair .u');return u&&u.dataset.u?u.dataset.u:'';}).join('/')};})()`, '数阴影的行');
        record('阴影：颜色和模糊并成一行，正文从四行降到三行',
          阴影行.行数 === 3 && 阴影行.行名 === '颜色/浓度/偏移', JSON.stringify(阴影行));
        /* 矢量形状元素不该有「变换」这一行（它自带形状参数），仍给单独的旋转 */
        await evalIn(cdp, CLEAR, '收尾清场');
        await sleep(200);
        await evalIn(cdp, `(function(){PS.newState();PS.view.renderAll();PS.shape.insert('rrect');
      var a=PS.state.elements; PS.select(a[a.length-1].id);
      return {形状:!!PS.byId(PS.sel).shape, 个数:a.length};})()`, '插矢量形状');
        await sleep(450);
        const 形状变换 = await evalIn(cdp, `(${行读})('变换','圆')`, '形状元素读变换行');
        const 形状旋转 = await evalIn(cdp, `(${行读})('旋转')`, '形状元素读旋转行');
        record('矢量形状元素只给单独的「旋转」，不给并了圆角的「变换」行',
          !形状变换.有 && 形状旋转.有, JSON.stringify({ 变换: 形状变换.有, 旋转: 形状旋转.有 }));
        /* 文字面板：提示段撤掉，对齐行和行距行之间留出间距 */
        await evalIn(cdp, CLEAR, '收尾清场');
        await sleep(200);
        await evalIn(cdp, `(function(){PS.newState();PS.view.renderAll();PS.commands.insertText();
      var a=PS.state.elements; PS.select(a[a.length-1].id); return a.length;})()`, '插一个文字');
        await sleep(450);
        const 文字面板 = await evalIn(cdp, `(function(){
      var body=document.querySelector('#insp-body');
      var 提示=[].slice.call(body.querySelectorAll('div')).filter(function(d){
        return d.children.length===0 && /提示：/.test(d.textContent);});
      var 行=[].slice.call(body.querySelectorAll('.ip-actions'));
      var 对齐=行.filter(function(r){return /两端/.test(r.textContent);})[0];
      var 行距行=[].slice.call(body.querySelectorAll('.ip-row')).filter(function(r){
        var l=r.querySelector('.lab'); return l && l.textContent.trim()==='行距';})[0];
      var 加粗行=行.filter(function(r){return r!==对齐;})[0];
      function gap(a,b){ if(!a||!b) return -1;
        return Math.round(b.getBoundingClientRect().top - a.getBoundingClientRect().bottom); }
      return {提示段:提示.length, 提示文字:提示.length?提示[0].textContent.slice(0,10):'',
        对齐到行距:gap(对齐,行距行), 按钮两行之间:gap(加粗行,对齐)};})()`, '读文字面板');
        record('文字面板那段常驻「提示：双击文字进入编辑…」没了',
          文字面板.提示段 === 0, JSON.stringify(文字面板));
        record('「左中右」行和「行距」行之间留出成行间距，B/I/U/S 与对齐两行仍是一组',
          文字面板.对齐到行距 >= 8 && 文字面板.按钮两行之间 < 8, JSON.stringify(文字面板));
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 30. 图片面板撤提示 + 三个按钮进「编辑」行；PNG 阴影跟着轮廓走 --- */

    if (want('30')) {
        await scene();
        console.log('\n[30] 图片面板「编辑」行 + PNG 阴影跟轮廓');
        await evalIn(cdp, CLEAR, '清场');
        await sleep(200);
        /* 红圆 + 四角全透明的 200×200 PNG，摆在画布 (300,200)。
           阴影参数在这里钉死（偏移 0/20、模糊 2、六成黑），下面导出的三个取样点才是算得出来的；
           on 留假，勾「启用」那一下必须是真的鼠标点的 */
        const 插圆 = `(function(){PS.newState();PS.view.renderAll();
      var c=document.createElement('canvas'); c.width=200; c.height=200;
      var g=c.getContext('2d'); g.fillStyle='#e8413f';
      g.beginPath(); g.arc(100,100,95,0,Math.PI*2); g.fill();
      var el=PS.add(PS.makeImage({src:c.toDataURL('image/png'),imgW:200,imgH:200,w:200,h:200,x:300,y:200}));
      el.shadow={on:false,color:'#000000',opacity:0.6,x:0,y:20,blur:2};
      PS.view.renderAll(); PS.select(el.id);
      /* PS.add 只推进数组、不压历史（真从侧栏插入才走 commit），这里补一次基线，
         否则下面「撤一步」退到的是这张图还没插进来的空画布 */
      PS.history.commit(); return {id:el.id, 源长:el.src.length};})()`;
        const 圆 = await evalIn(cdp, 插圆, '插透明圆 PNG');
        await sleep(450);
        const 行读27 = `(function (行名) {
      var r = [].slice.call(document.querySelectorAll('#insp-body .ip-row'))
        .filter(function (x) { var l = x.querySelector('.lab'); return l && l.textContent.trim() === 行名; })[0];
      if (!r) return { 有: false };
      var b = [].slice.call(r.querySelectorAll('button'));
      var 首 = b[0] || r.querySelector('span:not(.lab), input');
      var 顶 = b.map(function (x) { return Math.round(x.getBoundingClientRect().top); });
      return { 有: true, 分区: r.closest('.insp-sec').querySelector('.insp-sec-title').textContent.trim(),
        按钮: b.map(function (x) { return x.textContent.trim(); }),
        同行: 顶.length < 2 || Math.max.apply(null, 顶) === Math.min.apply(null, 顶),
        左: Math.round(首.getBoundingClientRect().left) };
    })`;
        const 钮心 = `(function (第几个) {
      var r = [].slice.call(document.querySelectorAll('#insp-body .ip-row'))
        .filter(function (x) { var l = x.querySelector('.lab'); return l && l.textContent.trim() === '编辑'; })[0];
      var b = r.querySelectorAll('button')[第几个]; var t = b.getBoundingClientRect();
      return { x: Math.round(t.left + t.width / 2), y: Math.round(t.top + t.height / 2) }; })`;
        const 图提示 = await evalIn(cdp, `(function(){return [].slice.call(document.querySelectorAll('#insp-body div'))
      .filter(function(d){return d.children.length===0 && /提示：/.test(d.textContent);})
      .map(function(d){return d.textContent.slice(0,12);});})()`, '数提示段');
        const 原行 = await evalIn(cdp, `(${行读27})('原图')`, '读原图行');
        const 编行 = await evalIn(cdp, `(${行读27})('编辑')`, '读编辑行');
        record('图片面板那段常驻「提示：双击图片直接进入裁剪…」没了',
          图提示.length === 0, JSON.stringify(图提示));
        record('三个操作并进带行名「编辑」的一行，跟上面「原图」的值同一条起始线',
          编行.有 && 编行.分区 === '图片' && 编行.同行 && 编行.左 === 原行.左,
          JSON.stringify({ 原图左: 原行.左, 编辑左: 编行.左, 同行: 编行.同行, 分区: 编行.分区 }));
        record('按钮文案收成两个字：裁剪 / 编辑 / 替换',
          JSON.stringify(编行.按钮) === JSON.stringify(['裁剪', '编辑', '替换']), JSON.stringify(编行.按钮));
        /* 「透明」原来单占一个「外观」分区（就一行太碎），现在搬进「图片」的编辑行下面 */
        const 透明行 = await evalIn(cdp, `(function(){
      var r=[].slice.call(document.querySelectorAll('#insp-body .ip-row')).filter(function(x){
        var l=x.querySelector('.lab'); return l && l.textContent.trim()==='透明';})[0];
      if(!r) return {有:false};
      var sec=r.closest('.insp-sec');
      var rows=[].slice.call(sec.querySelectorAll('.ip-row'));
      var sl=r.querySelector('input[type=range]'); var b=sl.getBoundingClientRect();
      return { 有: true, 分区: sec.querySelector('.insp-sec-title').textContent.trim(),
        上一行: rows.indexOf(r) ? rows[rows.indexOf(r)-1].querySelector('.lab').textContent.trim() : '',
        中心: { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) },
        左端: { x: Math.round(b.left + 3), y: Math.round(b.top + b.height / 2) } };})()`, '读透明行');
        const 外观分区 = await evalIn(cdp, `(function(){return [].slice.call(
      document.querySelectorAll('#insp-body .insp-sec-title')).filter(function(t){
      return t.textContent.trim()==='外观';}).length;})()`, '还有没有外观分区');
        record('「透明」搬进「图片」分区、就在「编辑」行下面，「外观」这个分区整个没了',
          透明行.有 && 透明行.分区 === '图片' && 透明行.上一行 === '编辑' && 外观分区 === 0,
          JSON.stringify({ 有: 透明行.有, 分区: 透明行.分区, 上一行: 透明行.上一行, 外观: 外观分区 }));
        /* 搬分区不能把控件拖坏：真鼠标拖着走，一次拖动只占一步撤销 */
        const 透前 = await evalIn(cdp, `(function(){return {值:PS.byId(${JSON.stringify(圆.id)}).opacity,
      步:PS.history.stats().undo};})()`, '拖之前');
        await realDrag(cdp, 透明行.中心, 透明行.左端);
        await sleep(400);
        const 透完 = await evalIn(cdp, `(function(){var e=PS.byId(${JSON.stringify(圆.id)});
      return {值:e.opacity, 节点:parseFloat(getComputedStyle(PS.view.nodeOf(e.id)).opacity),
        步:PS.history.stats().undo};})()`, '真拖透明滑杆');
        record('真鼠标拖动「透明」滑杆 → 模型和节点都跟上，且一次拖动只压一步撤销',
          透完.值 < 0.15 && Math.abs(透完.节点 - 透完.值) < 0.02 && 透完.步 === 透前.步 + 1,
          JSON.stringify({ 前: 透前, 后: 透完 }));
        await evalIn(cdp, `PS.history.undo();1`, '撤回透明');
        await sleep(350);
        const 撤透 = await evalIn(cdp, `(function(){return PS.byId(${JSON.stringify(圆.id)}).opacity;})()`, '撤销透明');
        record('撤一步回到拖之前那个值', Math.abs(撤透 - 透前.值) < 0.02, 撤透 + ' vs ' + 透前.值);
        /* 矩形 / 文字的「透明」不在这一节里，不该被牵连 */
        const 矩形透明 = await evalIn(cdp, `(function(){PS.commands.insertRect();
      var a=PS.state.elements, e=PS.byId(a[a.length-1].id); PS.select(e.id); return e.id;})()`, '选中矩形');
        await sleep(450);
        const 矩形行 = await evalIn(cdp, `(function(){
      var r=[].slice.call(document.querySelectorAll('#insp-body .ip-row')).filter(function(x){
        var l=x.querySelector('.lab'); return l && l.textContent.trim()==='透明';})[0];
      if(!r) return {有:false};
      var 外=[].slice.call(document.querySelectorAll('#insp-body .insp-sec-title'))
        .filter(function(t){return t.textContent.trim()==='外观';}).length;
      return {有:true, 分区:r.closest('.insp-sec').querySelector('.insp-sec-title').textContent.trim(), 外观:外};})()`, '读矩形的透明行');
        record('矩形元素的「透明」还在它自己那一节（颜色下面），没跟着图片搬家',
          矩形行.有 && 矩形行.分区 !== '图片' && 矩形行.外观 === 0, JSON.stringify(矩形行));
        /* 下面还要真点图片面板上的按钮，把选中还给那张图 */
        await evalIn(cdp, `PS.select(${JSON.stringify(圆.id)});1`, '选中回到图片');
        await sleep(450);

        /* 真鼠标点前两个：改名不能把功能点丢 */
        let 点 = await evalIn(cdp, `(${钮心})(0)`, '找裁剪按钮');
        await realClick(cdp, 点.x, 点.y);
        await sleep(400);
        const 裁 = await evalIn(cdp, `(function(){return {裁剪:PS.crop.isActive(),像素:PS.pixel.isActive()};})()`, '点裁剪后');
        record('真鼠标点「裁剪」→ 进裁剪模式（文案缩了，功能没丢）',
          裁.裁剪 === true && 裁.像素 === false, JSON.stringify(裁));
        await evalIn(cdp, `PS.crop.cancel();1`, '退裁剪');
        await sleep(400);
        点 = await evalIn(cdp, `(${钮心})(1)`, '找编辑按钮');
        await realClick(cdp, 点.x, 点.y);
        await sleep(400);
        const 像 = await evalIn(cdp, `(function(){return {像素:PS.pixel.isActive(),裁剪:PS.crop.isActive()};})()`, '点编辑后');
        record('真鼠标点「编辑」（原「像素编辑」）→ 进像素编辑',
          像.像素 === true && 像.裁剪 === false, JSON.stringify(像));
        await evalIn(cdp, `(function(){if(PS.pixel.isActive())PS.pixel.cancel();return 1;})()`, '退像素');
        await sleep(400);
        /* 「替换」真点会弹系统文件框（headless 里能把后面整段 CDP 卡住），
           所以只拦下 input.click() 那一跳，剩下的流程照走：change → PS.image.replace */
        await evalIn(cdp, `(function(){window.__原click=HTMLInputElement.prototype.click;window.__捕获=null;
      HTMLInputElement.prototype.click=function(){
        if(this.type==='file'){window.__捕获=this;return;}
        return window.__原click.apply(this,arguments);};return 1;})()`, '装文件框拦截');
        点 = await evalIn(cdp, `(${钮心})(2)`, '找替换按钮');
        await realClick(cdp, 点.x, 点.y);
        await sleep(300);
        const 换 = await evalIn(cdp, `(function(){var 捕=window.__捕获;
      if(!捕){HTMLInputElement.prototype.click=window.__原click;return {弹出:false};}
      var c=document.createElement('canvas'); c.width=120; c.height=60;
      var g=c.getContext('2d'); g.fillStyle='#2f6bff'; g.fillRect(0,0,120,60);
      var bin=atob(c.toDataURL('image/png').split(',')[1]); var u8=new Uint8Array(bin.length);
      for(var i=0;i<bin.length;i++)u8[i]=bin.charCodeAt(i);
      var dt=new DataTransfer(); dt.items.add(new File([u8],'换掉的.png',{type:'image/png'}));
      Object.defineProperty(捕,'files',{value:dt.files,configurable:true});
      捕.dispatchEvent(new Event('change'));
      HTMLInputElement.prototype.click=window.__原click;   /* 打桩只服务这一条 */
      return {弹出:true};})()`, '喂文件给替换');
        await sleep(1200);
        const 换后 = await evalIn(cdp, `(function(){var e=PS.byId(${JSON.stringify(圆.id)});
      return {宽:e.imgW,高:e.imgH,变了:e.src.length!==${圆.源长}};})()`, '读替换后的原图');
        record('真鼠标点「替换」→ 走的是换原图那条路（新图 120×60 进模型、字节体换了）',
          换.弹出 === true && 换后.宽 === 120 && 换后.高 === 60 && 换后.变了,
          JSON.stringify(Object.assign({ 点击: 换 }, 换后)));
        /* 阴影：重新摆一张透明圆，真点「启用」，然后拿导出图当像素尺子 */
        await evalIn(cdp, CLEAR, '清场');
        await sleep(200);
        const 圆2 = await evalIn(cdp, 插圆, '再插一张透明圆');
        await sleep(450);
        const 勾位 = await evalIn(cdp, `(function(){var t=[].slice.call(document.querySelectorAll('#insp-body .insp-sec-title'))
      .filter(function(x){return x.textContent.trim()==='阴影';})[0];
      var i=t.closest('.insp-sec').querySelector('.ip-check input'); var r=i.getBoundingClientRect();
      return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};})()`, '找启用勾选');
        await realClick(cdp, 勾位.x, 勾位.y);
        await sleep(400);
        const 滤镜 = await evalIn(cdp, `(function(){var e=PS.byId(${JSON.stringify(圆2.id)});
      var cs=getComputedStyle(PS.view.nodeOf(e.id));
      return {开:e.shadow.on,阴影:cs.boxShadow,滤镜:cs.filter};})()`, '真点启用后');
        record('真鼠标勾「启用」→ 图片元素不再用 box-shadow，改用 drop-shadow（方影子就是它画出来的）',
          滤镜.开 === true && /drop-shadow/.test(滤镜.滤镜) && 滤镜.阴影 === 'none', JSON.stringify(滤镜));
        /* 元素盒 300..500 × 200..400，红圆心 (400,300) r95；阴影偏移 (0,20) 模糊 2
           A 在盒外左下角：方影子会压暗，跟着圆的轮廓到不了那儿
           B 在盒内、圆左下那块透明处：轮廓影子在那儿，box-shadow 在盒内根本不画
           C 在圆底正下方 12px：两种都有，钉住「阴影没被整个丢掉」 */
        const 出图 = await evalIn(cdp, `PS.exporter.png(1).then(function(url){
      if (!url) return { ok: false, why: 'png() 返回空' };
      return new Promise(function (r) {
        var im = new Image();
        im.onload = function () {
          var c = document.createElement('canvas');
          c.width = im.naturalWidth; c.height = im.naturalHeight;
          var g = c.getContext('2d'); g.drawImage(im, 0, 0);
          function px(x, y) { var d = g.getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; }
          r({ ok: true, A: px(306, 410), B: px(350, 390), C: px(400, 412),
            白底: px(50, 50), 圆心: px(400, 300) });
        };
        im.onerror = function () { r({ ok: false, why: '导出的 dataURL 自己加载不了' }); };
        im.src = url;
      });
    })`, '导出取阴影像素');
        const 暗 = (p) => p && p[0] < 200;
        record('导出图里方影子没了：盒子左下角那块（圆在那儿是透明的）保持白底',
          出图.ok === true && !暗(出图.A), 'A=' + JSON.stringify(出图.A) + ' vs 白底 ' + JSON.stringify(出图.白底) + (出图.why || ''));
        record('阴影跟着 PNG 轮廓走：盒内那块圆没覆盖的地方现在有影子',
          暗(出图.B), 'B=' + JSON.stringify(出图.B));
        record('阴影没被整个丢掉：圆底正下方仍压暗、圆心仍是红的',
          暗(出图.C) && 出图.圆心[0] > 180 && 出图.圆心[1] < 120,
          'C=' + JSON.stringify(出图.C) + ' 圆心=' + JSON.stringify(出图.圆心));
        /* 矩形元素不该被牵连：它没有透明通道，盒子本身就是形状 */
        const 矩形 = await evalIn(cdp, `(function(){PS.commands.insertRect();
      var a=PS.state.elements, e=PS.byId(a[a.length-1].id);
      e.shadow={on:true,color:'#000000',opacity:0.6,x:0,y:20,blur:2}; PS.view.updateEl(e.id);
      var cs=getComputedStyle(PS.view.nodeOf(e.id)); return {阴影:cs.boxShadow,滤镜:cs.filter};})()`, '矩形开阴影');
        record('矩形元素仍走 box-shadow，没跟着换成滤镜',
          /rgba/.test(矩形.阴影) && 矩形.滤镜 === 'none', JSON.stringify(矩形));
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 31. 形状：拖拽真的变形 + 双击换形状 + 透明与阴影 --- */

    if (want('31')) {
        await scene();
        console.log('\n[31] 形状变形 / 双击换形状 / 形状有透明与阴影');
        await evalIn(cdp, CLEAR, '清场');
        await sleep(200);
        /* 圆形固有 200×200，故意拉成 400×200：保比例居中的话画出来只有中间 184 宽 */
        const 形31 = await evalIn(cdp, `(function(){
      PS.newState(); PS.view.renderAll();
      var el = PS.shape.insert('circle');
      el.x = 300; el.y = 200; el.w = 400; el.h = 200;
      PS.shape.setFill(el, '#e8413f');
      el.shadow = { on: false, color: '#000000', opacity: 0.6, x: 0, y: 20, blur: 2 };
      PS.view.renderAll(); PS.select(el.id); PS.history.commit();
      return { id: el.id, 含none: /preserveAspectRatio/.test(el.src), 固有: [el.imgW, el.imgH] };})()`, '插圆形并拉扁');
        record('形状是带 shape 标记的图片元素，src 里写着 preserveAspectRatio="none"',
          形31.含none === true && 形31.固有[0] === 200 && 形31.固有[1] === 200, JSON.stringify(形31));

        /* 导出图当像素尺子：盒 300..700 × 200..400，扫中心横线 + 中线竖线 */
        const 画幅 = (行y, 列x) => `(function(){ return PS.exporter.png(1).then(function(url){ return new Promise(function(r){
      var im = new Image(); im.onload = function(){
        var c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
        var g = c.getContext('2d'); g.drawImage(im, 0, 0);
        function 有(p){ return p[0] < 230 || p[1] < 230 || p[2] < 230; }
        var a = null, b = null; for (var x = 100; x < 900; x++) { if (有(g.getImageData(x, ${行y}, 1, 1).data)) { if (a === null) a = x; b = x; } }
        var t = null, d = null; for (var y = 40; y < 600; y++) { if (有(g.getImageData(${列x}, y, 1, 1).data)) { if (t === null) t = y; d = y; } }
        r({ 宽: a === null ? 0 : b - a + 1, 高: t === null ? 0 : d - t + 1, 左: a, 右: b });
      }; im.onerror = function(){ r({ 宽: 0, 高: 0, 失败: 1 }); }; im.src = url; }); }); })()`;
        const 形画 = await evalIn(cdp, 画幅(300, 500), '量形状画出来多大');
        record('拉成 400×200 的形状，画出来的东西真的跟着变扁（宽高比 ≈ 2，不再是居中不涨）',
          形画.宽 > 340 && 形画.高 > 160 && 形画.高 < 210 && Math.abs(形画.宽 / 形画.高 - 2) < 0.25,
          JSON.stringify(形画) + ' 盒 400×200');
        await evalIn(cdp, `PS.shape.setFill(PS.byId(${JSON.stringify(形31.id)}), '#1fa15e');
      PS.view.updateEl(${JSON.stringify(形31.id)});1`, '拉扁后换主色');
        await sleep(400);
        const 换色画 = await evalIn(cdp, 画幅(300, 500), '换主色后再量');
        record('拉扁之后换主色，重生成的 src 仍然会变形（这条属性必须写在生成器里，不是补丁）',
          换色画.宽 > 340 && Math.abs(换色画.宽 / 换色画.高 - 2) < 0.25, JSON.stringify(换色画));

        /* 阴影：形状也该有，而且走 drop-shadow */
        const 形阴影钮 = await evalIn(cdp, `(function(){var t=[].slice.call(document.querySelectorAll('#insp-body .insp-sec-title'))
      .filter(function(x){return x.textContent.trim()==='阴影';})[0];
      var i=t&&t.closest('.insp-sec').querySelector('.ip-check input'); if(!i) return null;
      var r=i.getBoundingClientRect();
      return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};})()`, '找形状阴影启用');
        if (形阴影钮) await realClick(cdp, 形阴影钮.x, 形阴影钮.y);
        await sleep(400);
        const 形滤镜 = await evalIn(cdp, `(function(){var e=PS.byId(${JSON.stringify(形31.id)});
      var n=PS.view.nodeOf(e.id); var cs=n?getComputedStyle(n):null;
      return {开:e.shadow.on, 滤镜:cs?cs.filter:null, 阴影:cs?cs.boxShadow:null};})()`, '形状勾阴影后');
        record('形状勾「启用」阴影 → 走 drop-shadow 跟轮廓，不是方盒子',
          !!形阴影钮 && 形滤镜.开 === true && /drop-shadow/.test(String(形滤镜.滤镜)) && 形滤镜.阴影 === 'none',
          JSON.stringify(形滤镜) + ' 启用钮 ' + JSON.stringify(形阴影钮));

        const 形面板 = await evalIn(cdp, `(function(){
      var 节 = [].slice.call(document.querySelectorAll('#insp-body .insp-sec')).map(function(s){
        var t = s.querySelector('.insp-sec-title');
        return { 名: t ? t.textContent.trim() : '?',
          行: [].slice.call(s.querySelectorAll('.ip-row .lab')).map(function(l){ return l.textContent.trim(); }) };});
      var 形节 = 节.filter(function(x){ return x.名 === '图形'; })[0];
      var r = [].slice.call(document.querySelectorAll('#insp-body .ip-row')).filter(function(x){
        var l = x.querySelector('.lab'); return l && l.textContent.trim() === '透明'; })[0];
      var sl = r && r.querySelector('input[type=range]'); var b = sl && sl.getBoundingClientRect();
      return { 节名: 节.map(function(x){ return x.名; }), 形状行: 形节 ? 形节.行 : null,
        中心: b ? { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } : null,
        左端: b ? { x: Math.round(b.left + 3), y: Math.round(b.top + b.height / 2) } : null };})()`, '读形状面板');
        record('图形元素有「图形」这一节，里面是 填充 / 透明 两行（透明就挂在填充下面）',
          JSON.stringify(形面板.形状行) === JSON.stringify(['填充', '透明']), JSON.stringify(形面板.形状行));
        record('形状不给描边、但给阴影',
          形面板.节名.indexOf('描边') < 0 && 形面板.节名.indexOf('阴影') >= 0, JSON.stringify(形面板.节名));
        if (形面板.中心) await realDrag(cdp, 形面板.中心, 形面板.左端);
        await sleep(400);
        const 形透 = await evalIn(cdp, `(function(){var e=PS.byId(${JSON.stringify(形31.id)});
      var n=PS.view.nodeOf(e.id);
      return {值:e.opacity, 节点:n?parseFloat(getComputedStyle(n).opacity):null};})()`, '拖形状透明');
        record('真鼠标拖形状的「透明」→ 模型和节点都跟上了（新加的这行不是摆设）',
          !!形面板.中心 && 形透.值 < 0.15 && Math.abs(形透.节点 - 形透.值) < 0.02,
          JSON.stringify(形透) + ' 滑杆 ' + JSON.stringify(形面板.中心));

        /* 双击形状：开面板进替换态，不再偷偷进裁剪 */
        async function 真双击(x, y) {
          await mouseAt(cdp, 'mousePressed', x, y, 1); await mouseAt(cdp, 'mouseReleased', x, y, 1);
          await mouseAt(cdp, 'mousePressed', x, y, 2); await mouseAt(cdp, 'mouseReleased', x, y, 2);
        }
        const 形心 = await evalIn(cdp, `(function(){var r=PS.view.nodeOf(${JSON.stringify(形31.id)}).getBoundingClientRect();
      return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};})()`, '形状中心');
        await 真双击(形心.x, 形心.y);
        await sleep(500);
        const 双击形 = await evalIn(cdp, `(function(){var p=document.getElementById('shape-panel');
      return {开着: !p.hidden, 标题: p.querySelector('.tpl-head').firstChild.nodeValue,
        裁剪: PS.crop.isActive(), 像素: PS.pixel.isActive(),
        替换态: PS.shapePanel.replacing ? PS.shapePanel.replacing() : null,
        形状: PS.byId(${JSON.stringify(形31.id)}).shape.id};})()`, '双击形状后');
        record('真鼠标双击形状 → 开的是形状面板「替换为」态，没进裁剪也没进像素编辑',
          双击形.开着 === true && 双击形.标题 === '替换为' && 双击形.裁剪 === false &&
          双击形.像素 === false && 双击形.替换态 === 形31.id, JSON.stringify(双击形));
        const 星位 = await evalIn(cdp, `(function(){var b=[].slice.call(document.querySelectorAll('#shape-list .tpl-shape'))
      .filter(function(x){return x.title==='五角星';})[0]; var r=b.getBoundingClientRect();
      return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};})()`, '找五角星格子');
        await realClick(cdp, 星位.x, 星位.y);
        await sleep(500);
        const 换形后 = await evalIn(cdp, `(function(){var e=PS.byId(${JSON.stringify(形31.id)});
      return {形状:e.shape.id, 元素数:PS.state.elements.length, 位置:[e.x,e.y], 尺寸:[e.w,e.h],
        填充:e.shape.fill, 不透明:e.opacity, 阴影开:e.shadow.on, 固有:[e.imgW,e.imgH],
        面板关:document.getElementById('shape-panel').hidden};})()`, '替换态点五角星后');
        record('替换态点「五角星」→ 换的是当前这个元素：不新建，位置/尺寸/填充/透明/阴影全留着',
          换形后.形状 === 'star5' && 换形后.元素数 === 1 && 换形后.位置[0] === 300 && 换形后.尺寸[0] === 400 &&
          换形后.填充 === '#1fa15e' && 换形后.阴影开 === true && 换形后.面板关 === true, JSON.stringify(换形后));
        await evalIn(cdp, `PS.history.undo();1`, '撤回换形状');
        await sleep(400);
        const 撤形 = await evalIn(cdp, `(function(){var e=PS.byId(${JSON.stringify(形31.id)});
      return {形状:e.shape.id, 固有:[e.imgW,e.imgH]};})()`, '撤一步后');
        record('换形状算一步撤销：撤回去还是圆，固有尺寸也跟着回来',
          撤形.形状 === 'circle' && 撤形.固有[0] === 200, JSON.stringify(撤形));
        await 真双击(形心.x, 形心.y);
        await sleep(450);
        await realKey(cdp, 'Escape', 'Escape', 27, null, 0);
        await sleep(450);
        const 逃后 = await evalIn(cdp, `(function(){var p=document.getElementById('shape-panel');
      return {关:p.hidden, 形状:PS.byId(${JSON.stringify(形31.id)}).shape.id,
        元素数:PS.state.elements.length, 选中:PS.sel};})()`, '替换态按 Esc 后');
        record('替换态按真 Esc → 面板收起、形状没被换、没新建、选中还留在它身上',
          逃后.关 === true && 逃后.形状 === 'circle' && 逃后.元素数 === 1 && 逃后.选中 === 形31.id,
          JSON.stringify(逃后));

        /* 缩略图：src 现在会跟着盒子拉扁，面板格子靠 object-fit:contain 保住比例。
           量的是「画出来多大」，所以截一张真图再回灌进页面取样（canvas 直接 drawImage 那张
           SVG 不认 preserveAspectRatio，量出来是假结果） */
        await evalIn(cdp, `PS.shapePanel.open();1`, '开形状面板');
        await sleep(600);
        const 格位 = await evalIn(cdp, `(function(){var b=[].slice.call(document.querySelectorAll('#shape-list .tpl-shape'))
      .filter(function(x){return x.title==='椭圆';})[0];
      b.scrollIntoView({ block: 'center' });        /* 列表是滚动的，不在视野里就根本没画，量到的是隔壁 */
      var im=b.querySelector('img'); var r=im.getBoundingClientRect();
      return {x:Math.round(r.left), y:Math.round(r.top), w:Math.round(r.width), h:Math.round(r.height),
        fit:getComputedStyle(im).objectFit};})()`, '找椭圆格子');
        const 面板图 = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const 缩略 = await evalIn(cdp, `(function(){
      return new Promise(function(r){ var im = new Image(); im.onload = function(){
        var c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
        var g = c.getContext('2d'); g.drawImage(im, 0, 0);
        function 是墨(p){ return p[0] < 170 && p[1] < 170 && p[2] < 190; }   /* 格子里的图标是 #5b6472 */
        /* 截图按设备像素给，getBoundingClientRect 是 CSS px，不换算就扫到隔壁格子上 */
        var s = im.naturalWidth / window.innerWidth;
        var x0 = Math.round(${格位.x} * s), y0 = Math.round(${格位.y} * s);
        var x1 = x0 + Math.round(${格位.w} * s), y1 = y0 + Math.round(${格位.h} * s);
        var a = null, b = null, t = null, d = null;
        for (var y = y0; y < y1; y++) for (var x = x0; x < x1; x++) {
          var px = g.getImageData(x, y, 1, 1).data;
          /* 取 min/max：圆形这类东西按行扫，「最后一个有墨的 x」是底边的中部，不是最右 */
          if (是墨(px)) { if (a === null || x < a) a = x; if (b === null || x > b) b = x;
            if (t === null || y < t) t = y; if (d === null || y > d) d = y; }
        }
        r({ 格: [${格位.w}, ${格位.h}], 位: [${格位.x}, ${格位.y}], fit: ${JSON.stringify(格位.fit)},
          换算: [im.naturalWidth, window.innerWidth, +s.toFixed(3)],
          画出: a === null ? null : { 宽: b - a + 1, 高: d - t + 1 } });
      }; im.onerror = function(){ r({ 失败: 1 }); }; im.src = 'data:image/png;base64,${面板图.data}'; });})()`, '量缩略图');
        record('形状面板的缩略图没被拉扁：椭圆（固有 240×160）在方格里画出来仍是 1.5 的宽高比',
          !!缩略.画出 && Math.abs(缩略.画出.宽 / 缩略.画出.高 - 1.5) < 0.2, JSON.stringify(缩略));
        await evalIn(cdp, `PS.shapePanel.close();1`, '收形状面板');
        await sleep(300);

        /* 位图那条路不能跟着坏：双击普通图片仍然进裁剪。
           放在形状刚才那个位置（上面一层），双击点沿用已经验过的形心，别自己另找一个可能落在面板底下的坐标 */
        const 位图 = await evalIn(cdp, `(function(){
      var c=document.createElement('canvas'); c.width=120; c.height=80;
      var g=c.getContext('2d'); g.fillStyle='#2f6bff'; g.fillRect(0,0,120,80);
      var s=PS.byId(${JSON.stringify(形31.id)});
      var el=PS.add(PS.makeImage({src:c.toDataURL('image/png'),imgW:120,imgH:80,w:s.w,h:s.h,x:s.x,y:s.y}));
      PS.view.renderAll(); PS.select(el.id); PS.history.commit();
      var r=PS.view.nodeOf(el.id).getBoundingClientRect();
      var 点={x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};
      var hit=document.elementFromPoint(点.x, 点.y);
      return {id:el.id, 点:点, 命中:hit ? (hit.className || hit.tagName) : null};})()`, '插一张位图');
        await 真双击(位图.点.x, 位图.点.y);
        await sleep(500);
        const 双击图 = await evalIn(cdp, `(function(){return {裁剪:PS.crop.isActive(),
      命中:${JSON.stringify(位图.命中)},
      面板关:document.getElementById('shape-panel').hidden};})()`, '双击位图后');
        record('真鼠标双击普通图片仍然进裁剪（改掉的只有形状那一支）',
          双击图.裁剪 === true && 双击图.面板关 === true, JSON.stringify(双击图));
        await evalIn(cdp, `(function(){if(PS.crop.isActive())PS.crop.cancel();return 1;})()`, '退裁剪');
        await sleep(400);

        /* 用户已有项目里的形状：src 是改规则之前生成的，载入时必须补回来 */
        const 补回 = await evalIn(cdp, `(function(){
      var N='preserveAspectRatio%3D%22none%22';   /* 属性之间是 %20，它是最后一个属性、后面直接跟 %3E */
      var 旧 = PS.byId(${JSON.stringify(形31.id)}).src.replace(N + '%20', '').replace(N, '');
      var j = { canvas: JSON.parse(JSON.stringify(PS.state.canvas)), elements: [{
        id: 'shOld', type: 'image', x: 100, y: 100, w: 400, h: 200, rotation: 0, opacity: 1,
        src: 旧, srcId: 'old1', imgW: 200, imgH: 200, crop: { x: 0, y: 0, w: 200, h: 200 },
        stroke: { on: false, color: '#FFFFFF', width: 4 }, radius: 0,
        shadow: { on: false, color: '#000000', opacity: 0.25, blur: 16, x: 0, y: 6 },
        shape: { id: 'circle', color: '#2F6BFF', fill: '#2F6BFF' } }] };
      PS.load(JSON.stringify(j), function(){});
      var e = PS.byId('shOld');
      return { 旧串含none: /preserveAspectRatio/.test(旧), 补回: /preserveAspectRatio/.test(e.src),
        还是圆: e.shape.id === 'circle', 元素数: PS.state.elements.length };})()`, '载入一份老形状存档');
        record('老存档里没写 preserveAspectRatio 的形状，PS.load 时被重生成补回（用户已有项目也跟着修好）',
          补回.旧串含none === false && 补回.补回 === true && 补回.还是圆 && 补回.元素数 === 1,
          JSON.stringify(补回));
        const 老画 = await evalIn(cdp, 画幅(200, 300), '量补回来的老形状');
        record('补回来的老形状在导出图里也是拉扁的（不是只有新插入的会）',
          老画.宽 > 340 && 老画.高 > 160 && 老画.高 < 210, JSON.stringify(老画) + ' 盒 400×200');
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 32. 丢掉的那一下 pointerup：陈旧手势要有出口 --- */

    if (want('32')) {
        await scene();
        console.log('\n[32] 丢失的 pointerup / 陈旧手势的出口');
        /* 夹具模拟的是「在灰区按下、那一下 up 丢在了窗口外」：合成事件只发 down 不发 up，
           把 interaction.js 里模块级的 drag 钉住。产品侧的出口有三条：
           下一次主指针按下、pointercancel、以及「移动过来时 buttons 已经是 0」 */
        const arm = `(function () { var vp = document.getElementById('viewport');
      vp.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 620, clientY: 430 }));
      return 1; })()`;
        const 有框 = `(function(){var m=[].slice.call(document.querySelectorAll('.marquee'));
      return m.map(function(x){var r=x.getBoundingClientRect();
      return {宽:Math.round(r.width),高:Math.round(r.height)};});})()`;
        const 裸移动 = (x, y) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0, clickCount: 0 });
        const 形32 = await evalIn(cdp, `(function(){ PS.newState(); PS.view.renderAll(true);
      var el = PS.shape.insert('circle'); el.x = 300; el.y = 200; el.w = 300; el.h = 200;
      PS.view.renderAll(); PS.select(el.id); PS.history.commit();
      PS.bus.emit('inspector-refresh'); return el.id; })()`, '插圆形并选中');
        await sleep(300);
        const 勾32 = await evalIn(cdp, `(function(){var t=[].slice.call(document.querySelectorAll('#insp-body .insp-sec-title'))
      .filter(function(x){return x.textContent.trim()==='阴影';})[0];
      var i=t&&t.closest('.insp-sec').querySelector('.ip-check input'); if(!i) return null;
      var r=i.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};})()`, '找阴影启用勾');
        record('夹具能按标题读到「阴影·启用」那颗勾（读不到下面全是假绿）', !!勾32, JSON.stringify(勾32));

        /* ① 幽灵框：一个按键都没按，鼠标移动不该拖着虚线框走 */
        await evalIn(cdp, arm, '钉住：只发 pointerdown');
        await 裸移动(900, 470); await sleep(80); await 裸移动(1120, 620); await sleep(200);
        const 幽灵 = await evalIn(cdp, 有框, '空移动后的框');
        record('丢掉的那一下 up 被认出来：空移动不再拖出框选框（旧代码这里有个 500×190 的框跟着鼠标走）',
          幽灵.length === 0, JSON.stringify(幽灵));

        /* ② 陈旧手势不许劫持下一次真点击 */
        await evalIn(cdp, arm, '再钉一次');
        await realClick(cdp, 勾32.x, 勾32.y);
        await sleep(400);
        const 点后 = await evalIn(cdp, `(function(){var e=PS.selected()[0]; var s=${有框};
      return { 选中: !!e, 阴影开: e ? e.shadow.on : null, 框: s.length };})()`, '真点勾之后');
        record('下一次真点击是自己的：勾上了、选中没被陈旧的 up 吃掉、没留框',
          点后.选中 === true && 点后.阴影开 === true && 点后.框 === 0, JSON.stringify(点后));

        /* ③ pointercancel 那条出口：先重新钉住，否则上一条真点击已经把陈旧手势放掉了，
           这一段谁都测不到（负向对照里它就是这么假绿的） */
        await evalIn(cdp, arm, '第三次钉住');
        await evalIn(cdp, `(function(){ document.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }));
      return 1; })()`, '发 pointercancel');
        await 裸移动(700, 400); await sleep(150);
        const 取消后 = await evalIn(cdp, 有框, 'cancel 后空移动');
        record('pointercancel 也收陈旧手势（重新钉住后 cancel，再动不出框）', 取消后.length === 0, JSON.stringify(取消后));

        /* ④ 护栏：正常手势里的移动是 buttons=1，不许被这条判据误杀 */
        await evalIn(cdp, `PS.select(${JSON.stringify(形32)});`, '拖拽前重新选中（②红时选中已被吃掉）');
        await sleep(150);
        const 圆心32 = await evalIn(cdp, `(function(){var n=PS.view.nodeOf(PS.selected()[0].id);
      var r=n.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};})()`, '圆心');
        /* 拖的是屏幕坐标，state 存的是未 transform 的画布像素，差一个 zoom（§3） */
        const 拖前32 = await evalIn(cdp, `(function(){var e=PS.selected()[0];
      return {x:e.x, y:e.y, 步:PS.history.stats().undo, z:PS.view.zoom};})()`, '拖之前');
        await realDrag(cdp, 圆心32, { x: 圆心32.x + 120, y: 圆心32.y + 60 });
        await sleep(400);
        const 拖后32 = await evalIn(cdp, `(function(){var e=PS.selected()[0];
      return {x:e.x, y:e.y, 步:PS.history.stats().undo, 框:(${有框}).length};})()`, '拖之后');
        record('真拖拽照旧：按下移动（buttons=1）不被当成「丢了的 up」掐掉，位置跟了、算一步历史',
          Math.abs((拖后32.x - 拖前32.x) * 拖前32.z - 120) < 2 &&
          Math.abs((拖后32.y - 拖前32.y) * 拖前32.z - 60) < 2 &&
          拖后32.步 === 拖前32.步 + 1 && 拖后32.框 === 0,
          JSON.stringify({ 前: 拖前32, 后: 拖后32 }));
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 33. 本机字体：把「手打字体名」换成「本机真装了什么」 --- */

    if (want('33')) {
        await scene();
        console.log('\n[33] 读取本机字体 / 下拉里的本机组 / 清单外仍走手动输入');
        /* headless 里 queryLocalFonts 存在但恒返回空数组（实测 0 条），CDP 又没有
           local-fonts 这个权限名可以预授权，所以真清单只能人工目测。这一趟用桩喂一份，
           要验的是去重、注入、回显，不是 Chrome 的字体枚举。 */
        const 装桩 = function (list) {
          return `(function () {
      if (!window.__psNativeFonts) window.__psNativeFonts = window.queryLocalFonts;
      window.queryLocalFonts = function () {
        return Promise.resolve(${JSON.stringify(list.map(function (f) { return { family: f }; }))});
      };
      return 1; })()`;
        };
        const 下拉现状 = `(function () {
      var s = document.querySelector('[data-role="text-font"] select');
      if (!s) return { 没有下拉: true };
      var g = [].slice.call(s.children).filter(function (x) {
        return x.label && x.label.indexOf('本机') === 0; })[0];
      var i = document.querySelector('[data-role="text-font"] input[type="text"]');
      var b = document.querySelector('[data-role="local-fonts"]');
      return {
        显示: s.value,
        /* 数项数用 children：这台 Chrome 的 optgroup 上没有 .options（实测 'options' in x 为 false），
           按它取长度会静默拿到 undefined，读成「只有 1 项」 */
        组: [].slice.call(s.children).map(function (x) {
          return (x.label || x.value) + ':' + (x.tagName === 'OPTGROUP' ? x.children.length : 1); }),
        本机组: g ? { 标签: g.label, 项: [].slice.call(g.children).map(function (o) { return o.value; }) } : null,
        手输框: i ? { 值: i.value, 可见: getComputedStyle(i).display !== 'none' } : null,
        按钮: b ? { 文案: b.textContent, 类: b.className, 禁用: b.disabled,
          色: getComputedStyle(b).color, 边框: getComputedStyle(b).borderTopWidth,
          /* 标题行那三个数：同一行 / 标题四个字有没有被 44px 那条裁掉 / 按钮右缘离面板右缘多远 */
          标题行: (function () {
            var h = b.closest('.insp-sec-head');
            if (!h) return null;
            var t = h.querySelector('.insp-sec-title');
            var rt = t.getBoundingClientRect(), rb = b.getBoundingClientRect();
            return { 标题: t.textContent.trim(),
              同一行: Math.abs((rt.top + rt.height / 2) - (rb.top + rb.height / 2)) < 6,
              标题没被裁: t.scrollWidth <= t.clientWidth + 1,
              右缘距面板: Math.round(document.getElementById('inspector').getBoundingClientRect().right - rb.right) };
          })() } : null };
    })()`;
        /* HUD 是 2.6 秒自己收掉的浮层，而且上一枚的清除定时器会落在下一枚显示之后，
           固定 sleep 再去读会读到空（实测踩过）；这一段的页面上还可能有别的 hud 抢通道
           （[12] 双标签抢存档那条告警就是），所以一律改成页内轮询，攒下这段时间真出现过的文字 */
        const 攒提示 = `(function (ms) {
      return new Promise(function (res) {
        var seen = [], t0 = Date.now();
        var id = setInterval(function () {
          var h = document.getElementById('hud');
          var t = h && !h.hidden ? h.textContent : '';
          if (t && seen.indexOf(t) < 0) seen.push(t);
          if (Date.now() - t0 > ms) { clearInterval(id); res(seen.join(' | ')); }
        }, 60);
      }); })`;

        const 整框id = await evalIn(cdp, `(function () {
      PS.add(PS.makeText({ html: '本机字体测试', x: 100, y: 100, w: 500 }));
      PS.view.renderAll();
      var id = PS.state.elements[PS.state.elements.length - 1].id;
      PS.select(id); PS.history.commit(); PS.bus.emit('inspector-refresh');
      return id; })()`, '插一个文字元素并选中（不进就地编辑）');
        await sleep(300);

        const 未读 = await evalIn(cdp, 下拉现状, '还没读本机字体时');
        record('「读取本机字体」在「文字样式」标题那一行的右侧，且不占正文一行',
          !!未读.按钮 && 未读.按钮.文案 === '读取本机字体' && !!未读.按钮.标题行 &&
          未读.按钮.标题行.标题 === '文字样式' && 未读.按钮.标题行.同一行 === true,
          JSON.stringify(未读.按钮 && 未读.按钮.标题行));
        record('标题四个字完整可见（44px 那条压缩只归「启用」勾选那一类，别把它也裁掉）',
          !!未读.按钮 && 未读.按钮.标题行.标题没被裁 === true && 未读.按钮.标题行.右缘距面板 >= 0,
          JSON.stringify(未读.按钮 && 未读.按钮.标题行));
        record('是蓝字、没有框（跟标题行那排勾选一个待遇：折叠时也常显）',
          !!未读.按钮 && 未读.按钮.色 === 'rgb(47, 107, 255)' && 未读.按钮.边框 === '0px' &&
          未读.按钮.类.indexOf('insp-head-link') >= 0,
          JSON.stringify(未读.按钮 && { 色: 未读.按钮.色, 边框: 未读.按钮.边框, 类: 未读.按钮.类 }));
        record('没读之前下拉只有「常用」2 项加手动输入，不出本机组',
          未读.本机组 === null && 未读.组.join('|') === '常用:2|其他（手动输入）…:1',
          JSON.stringify(未读.组));
        record('没读本机清单时，整框字体在内置列表里 → 下拉认得它',
          未读.显示 === 'PingFang SC' && 未读.手输框.可见 === false,
          JSON.stringify({ 显示: 未读.显示, 手输框: 未读.手输框 }));

        /* 这份桩一次踩齐三个坑：项内大小写重复、跟常用组重名、以及需要排序的三项 */
        await evalIn(cdp, 装桩(['Times New Roman', 'Arial', 'arial',
          'PingFang SC', 'Microsoft YaHei', 'Herculanum']), '桩：6 项里有 1 项重复、2 项撞常用组');
        const 按钮位 = await evalIn(cdp, BOX_CENTER + "('local-fonts')", '按钮中心');
        await realClick(cdp, 按钮位.x, 按钮位.y);
        const 读到提示 = await evalIn(cdp, 攒提示 + '(700)', '读取后的提示');
        const 读过 = await evalIn(cdp, 下拉现状, '点过读取之后');
        record('真点一次按钮读到清单，提示里报出个数（去重后的，不是原始条数）',
          读到提示.indexOf('已读到 5 个') >= 0, '「' + 读到提示 + '」');
        record('清单灌进同一个下拉：同族名大小写不同只算一项，常用组已有的也不重复',
          !!读过.本机组 && 读过.本机组.项.join('|') === 'Arial|Herculanum|Times New Roman' &&
          读过.本机组.标签 === '本机（3）', JSON.stringify(读过.本机组));
        record('读完之后文案一字不变，也没留在禁用态',
          读过.按钮.文案 === '读取本机字体' && 读过.按钮.禁用 === false &&
          读过.按钮.标题行.同一行 === true, JSON.stringify(读过.按钮));

        await evalIn(cdp, `(function () {
      var s = document.querySelector('[data-role="text-font"] select');
      s.value = 'Herculanum';
      s.dispatchEvent(new Event('change', { bubbles: true }));
      return true; })()`, '选一个本机字体');
        await sleep(250);
        const 换完 = await evalIn(cdp, `(function () {
      var el = PS.byId(${JSON.stringify(整框id)});
      var n = PS.view.nodeOf(el.id);
      return { 模型: el.style.font, 视图: getComputedStyle(n).fontFamily }; })()`, '换成本机字体之后');
        record('选中的本机字体写进模型并按它渲染',
          换完.模型 === 'Herculanum' && 换完.视图.indexOf('Herculanum') >= 0, JSON.stringify(换完));

        /* 回显是这一路的正题：内置 8 项写死 macOS 族名，换台机器选了等于没选，
           重渲染后下拉会退回「其他（手动输入）」。现在清单在手，本机字体该被认出来 */
        await evalIn(cdp, `PS.bus.emit('inspector-refresh')`, '重渲染面板');
        await sleep(200);
        const 回显 = await evalIn(cdp, 下拉现状, '面板重渲染之后');
        record('面板重渲染后下拉仍显示这个本机字体，不退回手动输入',
          回显.显示 === 'Herculanum' && 回显.手输框.可见 === false,
          JSON.stringify({ 显示: 回显.显示, 手输框: 回显.手输框 }));

        /* 护栏：known 不许被放宽成「什么都认」，清单外的名字仍走手动输入 */
        await evalIn(cdp, `(function (id) {
      var el = PS.byId(id); el.style.font = 'Firamond-Round';
      PS.view.updateEl(el.id); PS.bus.emit('inspector-refresh'); return 1; })(${JSON.stringify(整框id)})`,
          '整框字体改成清单外的名字');
        await sleep(200);
        const 清单外 = await evalIn(cdp, 下拉现状, '换成清单外的字体名之后');
        record('清单外、内置也没有的名字仍退回手动输入（不是什么都认）',
          清单外.显示 === '__custom__' && 清单外.手输框.可见 === true &&
          清单外.手输框.值 === 'Firamond-Round',
          JSON.stringify({ 显示: 清单外.显示, 手输框: 清单外.手输框 }));

        /* 编辑态那一路：点这枚按钮会让编辑区失焦，而它自己不改样式，
           只做一次面板重渲染——那一次不许把目标段挤成整框（§2 第 2 条那一类 bug） */
        await evalIn(cdp, `(function (id) {
      PS.byId(id).style.font = 'PingFang SC'; PS.view.updateEl(id); return 1; })(${JSON.stringify(整框id)})`,
          '整框字体转回内置项');
        await evalIn(cdp, `PS.text.begin(${JSON.stringify(整框id)})`, '进就地编辑');
        await sleep(250);
        const 端点 = await evalIn(cdp, WORD_ENDPOINTS + "('字体测试')", '「字体测试」端点');
        await realDrag(cdp, 端点.from, 端点.to);
        await sleep(150);
        const 选中词 = await evalIn(cdp, `String(getSelection())`, '拖出的选区');
        record('夹具能在编辑区拖出选区', 选中词 === '字体测试', '拖到「' + 选中词 + '」');
        const 按钮位2 = await evalIn(cdp, BOX_CENTER + "('local-fonts')", '按钮中心（编辑态）');
        await realClick(cdp, 按钮位2.x, 按钮位2.y);
        await sleep(350);
        const 回声 = await evalIn(cdp, ECHO_MATCH + "('字体测试')", '回声核对（读本机字体之后）');
        record('点「读取本机字体」后目标段仍有可见回声（失焦没把选区挤没）',
          回声.回声块 >= 1 && 回声.偏差 <= 1.5, JSON.stringify(回声));
        await evalIn(cdp, `(function () {
      var s = document.querySelector('[data-role="text-font"] select');
      s.value = 'Times New Roman';
      s.dispatchEvent(new Event('change', { bubbles: true }));
      return true; })()`, '把选中的那段换成本机字体');
        await sleep(250);
        const 局部 = await evalIn(cdp, TEXT_SEGMENTS + '()', '选区换本机字体之后');
        record('本机字体只打在选中的那段，未选中的段一字不动',
          局部.分段.length === 2 &&
          局部.分段.every(function (s) {
            return s.font.indexOf('"' + (s.t === '字体测试' ? 'Times New Roman' : 'PingFang SC') + '"') === 0; }),
          JSON.stringify(局部.分段.map(function (s) { return s.t + '→' + s.font; })));
        record('整框字体没被顺带改掉', 局部.整框字体 === 'PingFang SC', '整框 ' + 局部.整框字体);

        /* 失败分支：读不到必须说清原因，但不许把上一轮读到的清单弄没。
           先验「这个浏览器压根没这个 API」，再验「有 API 但返回空」（headless 真实行为） */
        await evalIn(cdp, `(function () {
      if (!window.__psNativeFonts) window.__psNativeFonts = window.queryLocalFonts;
      delete window.queryLocalFonts; return 1; })()`, '抹掉 queryLocalFonts');
        const 不支持位 = await evalIn(cdp, BOX_CENTER + "('local-fonts')", '按钮中心（不支持）');
        await realClick(cdp, 不支持位.x, 不支持位.y);
        const 不支持提示 = await evalIn(cdp, 攒提示 + '(700)', '不支持时的提示');
        const 不支持 = await evalIn(cdp, 下拉现状, '不支持时');
        record('浏览器没这个 API 时把话说清楚，指回手动输入',
          不支持提示.indexOf('读不了本机字体') >= 0, '「' + 不支持提示 + '」');
        record('读失败不该把上一轮读到的清单弄没',
          不支持.本机组 && 不支持.本机组.项.join('|') === 'Arial|Herculanum|Times New Roman',
          JSON.stringify(不支持.本机组));
        await evalIn(cdp, 装桩([]), '桩：有 API 但本机读出来是空的');
        const 空位 = await evalIn(cdp, BOX_CENTER + "('local-fonts')", '按钮中心（空清单）');
        await realClick(cdp, 空位.x, 空位.y);
        const 空提示 = await evalIn(cdp, 攒提示 + '(700)', '空清单的提示');
        const 空清单 = await evalIn(cdp, 下拉现状, '空清单时');
        record('权限被拦（企业策略管控时）报原因，并指回手动输入',
          空提示.indexOf('字体权限') >= 0, '「' + 空提示 + '」');
        record('空清单这一回确实读到了 0 个：不留下一个空的「本机（0）」组',
          空清单.本机组 === null && 空清单.组.join('|') === '常用:2|其他（手动输入）…:1',
          JSON.stringify({ 本机组: 空清单.本机组, 组: 空清单.组 }));

        /* 收尾：还原原生 API，并用一次真读取把模块内的清单落回空，
           不给后面的段留一个凭空多出来的 optgroup（段独立性） */
        const 还原 = await evalIn(cdp, `(function () {
      if (window.__psNativeFonts) { window.queryLocalFonts = window.__psNativeFonts; delete window.__psNativeFonts; }
      return typeof window.queryLocalFonts === 'function' ? 'native' : 'none'; })()`, '还原原生 API');
        await sleep(120);
        const 收尾位 = await evalIn(cdp, BOX_CENTER + "('local-fonts')", '按钮中心（收尾）');
        await realClick(cdp, 收尾位.x, 收尾位.y);
        await sleep(350);
        const 落空 = await evalIn(cdp, 下拉现状, '收尾后再读一次');
        record('桩已还原，且模块内清单落回空：不把本机组留给下一段',
          还原 === 'native' && 落空.本机组 === null &&
          落空.组.join('|') === '常用:2|其他（手动输入）…:1',
          JSON.stringify({ 还原, 本机组: 落空.本机组, 组: 落空.组 }));
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 34. 模板编辑：套用即进入编辑态，右面板那枚「更新模板」常驻，点一下原地覆盖，删/加都能存回去 --- */

    if (want('34')) {
        await scene();
        console.log('\n[34] 模板编辑与更新（套用即编辑 · 入口常驻 · 点击即原地覆盖 · 新增即并入）');
        const 分区 = `(function () { return [].slice.call(document.querySelectorAll('#insp-body .insp-sec')).filter(function (s) {
      var t = s.querySelector('.insp-sec-title'); return t && t.textContent.indexOf('模板') >= 0; })[0] || null; })()`;
        const 按钮串 = `(function () { var s = ${分区};
      /* 分区标题自己就是一枚 button.insp-sec-title（.insp-sec-head 只在带 headNode 时才有），
         不滤掉它的 textContent「模板」会混进串里（[23] 全按文案精确 filter，所以没踩到） */
      return s ? [].slice.call(s.querySelectorAll('button')).filter(function (b) {
        return !b.classList.contains('insp-sec-title'); }).map(function (b) { return b.textContent; }).join('/') : '无分区'; })()`;
        const 点 = (txt) => `(function () { var s = ${分区};
      var b = [].slice.call(s.querySelectorAll('button')).filter(function (x) { return x.textContent === ${JSON.stringify(txt)}; })[0];
      if (!b) return false; b.click(); return true; })()`;
        const 记录 = (name) => `(JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]')).filter(function (r) {
      return r.name === ${JSON.stringify(name)}; })`;
        const 填名 = (name) => `(function () { var i = document.querySelector('#insp-body input.tpl-input');
      i.value = ${JSON.stringify(name)}; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`;
        const 卡片 = (name) => `[].slice.call(document.querySelectorAll('#tpl-list .tpl-item')).filter(function (d) {
        var n = d.querySelector('.tpl-name'); return n && n.textContent === ${JSON.stringify(name)}; })[0]`;

        const 基线 = await evalIn(cdp, `(JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]')).length`, '模板条数基线');
        const 起手 = await evalIn(cdp, `(function () { ${CLEAR}; PS.commands.insertRect(); PS.commands.insertRect();
      PS.setSelection([]); PS.bus.emit('inspector-refresh');
      return { 元素: PS.state.elements.length, 画布: PS.state.canvas.width + 'x' + PS.state.canvas.height }; })()`, '两个矩形、空选中');
        await waitFor(cdp, `${按钮串} === '保存为整版模板'`, 15000, '未套模板时是保存入口');
        await evalIn(cdp, 点('保存为整版模板'), '点保存为整版模板');
        await waitFor(cdp, `(function () { var i = document.querySelector('#insp-body input.tpl-input');
      return !!i && i.value.indexOf('我的整版') === 0; })()`, 15000, '录入行给自动名');
        const 新建录入 = await evalIn(cdp, `(function () { var i = document.querySelector('#insp-body input.tpl-input');
      return { 名: i.value, 焦点: document.activeElement === i }; })()`, '新建态的录入行');
        record('没套过模板时入口是「保存为整版模板」，录入行填着自动名',
          新建录入.名.indexOf('我的整版') === 0 && 新建录入.焦点 === true, JSON.stringify(新建录入));
        await evalIn(cdp, 填名('编辑探针'), '命名整版');
        await evalIn(cdp, 点('确定'), '点确定');
        await waitFor(cdp, `${记录('编辑探针')}.length === 1`, 15000, '整版探针存进 localStorage');
        /* 拿真 id 比，不能只写 /^([^,]+),\\1$/ 这种「两者相同」的正则：负向对照实测它连
           旧代码的「无,无」也算绿，等于断言没在看印记。 */
        const 探id = await evalIn(cdp, `${记录('编辑探针')}[0].id`, '整版探针的 id');

        /* 点卡片套用 → 元素带印记，右面板那枚按钮原地换成更新入口。
           面板刷新走的是 scheduleInspector 的 rAF 限流，所以「改状态」和「读面板」必须
           跨开一次 await，同一次同步 eval 里读到的是上一帧的 DOM。 */
        await evalIn(cdp, `(function () {
      PS.tpl.open('page'); ${卡片('编辑探针')}.click(); return PS.state.elements.length; })()`, '点卡片套用整版');
        await sleep(350);
        const 套用后 = await evalIn(cdp, `(function () {
      return { 按钮: ${按钮串}, 印记: PS.state.elements.map(function (e) { return e.tpl || '无'; }).join(','),
        选中: PS.selIds.length, 元素: PS.state.elements.length }; })()`, '套用之后');
        record('套用整版后那枚按钮原地变成「更新模板」，保存入口不再并存',
          套用后.按钮 === '更新模板' && 套用后.元素 === 2, JSON.stringify(套用后));
        record('画布上两件元素带着同一个模板印记，套用后仍是空选中',
          套用后.印记 === 探id + ',' + 探id && 套用后.选中 === 0, JSON.stringify(套用后));

        const 描边 = await evalIn(cdp, `(function () {
      PS.tpl.open('page');
      var all = [].slice.call(document.querySelectorAll('#tpl-list .tpl-item'));
      var on = all.filter(function (d) { return d.classList.contains('is-editing'); });
      var r = { 总: all.length, 张数: on.length,
        名: on[0] ? on[0].querySelector('.tpl-name').textContent : '',
        边框: on[0] ? getComputedStyle(on[0]).borderTopColor : '',
        内嵌: on[0] ? on[0].querySelectorAll('.tpl-stage .el').length : 0 };
      PS.tpl.close(); return r; })()`, '重开列表看高亮');
        record('列表里只有刚套那张描蓝边，其余卡片不带 is-editing',
          描边.张数 === 1 && 描边.名 === '编辑探针' && 描边.边框 === 'rgb(47, 107, 255)' && 描边.内嵌 === 2,
          JSON.stringify(描边));

        /* 改内容 → 点「更新模板」直接覆盖同一条：没有录入行、不改名、不用二次确认 */
        await evalIn(cdp, `(function () { PS.commands.insertRect(); PS.setSelection([]);
      PS.bus.emit('inspector-refresh'); return PS.state.elements.length; })()`, '画布上再加一个矩形');
        await waitFor(cdp, `${按钮串} === '更新模板'`, 15000, '加了元素仍是更新入口');
        await evalIn(cdp, 点('更新模板'), '点更新模板');
        await waitFor(cdp, `${记录('编辑探针')}[0] && ${记录('编辑探针')}[0].elements.length === 3`,
          15000, '更新即刻写盘');
        await evalIn(cdp, 点('更新模板'), '点更新模板（清空选中时）');
        const 更新现场 = await evalIn(cdp, `(function () {
      return { 录入行: !!document.querySelector('#insp-body input.tpl-input'),
        按钮: ${按钮串} }; })()`, '更新之后的面板');
        record('更新是点击即覆盖：不弹录入行、不弹确认框，按钮原地留着',
          更新现场.录入行 === false && 更新现场.按钮 === '更新模板', JSON.stringify(更新现场));
        const 更新后 = await evalIn(cdp, `(function () {
      var a = JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]');
      var rec = ${记录('编辑探针')}[0];
      PS.tpl.open('page');
      var c = ${卡片('编辑探针')};
      var r = { 条数: a.length, 同id: a.filter(function (x) { return x.id === rec.id; }).length,
        档: rec.kind, 名: rec.name, 元素: rec.elements.length,
        画布: rec.canvas.width + 'x' + rec.canvas.height,
        印记: rec.elements.map(function (e) { return e.tpl === rec.id ? '同' : (e.tpl ? '异' : '无'); }).join(','),
        缩略: c ? c.querySelectorAll('.tpl-stage .el').length : -1,
        仍高亮: c ? c.classList.contains('is-editing') : null };
      PS.tpl.close(); return r; })()`, '更新后的记录');
        record('更新是同一条覆盖：条数不变、元素 2→3、原名没动、画板字段留着',
          更新后.条数 === 基线 + 1 && 更新后.同id === 1 && 更新后.档 === 'page' &&
          更新后.名 === '编辑探针' && 更新后.元素 === 3 && 更新后.画布 === 起手.画布,
          JSON.stringify(更新后));
        /* 写回的记录里：套来的两件认得自己，画布上新加的那件本来就不是模板的成员，
           不该被更新这件事打上印记（下次套用它照样会被 tagTpl 认成新模板的一部分） */
        record('写回的元素各自带着印记：套来的两件同 id，新加那件不带',
          更新后.印记 === '同,同,无' && 更新后.仍高亮 === true, JSON.stringify(更新后));
        record('缩略图缓存跟着失效：卡片重画成 3 个元素，不是旧的 2 个',
          更新后.缩略 === 3, String(更新后.缩略));

        /* 入口常驻：更新是编辑过程中的常态，选没选中、单选还是整组都得看得见 */
        await evalIn(cdp, `(function () {
      var e = PS.state.elements.filter(function (x) { return !!x.tpl; })[0];
      PS.select(e.id); PS.bus.emit('inspector-refresh'); return e.type; })()`, '单选一件套来的元素');
        await waitFor(cdp, `${按钮串} === '更新模板'`, 15000, '单选属性面板底部仍是更新入口');
        const 单选态 = await evalIn(cdp, `(function () {
      var s = ${分区};
      var r = { 按钮: ${按钮串}, 分区数: [].slice.call(document.querySelectorAll('#insp-body .insp-sec'))
        .filter(function (x) { var t = x.querySelector('.insp-sec-title'); return t && t.textContent.indexOf('模板') >= 0; }).length,
        有属性: !!s && s !== document.querySelector('#insp-body .insp-sec') };
      return r; })()`, '单选态的面板');
        record('单选编辑中「模板」分区只挂一块、落在属性分区之后',
          单选态.分区数 === 1 && 单选态.有属性 === true, JSON.stringify(单选态));

        await evalIn(cdp, `(function () { PS.setSelection([]);
      var ids = PS.state.elements.filter(function (x) { return !!x.tpl; }).map(function (x) { return x.id; });
      PS.setSelection(ids); PS.bus.emit('inspector-refresh'); return ids.length; })()`, '选中套来的那两件');
        await sleep(350);
        const 整组态 = await evalIn(cdp, `(function () {
      return { 按钮: ${按钮串}, 选中: PS.selIds.length,
        分区数: [].slice.call(document.querySelectorAll('#insp-body .insp-sec-title'))
          .filter(function (t) { return t.textContent.trim() === '模板'; }).length }; })()`, '两件选中时');
        record('两件一起选中（多选表单）时入口也在，且「模板」分区仍只有一块',
          整组态.按钮 === '更新模板' && 整组态.选中 === 2 && 整组态.分区数 === 1,
          JSON.stringify(整组态));

        await evalIn(cdp, `(function () { PS.setSelection([]); PS.bus.emit('inspector-refresh');
      return 1; })()`, '回到空选中');
        await sleep(350);

        /* 三个复制出口都不许带上印记——副本不该写回原模板 */
        const 副本 = await evalIn(cdp, `(function () {
      var before = PS.state.elements.map(function (e) { return e.id; });
      var c = PS.dup(before[0]);
      var 单件带 = c.tpl !== undefined;
      PS.remove(c.id);
      PS.setSelection([before[0]]);
      var cp = PS.commands.copy();
      PS.commands.paste();
      var 贴出 = PS.state.elements.filter(function (e) { return before.indexOf(e.id) < 0; });
      var r = { 单件带, cp: cp === true, 选中: PS.selected().length, 贴出: 贴出.length,
        贴带: 贴出.some(function (e) { return !!e.tpl; }) };
      贴出.forEach(function (e) { PS.remove(e.id); });
      PS.setSelection([]); PS.view.renderAll();
      return r; })()`, '单件复制与粘贴两条出口');
        /* 贴出按选中集算：套进来的两件同组，PS.selected() 一起进剪贴板，所以是 2 件 */
        record('⌘D 单件复制、粘贴件都不带模板印记',
          副本.单件带 === false && 副本.cp === true && 副本.贴出 === 副本.选中 && 副本.贴带 === false,
          JSON.stringify(副本));
        const 副本后入口 = await evalIn(cdp, 按钮串, '副本操作之后的入口');
        record('清掉副本没牵连原内容：那枚仍是「更新模板」',
          副本后入口 === '更新模板', String(副本后入口));

        /* ⌥ 拖要挑一件带印记的，并且提到最前：叠在一起的矩形只有最上面那件点得到 */
        const 拖前 = await evalIn(cdp, `(function () {
      var e = PS.state.elements.filter(function (x) { return !!x.tpl; })[0];
      PS.reorder(e.id, 'front'); PS.view.renderAll();
      var r = PS.view.nodeOf(e.id).getBoundingClientRect();
      var px = Math.round(r.left + r.width / 2), py = Math.round(r.top + r.height / 2);
      return { ids: PS.state.elements.map(function (x) { return x.id; }), id: e.id,
        命中: document.elementFromPoint(px, py).className, p: { x: px, y: py } }; })()`, '把带印记的一件提到最前');
        await sleep(200);
        await realDrag(cdp, 拖前.p, { x: 拖前.p.x + 80, y: 拖前.p.y + 60 }, 1);
        await sleep(250);
        const 拖后 = await evalIn(cdp, `(function () {
      var 副 = PS.state.elements.filter(function (e) { return ${JSON.stringify(拖前.ids)}.indexOf(e.id) < 0; });
      return { 副本: 副.length, 带印记: 副.map(function (e) { return e.tpl || '无'; }).join(','),
        命中: ${JSON.stringify(拖前.命中)} }; })()`, '⌥ 拖之后');
        record('⌥+拖出的副本也不带印记（第三个复制出口）',
          拖后.副本 === 1 && 拖后.带印记 === '无', JSON.stringify(拖后));

        await evalIn(cdp, `(function () { ${CLEAR}; PS.commands.insertRect();
      PS.setSelection([]); return PS.state.elements.length; })()`, '新建项目后插一个矩形');
        await sleep(300);
        const 换项目 = await evalIn(cdp, `(function () {
      return { 按钮: ${按钮串}, 印记: PS.state.elements.map(function (e) { return e.tpl || '无'; }).join(',') }; })()`, '换项目之后');
        record('换项目不用手动退编辑态：印记随元素一起没了，入口自己回落「保存为整版模板」',
          换项目.按钮 === '保存为整版模板' && 换项目.印记 === '无', JSON.stringify(换项目));

        /* ---- 组件档：入口同一枚，范围按「当前选中的那一组」 ---- */
        await evalIn(cdp, `(function () { ${CLEAR}; PS.commands.insertRect(); PS.commands.insertRect();
      PS.setSelection(PS.state.elements.map(function (e) { return e.id; })); PS.group();
      PS.bus.emit('inspector-refresh'); return PS.state.elements.length; })()`, '两个矩形编组');
        await waitFor(cdp, `${按钮串} === '保存为组件模板'`, 15000, '组件保存入口');
        await evalIn(cdp, 点('保存为组件模板'), '点保存为组件模板');
        await waitFor(cdp, `(function () { return !!document.querySelector('#insp-body input.tpl-input'); })()`,
          15000, '组件录入行上屏');
        await evalIn(cdp, 填名('组件探针'), '命名组件');
        await evalIn(cdp, 点('确定'), '点确定');
        await waitFor(cdp, `${记录('组件探针')}.length === 1`, 15000, '组件探针存进 localStorage');

        await evalIn(cdp, `(function () { ${CLEAR}; PS.commands.insertRect(); PS.commands.insertRect();
      PS.setSelection(PS.state.elements.map(function (e) { return e.id; })); PS.group();
      return PS.state.elements.length; })()`, '另一组没有印记的元素');
        await sleep(300);
        const 别的组 = await evalIn(cdp, 按钮串, '无印记组的入口');
        record('没套过模板的组仍然只有「保存为组件模板」，不会凭空冒出一个更新入口',
          别的组 === '保存为组件模板', String(别的组));

        await evalIn(cdp, `(function () { ${CLEAR}; PS.tpl.open('component');
      ${卡片('组件探针')}.click(); return PS.state.elements.length; })()`, '从面板插入组件');
        await sleep(300);
        const 套组件 = await evalIn(cdp, `(function () {
      return { 按钮: ${按钮串}, 选中: PS.selIds.length, 元素: PS.state.elements.length }; })()`, '插入组件之后');
        record('插入组件后整组选中，右面板那枚同样变成「更新模板」',
          套组件.按钮 === '更新模板' && 套组件.选中 === 2 && 套组件.元素 === 2, JSON.stringify(套组件));

        await evalIn(cdp, `(function () {
      var 组 = PS.selIds.slice();
      PS.commands.insertRect();
      var id = PS.state.elements.filter(function (e) { return 组.indexOf(e.id) < 0; })[0].id;
      PS.setSelection(组.concat([id])); PS.group(); return PS.selIds.length; })()`, '把一个新矩形并进这组');
        await sleep(300);
        const 加入 = await evalIn(cdp, `(function () {
      return { 选中: PS.selIds.length, whole: PS.selGroupInfo().whole, 按钮: ${按钮串} }; })()`, '并组之后');
        record('组里混进一个没印记的元素，更新入口留着（这才是「改完存回去」的主场景）',
          加入.选中 === 3 && 加入.whole === true && 加入.按钮 === '更新模板', JSON.stringify(加入));
        await evalIn(cdp, 点('更新模板'), '点更新模板');
        await waitFor(cdp, `${记录('组件探针')}[0].elements.length === 3`, 15000, '组件更新即刻写回');
        const 组件录入 = await evalIn(cdp, `(function () {
      return { 录入行: !!document.querySelector('#insp-body input.tpl-input'), 按钮: ${按钮串} }; })()`,
          '组件更新之后的面板');
        record('组件更新同样一步到位：不弹录入行，按钮原地留着',
          组件录入.录入行 === false && 组件录入.按钮 === '更新模板', JSON.stringify(组件录入));
        const 组件更新 = await evalIn(cdp, `(function () {
      var a = JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]');
      var rec = ${记录('组件探针')}[0];
      var b = rec.elements.reduce(function (m, e) {
        return { x1: Math.min(m.x1, e.x), y1: Math.min(m.y1, e.y),
          x2: Math.max(m.x2, e.x + e.w), y2: Math.max(m.y2, e.y + e.h) };
      }, { x1: 1e9, y1: 1e9, x2: -1e9, y2: -1e9 });
      PS.tpl.open('component');
      var c = ${卡片('组件探针')};
      var r = { 条数: a.length, 元素: rec.elements.length, 起点: b.x1 + ',' + b.y1,
        画布字段: rec.canvas ? '有' : '无', 名字: rec.name,
        印记: rec.elements.map(function (e) { return e.tpl === rec.id ? '同' : (e.tpl ? '异' : '无'); }).sort().join(','),
        缩略: c ? c.querySelectorAll('.tpl-stage .el').length : -1 };
      PS.tpl.close(); return r; })()`, '组件更新后的记录');
        record('组件按选中的那组覆盖：元素 2→3、起点仍归零到左上角、不带画板尺寸、名字没动',
          组件更新.元素 === 3 && 组件更新.起点 === '0,0' && 组件更新.画布字段 === '无' &&
          组件更新.名字 === '组件探针' && 组件更新.条数 === 基线 + 2, JSON.stringify(组件更新));
        record('组件记录里三件都带着印记（r147：并进来那件更新时就地接住印记）、缩略图重画成 3 个',
          组件更新.印记 === '同,同,同' && 组件更新.缩略 === 3, JSON.stringify(组件更新));

        /* ---- r147：往组件里「新增」后直接更新，不用先 ⌘G、不用把选中态找回来 ----
           旧行为：插入让选中滑到新元素上 → compRecOfSel 认不到 → 入口掉回「保存为整版模板」，
           用户只能另存一条新记录（删除则没这问题：印记元素全留在选中里）。 */
        await evalIn(cdp, `(function () { ${CLEAR}; PS.tpl.open('component');
      ${卡片('组件探针')}.click(); return PS.state.elements.length; })()`, '重插组件探针（3 件、整组选中）');
        await sleep(300);
        await evalIn(cdp, `(function () { PS.commands.insertRect(); return 1; })()`, '选中组件时点工具栏「矩形」');
        await sleep(300);
        const 新增后 = await evalIn(cdp, `(function () {
      return { 按钮: ${按钮串}, 选中: PS.selIds.length, 元素: PS.state.elements.length,
        档: PS.tpl.sectionKind(), 无印记: PS.state.elements.filter(function (e) { return !e.tpl; }).length }; })()`, '插完新矩形之后');
        record('新增把选中态滑到散件上了，入口仍认得那条组件：不掉回「保存为整版模板」',
          新增后.按钮 === '更新模板' && 新增后.选中 === 1 && 新增后.元素 === 4 &&
          新增后.档 === 'component' && 新增后.无印记 === 1, JSON.stringify(新增后));
        await evalIn(cdp, 点('更新模板'), '新增后直接点更新模板');
        await waitFor(cdp, `${记录('组件探针')}[0].elements.length === 4`, 15000, '新增写回成 4 件');
        const 接住 = await evalIn(cdp, `(function () {
      var rec = ${记录('组件探针')}[0], gs = {}, loose = 0;
      PS.state.elements.forEach(function (e) { if (e.g) gs[e.g] = 1; else loose++; });
      return { 记录元素: rec.elements.length, 记录不带印记: rec.elements.filter(function (e) { return e.tpl !== rec.id; }).length,
        画布脱印记: PS.state.elements.filter(function (e) { return e.tpl !== rec.id; }).length,
        组数: Object.keys(gs).length, 散件: loose, 选中: PS.selIds.length,
        whole: PS.selGroupInfo().whole, 按钮: ${按钮串} }; })()`, '写回之后的画布');
        record('更新就地接住新加那件：印记、编组、选中一起并进组件，再点仍是「更新模板」',
          接住.记录元素 === 4 && 接住.记录不带印记 === 0 && 接住.画布脱印记 === 0 &&
          接住.组数 === 1 && 接住.散件 === 0 && 接住.选中 === 4 && 接住.whole === true &&
          接住.按钮 === '更新模板', JSON.stringify(接住));

        await evalIn(cdp, `(function () {
      var ids = PS.state.elements.map(function (e) { return e.id; });
      PS.selIds = ids.slice(0, 3); PS.sel = null; PS.bus.emit('selection'); return PS.selIds.length; })()`,
          '硬造「四件只选三件」');
        await sleep(300);
        const 缺件 = await evalIn(cdp, 按钮串, '缺一件时的入口');
        record('少选一件就不给更新入口：那会把没选到的那件从模板里抹掉（判据从 whole 换成印记全覆盖）',
          缺件 !== '更新模板', String(缺件));

        /* ---- 整版 = 多个组件的组合（r145）：套用保留记录里的分组，不再并成一个大组 ---- */
        await evalIn(cdp, `(function () { ${CLEAR}; PS.tpl.open('page');
      var c = ${卡片('整版')}; var t = c.querySelector('.tpl-name');
      c.click(); return t.textContent; })()`, '空画布套用内置整版');
        await sleep(500);
        const 拆组 = await evalIn(cdp, `(function () {
      var g = {}, loose = 0;
      PS.state.elements.forEach(function (e) { if (e.g) g[e.g] = (g[e.g] || 0) + 1; else loose++; });
      var big = Object.keys(g).sort(function (a, b) { return g[b] - g[a]; })[0];
      var one = PS.state.elements.filter(function (e) { return e.g === big; })[0];
      PS.reorder(one.id, 'front'); PS.view.renderAll();
      var r = PS.view.nodeOf(one.id).getBoundingClientRect();
      return { 元素: PS.state.elements.length, 组数: Object.keys(g).length, 散件: loose,
        每组: Object.keys(g).map(function (k) { return g[k]; }).sort().join(','),
        印记: PS.state.elements.every(function (e) { return !!e.tpl; }) ? '全带' : '有缺',
        点: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) },
        该组件数: g[big], 命中: document.elementFromPoint(Math.round(r.left + r.width / 2),
          Math.round(r.top + r.height / 2)).className }; })()`, '套出来的分组');
        record('内置整版套出来是「多个组件」：5 个组 + 2 件散件共 20 件（r148 换成本机导出的那张），印记照旧全带',
          拆组.元素 === 20 && 拆组.组数 === 5 && 拆组.散件 === 2 && 拆组.每组 === '2,2,4,4,6' &&
          拆组.印记 === '全带', JSON.stringify(拆组));

        await sleep(200);
        await realClick(cdp, 拆组.点.x, 拆组.点.y, 0);
        await sleep(350);
        const 点组 = await evalIn(cdp, `(function () {
      var gi = PS.selGroupInfo();
      return { 选中: PS.selIds.length, 应选: ${拆组.该组件数}, whole: gi.whole, 按钮: ${按钮串},
        画布件数: PS.state.elements.length }; })()`, '真点一个组件的成员');
        record('真点某组件的一件 → 只选中该组件（不牵连整张画布），入口仍是「更新模板」',
          点组.选中 === 点组.应选 && 点组.选中 < 点组.画布件数 && 点组.whole === true &&
          点组.按钮 === '更新模板', JSON.stringify(点组));
        const 条数拆组前 = await evalIn(cdp,
          `(JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]')).length`, '更新前条数');
        await evalIn(cdp, 点('更新模板'), '组件选中态下更新整版');
        await waitFor(cdp, `(JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]')).length === ${条数拆组前}`,
          15000, '组件选中态下的更新仍不新增记录');
        const 拆组更新 = await evalIn(cdp, `(function () {
      var a = JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]');
      var rec = a.filter(function (r) { return r.name === '整版'; })[0];
      var g = {}, loose = 0;
      (rec ? rec.elements : []).forEach(function (e) { if (e.g) g[e.g] = (g[e.g] || 0) + 1; else loose++; });
      return { 档: rec && rec.kind, 元素: rec && rec.elements.length, 组数: Object.keys(g).length,
        散件: loose, 名字: rec && rec.name, 录入行: !!document.querySelector('#insp-body input.tpl-input') }; })()`,
          '写回后的内置整版');
        record('从组件选中态更新整版：原地覆盖那一条、20 件、分组划分没被抹平、没弹录入行',
          拆组更新.档 === 'page' && 拆组更新.元素 === 20 && 拆组更新.组数 === 5 &&
          拆组更新.散件 === 2 && 拆组更新.名字 === '整版' && 拆组更新.录入行 === false,
          JSON.stringify(拆组更新));

        const 收尾 = await evalIn(cdp, `(function () {
      var a = JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]').filter(function (r) {
        return r.name !== '编辑探针' && r.name !== '组件探针'; });
      localStorage.setItem(PS.TPL_STORAGE_KEY, JSON.stringify(a));
      PS.tpl.reload(); PS.tpl.close();
      return (JSON.parse(localStorage.getItem(PS.TPL_STORAGE_KEY) || '[]')).length; })()`, '撤掉两条探针模板');
        record('两条探针撤干净：模板列表回到基线，不给下一趟留残渣',
          收尾 === 基线, String(收尾));
        await evalIn(cdp, CLEAR, '收尾清场');
    }

    /* --- 11. 全程不该有报错 --- */

    console.log('\n[11] 控制台与网络');
    const own = netFails.filter((t) => !/ERR_ABORTED/i.test(t));
    /* 资源加载失败 Chrome 也会塞一条 console.error，同一件事只在网络那步报一次 */
    const pageMsgErrs = consoleErrs.filter((t) => !/Failed to load resource/i.test(t));
    record('无未捕获异常', pageErrs.length === 0, pageErrs.slice(0, 3).join(' | '));
    record('无 console.error', pageMsgErrs.length === 0, pageMsgErrs.slice(0, 3).join(' | '));
    record('所有请求都成功', own.length === 0, own.slice(0, 5).join(' | '));
    record('没有原生弹窗漏到页面上', dialogs.length === 0, dialogs.slice(0, 3).join(' | '));
  } finally {
    if (cdp) cdp.close();
    await killAndWait(proc);
    srv.close();
    rmTmp(udata);
    rmTmp(work);
  }

  const failed = results.filter((r) => !r.ok);
  /* 段号写错必须报错退出：不然「只跑了启动链和审计」也会绿，那就是假绿 */
  const typo = ONLY.filter(function (k) {
    return seen.indexOf(k) < 0 && !seen.some(function (id) { return id.indexOf(k + '-') === 0; });
  });
  if (typo.length) {
    console.error('没有这些段：' + typo.join('，') + '\n可选的段号：' + seen.join(' '));
    process.exit(2);
  }
  console.log('\n—— 冒烟：' + (results.length - failed.length) + '/' + results.length + ' 通过 ——');
  if (ONLY.length) {
    console.log('选段模式：跑的是 [' + picked.join('] [') + ']，外加 [1]–[12] 启动链和 [11] 审计' +
      '\n          这一趟只验了 ' + results.length + ' 条，不等于全量绿。');
  }
  if (pageErrs.length) console.log('页面异常:\n  ' + pageErrs.join('\n  '));
  if (consoleErrs.length) console.log('控制台错误:\n  ' + consoleErrs.join('\n  '));
  if (netFails.length) console.log('失败请求:\n  ' + netFails.join('\n  '));
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error('\n冒烟中断: ' + (e && e.stack || e));
  process.exit(1);
});
