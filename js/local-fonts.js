/* ===== 本机字体清单：把「手打字体名」换成「本机真装了哪些」 =====
   走 Chrome 的 Local Font Access API（window.queryLocalFonts），四条边界先记住：
   - 要安全上下文（http://127.0.0.1 算）+ 用户手势 + 一次授权弹窗 → 只能在按钮点击里调，
     启动时自动读会被拒；
   - 只给名字（family / fullName / postscriptName），拿不到字体字节；
   - Safari / Firefox 没有这个 API，受企业策略管控的 Chrome 也可能关掉这条权限；
   - headless 冒烟里它返回空数组（实测 0 条，CDP 也没有 local-fonts 这个权限名可以预授权），
     所以流程断言一律拿桩喂一份清单，真清单只能人工目测。
   所以内置的 PS.FONTS 和「其他（手动输入）」都不删：这条只是多一个入口。 */
(function (PS) {
  'use strict';

  var cache = null;   /* 去重排序后的 family 列表；null = 这一页还没读过 */
  function key(s) { return String(s || '').toLowerCase(); }

  function hint(text) {
    PS.view.hud(text, window.innerWidth / 2, window.innerHeight / 2);
    setTimeout(function () { PS.view.hud(''); }, 2600);
  }

  PS.localFonts = {
    /* 浏览器有没有这个能力（不等于用户会给权限） */
    supported: function () { return typeof window.queryLocalFonts === 'function'; },
    list: function () { return cache || []; },
    /* 面板回显用：这个字体名在不在本机清单里。CSS 族名大小写不敏感，这里同样不敏感。 */
    has: function (name) {
      if (!cache) return false;
      for (var i = 0; i < cache.length; i++) if (key(cache[i]) === key(name)) return true;
      return false;
    },
    /* cb(err, 个数)。失败时不动 cache，面板退回内置那几项。 */
    load: function (cb) {
      if (!PS.localFonts.supported()) { cb(new Error('unsupported'), 0); return; }
      var p;
      try { p = window.queryLocalFonts(); } catch (e) { cb(e, 0); return; }
      p.then(function (fonts) {
        var seen = {}, out = [];
        (fonts || []).forEach(function (f) {
          var n = f && f.family;
          if (!n || seen[key(n)]) return;
          seen[key(n)] = 1;
          out.push(n);
        });
        /* 中文族名按拼音排，英文按字母排；不排序的话 300 多项等于没清单 */
        out.sort(function (a, b) { return a.localeCompare(b, 'zh-Hans-CN'); });
        cache = out;
        cb(out.length ? null : new Error('empty'), out.length);
      }, function (e) { cb(e, 0); });
    },
    /* 「文字样式」标题行右侧那枚蓝字入口。点它才要权限，读完把清单灌进下拉并刷新面板。
       文案固定不随读取结果变（用户口径）：读没读到看 HUD 和下拉里那一组。 */
    button: function (onDone) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'insp-head-link';
      b.dataset.role = 'local-fonts';
      b.textContent = '读取本机字体';
      b.addEventListener('click', function () {
        if (b.disabled) return;
        b.disabled = true;
        PS.localFonts.load(function (err, n) {
          b.disabled = false;
          hint(!err ? '已读到 ' + n + ' 个本机字体'
            : err.message === 'unsupported'
              ? '这台机器的浏览器读不了本机字体，用下面「其他（手动输入）」填字体名'
              : '没读到本机字体：浏览器把字体权限拦了（受企业策略管控时常见），改用手动输入');
          onDone();
        });
      });
      return b;
    }
  };
})(window.PS = window.PS || {});
