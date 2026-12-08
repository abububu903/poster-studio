/* 一条命令跑完两层验证：纯函数单测 + 真 Chrome 冒烟。
   跑法：node tests/run-all.js            两层都跑
         node tests/run-all.js unit      只跑单测（秒级，改纯函数时用）
         node tests/run-all.js smoke     只跑冒烟（改浏览器行为时用）
         node tests/run-all.js smoke 28       冒烟只跑相关段（段号见 smoke.js）
         node tests/run-all.js all 28,31      单测 + 冒烟选段
   负向对照：PS_ROOT=<旧的 git worktree> node tests/run-all.js
   退出码：任何一层红就是 1 —— 给闸门用，所以别看输出，看退出码。
   ⚠️ 带段号时冒烟只验了子集，输出里会写清楚跑了哪几段，别把子集当全量绿。 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const HERE = __dirname;
const ROOT = path.dirname(HERE);
const which = (process.argv[2] || 'all').toLowerCase();
if (['all', 'unit', 'smoke'].indexOf(which) < 0) {
  console.error('参数只认 unit / smoke / 留空，收到：' + which);
  process.exit(2);
}
/* 段号只在冒烟层有意义；写成 28 或 28,31 都行 */
const only = process.argv.slice(3).join(',').trim();
if (only && which === 'unit') {
  console.error('单测层没有「段」的概念，段号是给冒烟用的');
  process.exit(2);
}

function run(cmd, args, label, ms, env) {
  console.log('\n=== ' + label + ' ===');
  /* timeout 是给闸门兜底的：冒烟曾经因为页面主线程烧死而永远不退出（旧代码把就地
     编辑模式留在已销毁的元素上那次）。卡住要判失败，不能挂在那儿等人工中断。 */
  const r = spawnSync(cmd, args, {
    cwd: ROOT, stdio: 'inherit', timeout: ms,
    env: Object.assign({}, process.env, env)
  });
  if (r.error) {
    /* 超时也走 error（code=ETIMEDOUT、signal=SIGTERM），别报成「起不来」误导排查方向 */
    console.error(r.error.code === 'ETIMEDOUT'
      ? label + ' 超时被杀（' + ms / 60000 + ' 分钟）—— 当成失败'
      : label + ' 起不来：' + r.error.message);
    return 1;
  }
  if (r.signal) {
    console.error(label + ' 超时被杀（' + ms / 60000 + ' 分钟）—— 当成失败');
    return 1;
  }
  return r.status === 0 ? 0 : 1;
}

/* Node 的 --test 在部分 shell 下不展开通配符，这里自己列，避免「0 个用例也算过」。
   路径要给绝对的：spawn 的 cwd 是仓库根，只给文件名单测层会找不到文件。 */
const unitFiles = fs.readdirSync(HERE).filter((f) => f.endsWith('.test.js')).sort()
  .map((f) => path.join(HERE, f));
if (!unitFiles.length) {
  console.error('没找到任何 *.test.js，这本身就该算失败');
  process.exit(1);
}

let bad = 0;
if (which !== 'smoke') {
  bad |= run(process.execPath, ['--test', ...unitFiles], '单测（' + unitFiles.length + ' 个文件）', 2 * 60000);
}
if (which !== 'unit') {
  bad |= run(process.execPath, [path.join(HERE, 'smoke.js')],
    '浏览器冒烟' + (only ? '（选段 ' + only + '）' : ''), 15 * 60000,
    only ? { PS_SMOKE_ONLY: only } : null);
}

/* 只跑一层时别说「两层都绿」——报清楚这次验了什么 */
const ranName = { all: '两层', unit: '单测层', smoke: '冒烟层' }[which];
console.log(bad ? '\n闸门：未通过（' + ranName + '有红）' : '\n闸门：' + ranName + '全绿' +
  (only ? '—— 注意：冒烟只跑了选中的段 ' + only + '，不是全量' : ''));
process.exit(bad ? 1 : 0);
