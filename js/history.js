/* ===== 撤销 / 重做：快照式历史（深度 50） =====
   快照走引用式序列化（见 js/blobs.js）：图片字节不进快照，
   50 层历史只存结构与 srcId，体积从 MB 级降到 KB 级。 */
(function (PS) {
  'use strict';

  var past = [], future = [], last = null;
  /* 文字编辑会话开始时的基线：会话内第一次内容改动时压栈一次，
     让「这一整段输入」在历史里算一步（不是一个字母一步，也不是撤不掉） */
  var pending = null;
  /* 正在进行的一次「局部样式动作」（拖动取色器、点 B/I/U/S）。
     取色器拖动会连发几十个 input 回调，每个都压一步的话撤销栈会被同一次动作灌满，
     所以同一动作合成一步；动作之间（换属性或这次已收手）才各算一步 */
  var opKey = null;

  function depth() { return PS.LIMITS.historyDepth; }

  /* 快照解析可能要等图片池（缓存被挤出时），渲染与后续事件必须在回调里做 */
  function apply(snapshot) {
    PS.load(snapshot, function () {
      PS.bus.emit('state-reload');
      PS.bus.emit('history');
      PS.bus.emit('committed');
    });
  }

  PS.history = {
    /* 新基线（新建/打开项目后调用） */
    reset: function () {
      past.length = 0; future.length = 0; pending = null; opKey = null;
      last = PS.serializeCompact();
      PS.bus.emit('history');
    },

    /* 文字编辑会话开始（js/text.js 的 begin 调用）：
       上一次会话可能没收手（面板关掉没触发 change），这里一并清掉 */
    openSession: function () { pending = last; opKey = null; },

    /* 一次局部样式动作开始（见 js/text.js 的 applyProp/exec）：
       换一类动作就把「动作前的样子」记下来，让这一步在撤销里单独退得掉。
       同一类动作进行中重复调用是无害的（拖动取色器就是这样连发）。 */
    openOp: function (key) {
      if (opKey !== key) { opKey = key; pending = last; }
    },

    /* 这次动作收手了（input 之后紧跟的 change、或一次点击做完）：
       下次同类动作要另算一步，不然「先红后蓝」会被并成一次撤销 */
    closeOp: function (key) {
      if (!key || opKey === key) opKey = null;
    },

    /* 一次完整变更结束后调用，把变更前基线压入历史 */
    commit: function () {
      /* 文字编辑态下提交历史前先把 DOM 收进模型：否则基线不含本次已输入的内容，
         一次撤销会连带吃掉刚打的字和刚做的局部样式（见 js/text.js 的 flush） */
      if (PS.text && PS.text.flush) PS.text.flush();
      var cur = PS.serializeCompact();
      if (cur === last) { opKey = null; return; }
      past.push(last);
      if (past.length > depth()) past.shift();
      last = cur;
      pending = null;      /* 会话基线已经被这次提交消费掉了，别再压一遍 */
      opKey = null;        /* 整框这类外部改动把进行中的局部动作截断 */
      future.length = 0;
      PS.bus.emit('history');
      PS.bus.emit('committed');
    },

    /* 文字编辑期间的基线同步：把当前（已 flush 的）状态设为新基线，但不压栈。
       一次编辑会话里的连续输入算一个撤销单位，不是一个字母一步；更要紧的是
       让随后的 commit 拿到「已含这些内容」的变更前基线，否则撤销一步
       会把用户刚打的字一起退回。 */
    amend: function () {
      if (PS.text && PS.text.flush) PS.text.flush();
      var cur = PS.serializeCompact();
      if (cur === last) return;
      /* 会话内第一次改动：把会话开始时的样子压成一步，之后只挪基线 */
      if (pending !== null && pending !== cur) {
        past.push(pending);
        if (past.length > depth()) past.shift();
        future.length = 0;
      }
      pending = null;
      last = cur;
      PS.bus.emit('history');
    },

    undo: function () {
      if (!past.length) return;
      future.push(last);
      last = past.pop();
      apply(last);
    },

    redo: function () {
      if (!future.length) return;
      past.push(last);
      last = future.pop();
      apply(last);
    },

    canUndo: function () { return past.length > 0; },
    canRedo: function () { return future.length > 0; },

    /* 图片池回收用：栈里每一份快照都可能引用某张图，把它们拼成一段文本给扫描器 */
    snapshotText: function () {
      return past.concat(future).concat(last ? [last] : []).join(',');
    },

    /* 开发期体检：快照总字符数（图片字节不在这里面） */
    stats: function () {
      var bytes = last ? last.length : 0;
      past.forEach(function (s) { bytes += s.length; });
      future.forEach(function (s) { bytes += s.length; });
      return { undo: past.length, redo: future.length, bytes: bytes };
    }
  };
})(window.PS = window.PS || {});
