#!/usr/bin/env node
/* 从「导出存档」JSON 生成内置模板种子 js/templates-seed.js。
   用法见 --help。零依赖，node tools/make-seed.js ... */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_OUT = path.join(ROOT, 'js', 'templates-seed.js');
const MARKER = 'window.PS_TEMPLATE_SEED = ';

const HELP = `生成内置模板种子文件（js/templates-seed.js）

  node tools/make-seed.js <档案.json ...> [选项]
  node tools/make-seed.js --check [种子文件路径]

输入文件支持两种形状，可以混用：
  1) 应用顶栏「导出存档」得到的 JSON（{canvas, elements}，图片已是内联 base64）
     —— 做组件模板时：清空画布、只把那一组元素摆上去，再导出存档。
  2) 模板记录数组（[{name, kind, elements, canvas?}]，同样要求图片内联）

选项（--name / --kind 作用于紧跟其后的那个输入文件）：
  --name <名称>      模板名，默认取记录自带的名，整版兜底为「整版 WxH」
  --kind <类型>      page | component | auto（默认 auto）
  --out <路径>       输出路径，默认 ${short(DEFAULT_OUT)}
  --replace          整包重建；默认与现有种子按模板名合并（同名替换，其余保留）
  --dry              只报告不写文件
  --check            只校验现有种子文件，不生成
  -h, --help`;

function die(msg) {
  console.error('✗ ' + msg);
  process.exit(1);
}

/* 仓库外的路径打相对路径会糊成一串 ../，这时直接打绝对路径 */
function short(p) {
  const rel = path.relative(ROOT, p);
  return rel.startsWith('..') ? p : rel;
}

/* ---- 种子文件读写 ---- */
function readSeed(text) {
  if (text.indexOf(MARKER) < 0) die('不是种子文件：找不到 "' + MARKER.trim() + '"');
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end < start) die('种子文件里没有数组');
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch (e) {
    die('种子文件里的 JSON 解析失败：' + e.message);
  }
}

function writeSeed(file, list, stats) {
  const head = '/* 内置模板种子：从导出档案生成，勿手改。\n' +
    '   首次打开（本机无模板记录时）写入 localStorage，之后即为可编辑、可删除的用户模板。\n' +
    '   生成命令：node tools/make-seed.js <导出存档.json ...>（共 ' + stats.tpls + ' 个模板 / ' +
    stats.imgs + ' 张内联图 / ' + Math.round(stats.bytes / 1024) + ' KB） */\n';
  fs.writeFileSync(file, head + MARKER + JSON.stringify(list) + ';\n');
}

/* ---- 元素与几何（与 js/templates.js 的 bbox / 组件归零保持同一套口径） ---- */
function bbox(els) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  els.forEach(function (e) {
    x1 = Math.min(x1, e.x); y1 = Math.min(y1, e.y);
    x2 = Math.max(x2, e.x + e.w); y2 = Math.max(y2, e.y + e.h);
  });
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/* 图片本体必须在文件里：引用式 {"$b":...} 指向的是作者本机的图片池，
   换台机器就是空图，所以这里直接拒收而不是生成一个坏种子。 */
function normalizeImages(els, where) {
  let imgs = 0, bytes = 0;
  els.forEach(function (e, i) {
    if (!e || e.type !== 'image') return;
    const at = where + ' 第 ' + (i + 1) + ' 个元素';
    if (e.src && typeof e.src === 'object') {
      die(at + '：图片还是引用式（$b:' + (e.src.$b || '?') + '）。' +
        '导出存档时图片池没打开或本体没回来——先刷新一次页面再导出。');
    }
    if (typeof e.src !== 'string' || !e.src) die(at + '：图片是空的');
    if (e.src.slice(0, 5) !== 'data:') die(at + '：图片不是 dataURL');
    /* srcId 带着作者本机的 key（且 key 里编了出生时间给回收用），
       两份档案的 key 撞号会让两张图共用一条池记录，所以新机器一律重新 mint */
    delete e.srcId;
    imgs += 1;
    bytes += e.src.length;
  });
  return { imgs: imgs, bytes: bytes };
}

