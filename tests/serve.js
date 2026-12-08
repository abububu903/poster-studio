/* 人工目测用的本地服务。复用冒烟那台 no-store 静态服务，别再敲 python3 -m http.server：
   那个服务不发 Cache-Control，浏览器走启发式新鲜度（按 Last-Modified 推算），改完代码刷新
   拿到的可能还是旧包——这正是从前 index.html 里一堆 ?v= 想补的洞。
   跑法：node tests/serve.js            →  http://127.0.0.1:8801/index.html
         PORT=9000 node tests/serve.js  →  换端口 */
const { startServer } = require('./browser');

startServer(null, Number(process.env.PORT) || 8801).then((srv) => {
  console.log('海报工坊 → http://127.0.0.1:' + srv.address().port + '/index.html（no-store，刷新必取磁盘上的代码）');
}).catch((e) => {
  console.error('起不来：' + e.message +
    (e.code === 'EADDRINUSE' ? '（端口被占，换个 PORT= 再跑）' : ''));
  process.exit(1);
});