/* ---- 输入 → 模板记录 ---- */
function toRecord(data, file, name, kind) {
  const where = short(path.resolve(file));
  let rec;
  if (Array.isArray(data)) rec = { list: data, file: where };
  else if (data && Array.isArray(data.elements)) {
    rec = {
      list: [Object.assign({}, data, { kind: 'page' })],
      file: where
    };
  } else die(where + ' 不是导出存档（缺 elements），也不是模板数组');

  return rec.list.map(function (t, i) {
    const at = where + (rec.list.length > 1 ? '[' + i + ']' : '');
    if (!t || !Array.isArray(t.elements)) die(at + ' 缺 elements');
    if (!t.elements.length) die(at + ' elements 是空的');
    const k = kind && kind !== 'auto' ? kind : (t.kind === 'component' ? 'component' : 'page');
    if (k === 'page' && (!t.canvas || !t.canvas.width || !t.canvas.height)) {
      die(at + ' 整版模板缺 canvas.width/height');
    }
    const els = JSON.parse(JSON.stringify(t.elements));
    const stats = normalizeImages(els, at);
    const fallback = k === 'component' ? '组件' :
      '整版 ' + (t.canvas ? t.canvas.width + 'x' + t.canvas.height : '?');
    const out = {
      id: t.id || genId(),
      name: name || t.name || fallback,
      kind: k,
      elements: els
    };
    if (k === 'component') {
      const b = bbox(els);
      els.forEach(function (e) { e.x -= b.x; e.y -= b.y; });
    } else {
      out.canvas = Object.assign({}, t.canvas);
    }
    return { rec: out, imgs: stats.imgs, bytes: stats.bytes };
  });
}

let idSeq = 0;
function genId() {
  /* 和现有种子同形状：base36 时间戳，尾巴防同一秒内撞号 */
  return (Date.now() + idSeq++).toString(36);
}

/* ---- 校验（也用于 --check） ---- */
function validate(list) {
  const problems = [];
  const ids = new Set(), names = new Set();
  let imgs = 0, bytes = 0;
  list.forEach(function (t, i) {
    /* 和 templates.js 的 wrapAll 过滤器同口径：过不了这里就过不了首次种子化 */
    const at = (t && t.name) || '[' + i + ']';
    if (!t || !t.name || !Array.isArray(t.elements) || !t.elements.length) {
      problems.push(at + ' 缺 name 或 elements');
      return;
    }
    if (t.kind !== 'component' && (!t.canvas || !t.canvas.width || !t.canvas.height)) {
      problems.push(at + ' 整版缺 canvas');
    }
    if (ids.has(t.id)) problems.push(at + ' id 与前面重复：' + t.id);
    if (names.has(t.name)) problems.push(at + ' 模板名重复（面板里会看到两个同名）');
    ids.add(t.id);
    names.add(t.name);
    t.elements.forEach(function (e, j) {
      if (!e || e.type !== 'image') return;
      imgs += 1;
      bytes += (e.src || '').length;
      const where = at + ' 第 ' + (j + 1) + ' 个元素';
      if (e.srcId) problems.push(where + ' 带着 srcId，回收会把它当本机图');
      if (typeof e.src === 'object') problems.push(where + ' 是引用式（$b），换机器打不开');
      else if (typeof e.src !== 'string' || e.src.slice(0, 5) !== 'data:') {
        problems.push(where + ' 图片不是内联 dataURL');
      }
    });
  });
  return { problems: problems, tpls: list.length, imgs: imgs, bytes: bytes };
}

/* ---- 命令行 ---- */
function main(argv) {
  const opts = { files: [], out: DEFAULT_OUT, replace: false, dry: false, check: false };
  let pendingName = null, pendingKind = null;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { console.log(HELP); return; }
    else if (a === '--name') pendingName = argv[++i];
    else if (a === '--kind') {
      pendingKind = argv[++i];
      if (['page', 'component', 'auto'].indexOf(pendingKind) < 0) {
        die('--kind 只能是 page | component | auto');
      }
    }
    else if (a === '--out') opts.out = path.resolve(argv[++i]);
    else if (a === '--replace') opts.replace = true;
    else if (a === '--dry') opts.dry = true;
    else if (a === '--check') opts.check = true;
    else if (a.startsWith('-')) die('未知选项：' + a);
    else {
      opts.files.push({ file: a, name: pendingName, kind: pendingKind });
      pendingName = pendingKind = null;
    }
  }
  if (pendingName || pendingKind) die('--name / --kind 后面没有跟输入文件');

  if (opts.check) {
    const target = opts.files.length ? path.resolve(opts.files[0].file) : DEFAULT_OUT;
    if (!fs.existsSync(target)) die('找不到 ' + target);
    report(validate(readSeed(fs.readFileSync(target, 'utf8'))), target);
    return;
  }
  if (!opts.files.length) die('没有输入文件（用 --help 看用法）');

  const built = [];
  opts.files.forEach(function (f) {
    const abs = path.resolve(f.file);
    if (!fs.existsSync(abs)) die('找不到输入文件：' + abs);
    let data;
    try {
      data = JSON.parse(fs.readFileSync(abs, 'utf8'));
    } catch (e) {
      die(abs + ' 不是合法 JSON：' + e.message);
    }
    toRecord(data, abs, f.name, f.kind).forEach(function (r) {
      built.push(r);
      console.log('  · ' + r.rec.name + '（' + r.rec.kind + '，' + r.rec.elements.length +
        ' 个元素，' + r.imgs + ' 张图 / ' + Math.round(r.bytes / 1024) + ' KB）← ' +
        short(abs));
    });
  });

  const base = opts.replace || !fs.existsSync(opts.out) ? [] :
    readSeed(fs.readFileSync(opts.out, 'utf8'));
  const list = base.slice();
  built.forEach(function (b) {
    const at = list.findIndex(function (t) { return t.name === b.rec.name; });
    if (at >= 0) {
      b.rec.id = list[at].id;          /* 沿用旧 id：面板缩略图缓存按 id 走 */
      list[at] = b.rec;
      console.log('  → 替换同名模板「' + b.rec.name + '」');
    } else {
      list.push(b.rec);
      console.log('  → 新增「' + b.rec.name + '」' +
        (opts.replace || !base.length ? '' : '（要更新现有的请带 --name，名字要和现有模板一致）'));
    }
  });

  const seenName = new Set();
  built.forEach(function (b) {
    if (!seenName.has(b.rec.name)) { seenName.add(b.rec.name); return; }
    die('两个输入文件都叫「' + b.rec.name + '」，后一个会顶掉前一个——请用 --name 区分');
  });

  const res = validate(list);
  if (res.problems.length) {
    res.problems.forEach(function (p) { console.error('✗ ' + p); });
    die('校验没过，没有写文件');
  }
  report(res, opts.out, opts.dry);
  if (opts.dry) { console.log('（--dry，没写）'); return; }
  writeSeed(opts.out, list, res);
  console.log('已写入 ' + short(opts.out));
  console.log('提示：老用户本机已有模板记录，不会自动拿到新种子（见 js/templates.js:203）');
}

function report(res, target, dry) {
  console.log((dry ? '校验通过' : target) + '：' + res.tpls + ' 个模板 / ' +
    res.imgs + ' 张内联图 / ' + Math.round(res.bytes / 1024) + ' KB');
  if (res.problems.length) {
    console.error('发现 ' + res.problems.length + ' 个问题');
  }
}

main(process.argv.slice(2));
