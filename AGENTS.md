# 海报工坊（poster-studio）

本文件只记录**从代码里看不出来的约定和坑**，给频繁改交互时用。改任何浏览器行为前先读 §2、§3、§4。

## 0. 一句话

原生 JS 海报编辑器：元素是 DOM 节点（CSS transform 定位），导出时栅格化到 canvas。
**零 npm 依赖、无构建步骤**，全局 `PS` 命名空间，index.html 的 `<script>` 顺序即依赖顺序（app.js 最后）。

## 1. 跑起来

以下命令都在仓库根执行。

两层验证，一条命令：

```
node tests/run-all.js          # 单测 + 真浏览器冒烟
node tests/run-all.js unit     # 只跑纯函数单测（秒级；改序列化/几何/色值时用）
node tests/run-all.js smoke    # 只跑冒烟（改任何浏览器行为时用）
node tests/run-all.js smoke 28            # 冒烟只跑第 28 段
node tests/run-all.js all 28,13           # 单测 + 冒烟跑 28 和 13 两段（13 会连 13-R/13-E）
```

退出码非 0 即失败——**闸门看退出码，别看输出**。单测层单独跑要写 `node --test tests/*.test.js`，写成 `tests/` 目录会 MODULE_NOT_FOUND。

冒烟环境由 `tests/browser.js` 自己搭，不需要手动起服务：

- 内置 http 静态服务，`startServer` 不传 port 就 `listen(0, '127.0.0.1')` 拿随机端口，响应**带 no-store**
- Chrome：`--headless=new --remote-debugging-port=0 --window-size=1600,1000`
- 被测 URL：`http://127.0.0.1:<port>/index.html`（smoke.js 的 `main()` 里拼成 `base`）
- `CHROME_PATH=<路径>` 换浏览器；`PS_ROOT=<旧 git worktree>` 跑负向对照

人工在浏览器里看效果：

```
cd 仓库根 && node tests/serve.js          # → http://127.0.0.1:8801/index.html（PORT=9000 换端口）
```

**防缓存收在这一台服务上**（`tests/serve.js`，直接复用 `tests/browser.js` 的 `startServer`，跟冒烟同一份实现、同一个 `no-store`）。所以：

- **别再往 index.html 加 `?v=`**，25 处手工版本号在 r122 已经全部删掉。`python3 -m http.server` 也别再用——它不发 `Cache-Control`，浏览器按 `Last-Modified` 走启发式新鲜度，改完代码刷新拿到的还是旧包（这正是当年那串 `?v=` 想补的洞）。
- 剩下的唯一手工标记是 index.html 顶栏的 `<span class="build-tag">r…</span>`（**现值以 index.html 为准，文档里不抄这个数**，它每轮都在动）：**动了 js/css 就 bump 它一位**。`smoke.js` 的 `diskTag`（从磁盘正则抠 `>r\d+<`）会拿它跟页面里的值对账，改了代码忘了 bump 只是少一位编号，不会假绿——但你自己也就分不清跑的是哪一轮了。

## 2. 交互验证协议（先认档，再按档做）

### 2.0 先分档：这次改动值多少秒

闸门固定成本只有 ~9 秒（冷启动 3s + 尾部「控制台与网络」审计 5.8s），**其余 51 秒是一堆跟本次改动无关的场景，而它们现在可以按段号跳过**（选段跑法见本节末尾）。所以先认档，再决定跑什么：

| 档 | 这次改的是什么 | 必做 | 明确不要做 |
|---|---|---|---|
| **A 数据行** | `js/shapes.js` 的 `DEFS` 加/减形状、`materials-data.js` / `templates-seed.js` 条目、颜色/尺寸常量、`PS.LIMITS` 数值 | **一张截图**（新格子画得出来、面板不溢出、拉扁不变形）——这才是 A 档的验证本体；unit 照跑一次当兜底（约 1s），但要说清楚：`shapes.test.js` 不遍历 `DEFS`，它对新增那一行基本无话可说 | **不补断言**：`[31]` 已经把 `PS.shape.insert` → 变形 → 真点格子换形 → 阴影 → 缩略图比例 → 老存档补齐跑了一遍，`tests/shapes.test.js` 6 条盖住 `src`/`syncSrc`/`swap` 的纯函数面。新增那一行 `DEFS` 走的全是这些既有路径，不跑冒烟 |
| **B 样式几何** | CSS、`applyStyle` 分支、面板布局、手柄长相、`--hs`、控件默认值 | unit + 冒烟**选段**：`grep -n "console.log('\\\\n\[" tests/smoke.js` 挑标题对得上的那 1–2 段号，`node tests/run-all.js smoke 28` 这样跑（实测 12–16s）+ 截图；要量效果就走第 8、9 条那两把像素尺子 | 不补流程断言；只有当现有断言**量不到**你要的那个视觉属性时，才补一条测量断言 |
| **C 手势状态** | `interaction.js` 的 `start*` / `pt` 三份副本 / 选中四个入口 / `PS.history` 提交时机 / 序列化 | **全套**：第 1、2、5 条一条不落 + 全量 `node tests/run-all.js`（约 60s） | —— 只有这一档值全量，相邻手势（resize / rotate / marquee / 空格平移 / 撤销）分散在好几段，选段选不全 |
| **D 文案** | `section('描边')` 这类分区标题、按钮文字、`<title>`、HUD/状态条提示语 | 见下面那段——**改文案等于改 selector**，冒烟必须跑，但不是全量：`grep` 命中在第几段就只跑第几段（实测 12–16s） | 不补新断言（unit 空跑，1 秒，无所谓） |
| **E 文档** | 只动 AGENTS.md / 注释 | 什么都不跑（`grep -rl AGENTS tests/ js/` 无输出，闸门不读这份文件） | 别跑闸门装样子 |

- 一次需求里混了档 → **按最高档走**（A<B<C）；拿不准就升档，升到 C 的代价是多 45 秒，降错档的代价是一轮返工。
- A 档已实测过一次（往 `DEFS` 加八边形/梯形/水滴，跑完又撤掉）：unit 0.5s + 截图脚本 2.2s ≈ **3 秒**收工；当对照又跑了一遍全量，56.5s、**203/203 一条没变**——形状个数没有任何断言在读，所以 A 档跳过冒烟是零代价，不是赌。
- **bump build-tag 不分档**：动了 js/css 就把 index.html 顶栏的 `build-tag` 加一位（上一轮 `a579408` 动懒加载那两文件，就是 r122 → r123），A 档也不例外。除它以外没有版本号要维护了，见 §1。
- **A 档那张截图怎么来**：别自己搭服务，临时脚本 `require('tests/browser.js')` 拿现成的 `startServer / launchChrome / connectCdp / evalIn / waitFor / killAndWait / rmTmp`（它自带的那个 http 服务**也发 no-store**，跟冒烟同一条防缓存路径）。开面板 = `document.getElementById('btn-shape').click()`，截整块用 `Page.captureScreenshot` + 元素 `getBoundingClientRect()` 当 clip。脚本放 `/tmp`，不进仓库。
- **拿导出当尺子量形状墨迹时，判「有墨」要按「非白」而不是按深色**：画布默认主色 `DEFAULT_COLOR = '#2F6BFF'` 蓝通道是 255，照面板图标那个 `#5b6472` 的深色判据去扫会得到空包围盒（实测静默返回 `墨宽: -1000000000`，不报错）。
- 下面第 1、5 条是 **C 档专属**；第 2、3、7、8、9、11、12 条是「只要你在写断言就得守」的技术条款；第 4、6 条一直生效。

**⚠️ D 档不是「没改代码」**：冒烟是**拿中文当 selector 找控件**的。实测 `tests/smoke.js` 里有 8 处 `textContent === '置顶' / '保存为整版模板' / '保存为组件模板' / '确定' / '取消'`（r143 起「更新模板」还另在段 34 的 `点('更新模板')` 这类 helper 实参里出现 11 次，改这个文案要一起 grep），4 处按分区标题 `indexOf('模板' / '选中位置' / '描边' / '阴影')`，另有 2 处拿 HUD/状态条文案判对错。改完文案不改这些串，段不是「断言红」而是**根本点不到按钮**。所以 D 档的固定动作是：`grep -rn "旧文案" tests/ js/ index.html` → 一处不落改掉 → **看这条 grep 命中在第几段，就只跑那几段**（`node tests/run-all.js smoke 23,28`，跑的是你自己那次 grep 有没有漏）→ 补一张截图核对 §5 那条 `.insp-sec-head:has(.ip-check-head) .insp-sec-title { width:44px; overflow:hidden }`（44px 那条只作用于带「启用」勾选的开关分区；裸 `.insp-sec-title` 是 `width:100%`，所以标题行右侧要放控件得自己补 `width:auto`，见 §5）；那 44px 只容约 2 个汉字，改长会被裁掉，闸门对此完全无感）。

1. `node tests/run-all.js smoke` 起真 Chrome 跑流程，但它跑的是**已经写进 smoke.js 的存量场景**（现 36 段 / 270 条，已经铺到文字编辑、面板布局、模板素材、形状、本机字体、模板编辑更新这些），**并不等于覆盖你刚改的那个手势**。改交互要在 smoke.js 里补一段对应场景，别只跑存量就交付。补的这段照抄 `if (want('NN')) { await scene(); … }` 这个壳：每段进来都先过一遍 `scene()`，上一段留下的元素/选中/缩放/面板已经被清干净了，**所以新段必须自己把现场建起来，不能接着上一段的状态写**（段独立性靠这个保证，见本节末的三条规矩）。
2. 手势必须用 CDP 真实输入：`realClick / realDrag`（smoke.js 顶部，都建在 `mouseAt` 上，`mouseAt` 直接发 `Input.dispatchMouseEvent`）、`realKey`（发 `Input.dispatchKeyEvent`）。
   **合成 `dispatchEvent('mousedown')` 测不到这一整类 bug**——它不会把焦点从 contenteditable 移走，所以「点右面板控件→编辑区失焦→浏览器折叠选区」全测不到。已踩过：13 档全绿而用户实报两个 bug。
3. `realKey` 必须带 `text`，headless 里不带 text 的 keyDown 什么都不输入；⌘ 系要带 meta 位（alt=1 / ctrl=2 / meta=4 / shift=8）。
4. 新增原生 `confirm/alert` 要慎重：headless 里它会**把后续 CDP 调用整段卡住**（smoke.js 里那段「先把 `window.confirm` 桩成 `return true` 再操作」的注释标的就是这件事，实测卡过两次）。
5. 补跑相邻手势：动 move 就要回测 resize / rotate / marquee / 空格平移 / 撤销。它们共用 `PS.interaction.init` 里挂在 `document` 上的那一个 pointermove/up 循环。
6. 报告结论时给出「哪一层、哪条断言」，不是「看起来没问题」。
7. **会弹系统文件选择框的按钮不能真点**（图片的「替换」就是）：headless 里文件框不走 `Page.javascriptDialogOpening`，第 4 条那个兜底救不了它，后面整段 CDP 会卡死。测法是临时换掉 `HTMLInputElement.prototype.click` 拦下那一跳，拿到 input 后用 `DataTransfer` + `Object.defineProperty(inp,'files')` 喂一个 File、再发 `change`（smoke [30]）；**桩必须当场还原**。
8. 要量「渲染出来的效果」而不是「样式写没写」，就借导出当像素尺子：`PS.exporter.png(1)` 拿 dataURL → 画进 canvas → `getImageData` 取点。同页第二次自动下载会被 Chrome 拦（第 4 项那个坑的另一面），但 promise 照样返回图，够用。注意先算清楚取样点在哪条分支上，否则测到的是白底。
9. 量「矢量形状画出来多大」要分两种尺子。① **画布上的形状**：导出图当好使（r121 实测盒 400×200 → 导出里 368×184，改前只有 184×184）。② **形状面板里的缩略图**（CSS `object-fit` 的盒子）：导出量不到，只能 `Page.captureScreenshot` 截整页、把 PNG 回灌进页面再 `getImageData` 取样——直接 `drawImage(那张 SVG data URI)` 到 canvas 会给假结果（这条路不认 `preserveAspectRatio`，怎么拉都是原比例）。这条路三个静默坑：截图按设备像素而 rect 按 CSS px（本机 headless 实测 dpr=1 所以这次没咬到，换环境要乘 `naturalWidth / innerWidth`）；格子在 `.tpl-list` 这种滚动容器里，不 `scrollIntoView` 等于量了一段根本没画出来的区域；包围盒必须取 min/max，记「第一个/最后一个碰到的有墨像素」会把圆的顶端弧线当成最左边（实测把 368 量成 202）。
10. **合成「点画布」必须 down + up 成对，事件顺序照真实浏览器**（`pointerdown, mousedown, pointerup, mouseup, click`）：只发 `pointerdown` 曾让 `interaction.js` 里模块级的 `drag` 永远 armed（`startMarquee` 挂上去的，只有 `document` 的 pointerup 会 `drag = null`）。下一段第一次真鼠标点击先跑的是那个陈旧 `up` → 凭空 `PS.setSelection([])` 取消选中 → 右面板退回「模板」表单 → 后面的控件按 rect 坐标去点就全落空。实测：`smoke 22,31` 连跑红 5 条，`smoke 31` 单跑 52/52 绿，`smoke 23,31` 绿——[23] 只用 `.click()` 不用真鼠标，所以不放电。**全量绿不代表干净**：当时残留手势被 [26] 第一次真点击放掉了，那一下点击本身被吃掉，只是 [26] 的断言不依赖它。
    - **产品侧 r126 起有了三个出口**（`abortDrag()`，走各手势的 `cancel`）：下一个主指针 `pointerdown`（document capture 层，条件是 `drag && e.isPrimary !== false`——第二根手指、笔的副指针不许掐掉正在跑的手势）、`pointercancel`（document capture，浏览器自己会发，比如触摸被系统抢走）、以及**手指已经不在了的 pointermove**（`drag.move` 之前先判 `e.buttons === 0`）。第三条是量出来的那条真路径——Chrome 的合成输入管线会自己纠正按钮状态，所以「按下不松开再移动」在真浏览器里复现不出来，但**窗口外松开、系统抢走指针**这两个人工场景丢的就是 `pointerup` 本身。写码时记住 `cancel` 是每条手势都得给：`startMarquee` 那条故意**不改选中**，只撤虚线框，不然「按下就取消选中」的行为会变；其余五条的 `cancel` 跟 `up` 是同一个函数（`endCommit` / `endDrag` / `endPan`），因为「拖到哪儿停下」对它们不重要。`abortDrag()` 自己先清 guides + hud 再调 `cancel`，所以残留的吸附线和 HUD 不会挂在那里。
    - 第三条出口是**双刃剑**，改这条监听前先想清楚：实测把判据写宽成 `e.buttons <= 1`（连正常左键拖拽都掐），前三组断言**一条不红**，只有那条 `buttons=1` 的真拖拽红（元素停在原地、`步` 没涨）。所以那段最后一条不是凑数——它是这条判据唯一的反向闸门。
    - 测法照 `[32]`：只发 `pointerdown` 把 `drag` 钉住。注意新代码里这一发同时也**重新装好**了 marquee（capture 的 abort 跑完，`viewport` 的 pointerdown 还会接着 `startMarquee`），所以每一组都要自己 `arm` 起手，不能假设「上一组钉的那次还在」。同理第 ③ 组要先 `arm` 再发 `pointercancel`——不 `arm` 的话它测的是上一条真点击的放电效果，旧代码照样绿（负向对照第一次跑就是这么假绿的）。
    - 加了这三个出口**不等于可以不写成对事件**：出口是兜底，陈旧手势被收掉的那一下，你原本想让它做的动作（marquee 的落点、move 的提交）就没了。测试仍然按第 10 条本体写。
11. **读右面板之前必须先跨一次 `await`**：`scheduleInspector`（panels.js）把 `renderInspector` 收进了 `requestAnimationFrame`，一帧最多刷一次。所以「同一次 eval 里改状态 + 立刻读 `#insp-body`」读到的是**上一帧的 DOM**——r143 写段 34 时就是这么连红 5 条并崩在 `null.querySelectorAll`（面板还没换成更新入口，`点('更新模板')` 拿到 null）。正确写法：一次 eval 只改状态 → `await sleep(350)` → 再一次 eval 读面板。
    - 同一段里还有个假绿等着：`applySelection` 在选中集合没变时**直接早退**，不 emit `selection`，于是什么都不刷。只改元素内容的动作（套用模板）必须自己 `PS.bus.emit('inspector-refresh')`，且测试里**别手动补这一下**——手补了就把产品侧的漏刷遮掉了（段 34 就是这么从「绿但没验到」改成「靠自己的刷新」）。
12. **分区标题自己就是一枚 `button.insp-sec-title`**（`.insp-sec-head` 只在传了 headNode 时才存在）：拿 `sec.querySelectorAll('button')` 拼按钮串，不滤掉它就会混进「模板」两个字，看着像断言绿其实文案对不上（`[23]` 全按文案精确 filter 所以没踩到）。同理，比「两个元素带同一个印记」别写 `/^([^,]+),\1$/`——旧代码的 `无,无` 照样绿；去 localStorage 把那条记录的真 id 抠出来比。

实测参考：改一个手势（新增 4 条断言 + 1 条组语义边界）从写码到全绿，两层闸门约 60 秒（当前 36 段，静态 264 行 `record(`（含函数定义那一条）、部分在循环里，实跑 270 条；单测 72 条）。**全量冒烟的时间分布**（2026-10-15 实测，只跑冒烟层，全量 69.0s；段 34 是 r143 新增，单跑 13.2s、加进来之后全量复测 71.9s）：

```
 3s   段 1–12   冷启动 / 插元素 / 放照片 / 撤销 / 导出 / 存档冲突   ← 恒跑
26s   段 13–16  文字编辑集群（局部样式、真鼠标真键盘、就地编辑重建节点）← 最大一块
11s   段 17–29  焦点 / 快捷键 / 拖放 / 模板素材按需加载 / 面板布局 / 侧栏 / ⌥ 拖拽 / 描边阴影
 4s   段 30     图片面板「编辑」行 + PNG 阴影跟轮廓
6.6s  段 31     形状
3.1s  段 32     丢失的 pointerup / 陈旧手势的出口
5.6s  段 33     本机字体（清单注入 / 回显 / 两种读失败）
 ≈4s  段 34     模板编辑与更新（套用即编辑 / 入口常驻 / 点击即覆盖 / 新增即并入 / 三个复制出口）
5.8s  段 11     控制台与网络审计（收尾）                              ← 恒跑
```

**只跑相关段已经落地**（2026-10-14 段独立性改造）：`node tests/run-all.js smoke 28`、`node tests/run-all.js all 28,13`，不经闸门就 `PS_SMOKE_ONLY=28 node tests/smoke.js`。实测：单段 12.0s（32）/ 12.3s（28）/ 14.6s（33）/ 16.0s（31，形状最贵）/ 18.6s（13 连带两个子段）/ 20.8s（29+30）/ 13.2s（34），全量 71.9s（r143 复测）。跳不掉的固定成本是启动链 + 审计（约 9 秒），所以**选段的收益有上限：再少的段也不会低于 12 秒**。24 个可选段全部单独跑过一遍，各段绿。

选段有三条规矩：

- `[1]–[12]` 启动链和 `[11]` 审计恒跑，段号只对 `[13]–[34]` 有意义；选 `13` 自动连 `13-R`、`13-E` 一起跑（子段共用它的夹具）。**段号写错是 exit 2 并列出可选段号**，不会静默退化成「只跑了启动链也算绿」；选段跑完输出会写明「这一趟只验了 N 条，不等于全量绿」。
- 每段进来先过 `scene()`（`tests/smoke.js` 的段公共夹具区）：结束就地编辑、退像素/裁剪模式、关三个侧栏面板、清选中、`newState` + `renderAll(true)` + 滚动回正中、`history.reset`。**新增段必须自己把现场建起来，不许吃上一段留下的状态**；被两段以上用到的夹具（`SETUP` / `IMG` / `CLEAR` / `ctr` / `deleteWorks`）一律放公共区——藏在段体里「只跑那段」就是 ReferenceError。段引子注释 `/* --- N. ... */` 的号已跟 `console.log('\n[N]` 对齐（改造时订正了 12 处没跟着顺延的旧号）。
- `scene()` 里那个视野重置**只能用 `renderAll(true)`（走 `fitZoom`），不能写 `setZoom(1)`**：默认画布比 1600×913 的 headless 视口高，1:1 时画布上半截跑到视野外，段里按 `getBoundingClientRect()` 算出来的真鼠标点会命中顶栏——改造当天就是这么把段 31 的「双击形状开替换面板」弄红的（`命中 HEADER.#topbar`、面板 `开着:false`）。fit 之后整幅画布都在视野里，坐标怎么算都点得到。

段号已理顺（原先 `[17][18][19]` 各出现两次，重复那批连同后面 9 段顺延为 `[20]–[31]`）。现在 `[1]–[34]` 唯一，`[13-R]` `[13-E]` 是 13 的子段，所以共 36 段。唯一一处编号 ≠ 执行顺序的是 `[11]` 审计：它编号在前、实跑在最后，选段时别按号顺序猜它。

闸门很便宜是相对返工说的——**C 档改完自己跑绿再回话**，不要攒着让人工试；A/B/D 档别拿全量冒烟当仪式（B/D 挑相关段跑，12–16 秒）。

## 3. 坐标与缩放模型 ⚠️ 本项目最贵的坑

- state 里存的是**未 transform 的画布 CSS 像素**；屏幕坐标 ÷ `PS.view.zoom` 才是模型坐标。
- 换算逻辑**抄了三份**，改缩放/改 stage 定位时必须同改三处，否则出现「冒烟绿了但裁剪和像素编辑选区偏移」：
  - `js/interaction.js` 的 `pt(e)` = `(clientX - stage.rect.left) / PS.view.zoom` ← 主
  - `js/crop.js` 的 `stagePt(e)` 同公式副本
  - `js/pixel.js` 也有一份自己的 `stagePt(e)`，外面再包一层 `toCanvasPt(p)` 换算到裁剪区像素
- 屏幕空间阈值一律**除以 zoom**，否则放大后吸附变松：`snapBox` 开头的 `const T = 6 / PS.view.zoom`；裁剪手柄同款 `10 / PS.view.zoom`，算完写进 CSS 变量 `--hs`（crop.js 搭裁剪 UI 那一段）。
- **`#viewport` 的居中只能用 `#scaler { margin: auto }`，不许换回 `align-items/justify-content`**：画布比工作区高（1:1 的竖版海报必然如此）时，居中 flex 项的**上半截溢出是滚不回去的**——`scrollHeight` 只把底部溢出算进去，实测 `上:-317 / 可滚 318px`，用户看到的就只是「页面被裁了、滚不到顶」。`safe center` 能治这个，但 Chrome 115 以前整条声明作废、老内核行为不一致，auto 边距在没有 free space 时归 0，两头都对。冒烟 `[17]` 有两条量这个：1:1 滚到顶/到底都要留白 0、适应态上下左右留白相等。
- DPR：交互层完全不碰 devicePixelRatio，只在导出层处理（js/export.js）。
  导出另有面积上限，超限 `toDataURL` 会**静默给空白图**（export.js 的 `MAX_PIXELS`，命中前用 `width*scale*height*scale` 比一次，超了走 `hint()` 报错）——测大图不要误判成渲染坏了。
- 边界：`PS.LIMITS = { minSize: 8, minZoom: 0.05, maxZoom: 8, historyDepth: 50 }`（model.js 顶部）。

## 4. 状态所有权

| 状态 | 位置 | 谁能写 |
|---|---|---|
| 单选 | `PS.sel`（model.js 顶部） | 仅 `PS.selectSingle/select/setSelection/toggleSelect`（interaction.js，四个都收口到 `applySelection`） |
| 多选集合 | `PS.selIds`（model.js 顶部） | 同上 |
| 模型元素 | `PS.state.elements` | 经由命令/手势，改完必须 `PS.history.commit()` |
| 拖拽中的临时位移 | 闭包内局部变量，**不进 store** | `startMove/startResize/startRotate` |
| 当前那个手势（`drag = {move, up, cancel}`） | `js/interaction.js` 模块级变量，**全场只有一个** | 只有 `start*` 能装它；`document` 的 pointerup 与 `abortDrag()` 是仅有的两个出口 |
| 撤销栈 | `js/history.js` 私有 `past/future` | 只经 `commit()` / `amend()` |

- **`drag` 是模块级的一个格子，不是一个栈**：任何 `start*` 都直接覆盖它，所以「上一个手势没收尾」这件事只有一个表现——它的 `up` 挂到了下一次点击身上。`abortDrag()`（interaction.js）是唯一的手工收口，被 §2 第 10 条那三个出口调用；它先 `drag = null` 再清 guides/HUD，最后调这个手势自己的 `cancel`。**新加手势必须给 `cancel`**，不然它被 abort 时屏幕上留东西。

- `PS.sel` 和 `PS.selIds` 是**视图态，不进序列化**（源码注释已标），所以刷新页面后选中丢失是设计如此，不是 bug。
- 落历史的纪律（代码里已经是这么做的，别改回去）：一个手势只在 **pointerup 提交一次**。见 `startMove` 的 `up`（还带 `if (moved)` 判据）与 `startResize` / `startRotate` / `startGradDrag` 各自的 `up`。**禁止在 pointermove 里 commit**，50 步栈会被拖一次撑爆。
- 文字编辑例外：用 `PS.history.amend()` 同步基线而不压栈——一次编辑会话算一个撤销单位，不是一个字母一步（实现就在 `js/history.js` 的 `amend`）。`commit()` 内部会先 `PS.text.flush()`，别绕过。
- 序列化入口只有 `PS.serialize()` / `PS.serializeCompact()`（model.js），加载走 `PS.load(json, cb)`（同文件）。

## 5. 交互实现约定

- 画布手势统一用 **Pointer Events**（interaction.js / crop.js / pixel.js）；但右侧控件历史上用 `mousedown`（panels.js 的 `renderTextForm` 里字体/字号/颜色/粗斜体各一条，fill-picker.js 的 `renderBar` 里色条拖动那一条）。**混用是既有状况，不是你的重构靶子**——新增画布手势用 pointer，动面板就沿用它本地的 mouse 事件。
- 事件层级（都注册在 `PS.interaction.init` 里）：`stage` pointerdown = 命中分流 → `viewport` pointerdown = 画布外灰区 → `document` pointermove/up = 全局拖动循环。新监听器先确认该注册在哪一层；`document` 层的 capture 已被右键菜单的关闭监听占用（Esc / scroll / resize / blur 各一条）。
- **修饰键 ⌥（alt）在画布上有两条既有语义，加新手势前先想清楚跟哪条**：⌥+按下（`stage` pointerdown 的 `.el` 分支）= *只选组内单件*，这是给改组内单件属性用的；⌥+拖过 0.5px 阈值 = *拖出副本*（`startMove` 的 ⌥ 分支 → `dupForDrag`）。因为 ⌥ 起手就把选中收到单件，所以「拖组里一件」复制出来的是**独立元素、不继承原组**——与 ⌘D 一致；只有整组都在拖拽集合里时才另立新组。
- 裁剪与像素编辑有**互斥短路**：`PS.crop.isActive()` / `PS.pixel.isActive()` 为真时框选、平移、双击都直接 return（`PS.interaction.init` 里 `stage` pointerdown、`viewport` pointerdown、`drop` 三个分支两条都挡，`dblclick` 只挡像素编辑那条）。加新手势要决定自己站在这条短路链的哪一侧。
- 阈值/魔法数字集中或就近命名，别在回调里裸写；HUD 统一走 `PS.view.hud(text, clientX, clientY)`。
- **「画布」那一格（`#canvas-w` / `#canvas-h` / `#canvas-bg` / `#canvas-preset`）是 index.html 里的静态标记，不吃 `renderInspector`**：只有 `PS.canvasPanel.sync()` 会按模型回刷它，而 `sync()` 挂在三个点上——`panels.init`、`state-reload`（撤销/重做走这条）、以及**每一个「换掉整包 `PS.state`」的入口自己调**。所以新增一个换项目/换存档的入口时，`PS.view.renderAll()` 之后必须补 `PS.canvasPanel.sync()`，否则舞台已经按新模型画了、控件还挂着上一个项目的色和尺寸（实测：新建项目后模型 `#FFFFFF 1000×1500`，色板仍显示 `#8b4a4a`）。`PS.load()` 本身**不**负责回刷——模板套用那类只改 `state.canvas` 的操作走 `PS.panels.syncCanvas()`，同一个口子。
- **数字框优先用 `PS.ui.numInput`，index.html 里手写 `<input type="number">` 等于丢掉三件事**：① 不在 form 里的数字框**按回车根本不发 change**（实测敲完值焦点还在框里、什么都没提交），② 聚焦不整值选中 → 在 1000 中间点一下敲 820 会拼成 1080200 再被上限夹住，③ min/max 只写在属性上对键盘输入不校验。这三条 `ui.js` 的 numInput 都处理了（`change` 是唯一提交路径，回车转成 `setTimeout(blur)`），`#canvas-w`/`#canvas-h` 是仅剩的两处手写框、已就地补齐同款监听。测这类框时**别去读 `selectionStart`**：Chrome 对 `type=number` 一律返回 null，只能看敲下去的结果值是替换还是拼接。
- **开关型分区（`gatedSection`：描边 / 阴影）的折叠权归「启用」勾选，不归标题**：未启用时分区强制 `collapsed`、标题按钮 `disabled`（CSS 另补 `pointer-events:none` 连 hover 一起收掉），勾上才展开并把开合交回标题。所以这类分区**不读 `collapsedSecs[title]`**（`section()` 读的那一下会被紧接着的 `setOpen()` 覆盖）；给新的开关分区时别指望折叠状态跨重渲染保留。
- **标题行右侧的控件要落在「上面控件的起始线」上，靠的是把标题压回标签列宽**：`.insp-sec-head:has(.ip-check-head) .insp-sec-title { flex:none; width:44px; overflow:hidden }`（= `.ip-row .lab` 的宽）。**r139 起这条用 `:has()` 只圈住带「启用」勾选的开关分区**（描边 / 阴影 / 笔刷），因为「文字样式」那一行右边挂的是一枚文字链接，标题四个字不能被裁。副作用保留：走 head 行的勾选分区，标题仍只容得下约 2 个汉字，加第四个前先想清楚文案。
- **标题行里新加控件走 `.insp-head-link`**（现在只有「读取本机字体」）：`margin-left:auto` 顶到行尾、`font-size:12px`、蓝字 `#2f6bff`、无边框无底色。**两个坑**：① 它是 `section(标题, headNode)` 的 headNode 传进去的，跟标题 `<button>` 是兄弟节点，所以点它**不会**触发折叠（这正是把按钮从正文行搬到标题行的目的）；② 必须自己带 `width:auto`——`.insp-sec-title` 裸规则是 `width:100%`，44px 那条一被 `:has()` 收窄，标题就吃满整行、把链接顶到面板右缘外 66px（实测红过一条、并级联成下拉读不到本机组）。
- **一行里并排「色块 + 数字框」不要用 `pair()`**：`.ip-pair .u input { width:100% }` 会把 34px 的色块拉成半行宽。走 `colorNumRow()`（色块裸放进 `.ip-pair`，数字框才包 `.u` 带角标）。同理别为了对齐把控件塞进 form 之外的裸 input——见上条 numInput。
- **「填充·颜色」那一格跟「画布 · 背景」色块是同一个长相**（r135）：`.fp-trigger` 就是 40×28 / `1px solid #dde1e6` / radius 6 / padding 2 的按钮，里面**只有** `.fp-swatch`（`width:100%` 填满、radius 3、透明走棋盘格 background-image），**「纯色 / 渐变」那两个字已经删掉**（`.fp-label` 这条 CSS 和两处 `createElement('span')` 都没了，`fill-picker.js` 的 `refreshBtn` 也不再回写它）。矩形（`panels.js`）和图形（`form-image.js`）两个表单共用这一个 class，改样式改 CSS 那一处就够，别在 JS 里补内联样式。
- **「字体」那个下拉是三层叠在一起**（r138 建、r139 定稿）：常用 2 项（`PS.FONTS` 只剩苹方 / 雅黑——一台机器上必然在，不需要读本机清单；其余族名不再写死）+「本机（N）」optgroup + 末项「其他（手动输入）」。读本机的入口是「文字样式」**标题行右侧那枚蓝色文字链接**「读取本机字体」，不占正文一行、**读完文案一字不变**（他两条口径）。清单逻辑在 `js/local-fonts.js`（`PS.localFonts`：`supported` / `list` / `has` / `load` / `button`），走 Local Font Access API，四条边界记牢：**只能在用户手势里调**（spec 要 transient activation，没有手势直接 reject `SecurityError`，所以「进来就自动弹」做不到）、**只给族名拿不到字体字节**（所以导出全靠浏览器自己认这个族名，本机装了才画得出来）、Safari / Firefox 没有这个 API、**headless 冒烟里它是空的**（`typeof window.queryLocalFonts === 'function'` 但 resolve 到 0 条，CDP 也没有 `local-fonts` 这个权限名可以预授权）→ 冒烟段 `[33]` 一律拿桩喂一份清单，要验的是去重 / 注入 / 回显，不是 Chrome 的枚举。三条实现口径：下拉回显的 `known` 判据必须同时看 `PS.FONTS` 和 `PS.localFonts.has()`（只看那 2 项常用，就是换台机器「选了等于没选」）；读失败**不动 cache**（把已经读到的清单弄没比读不到更糟）；组标题的数字按组里真列出的条数写。数 optgroup 里的项用 `children` 不用 `.options`——这台 Chrome 的 `HTMLOptGroupElement` 上 `'options' in x` 是 false，照 `.options.length` 读会静默拿到 undefined。
- **界面上只剩一枚悬浮说明**（r135 起第一枚，r137 加过第二枚，**r146 按用户要求撤掉第二枚**；用户点名要的例外——r110 那轮把形状 / 素材 / 模板三块面板的 (i) 全撤了，冒烟 `[22]` 还在钉那三块没有 `.panel-info`）：只有**「画布 · 背景」色块后面的「吸管取色 (i)」**。结构：`<span class="tf-tip" data-tip="…">` 包住 `.tf-hint-text`（那行文字）+ `.tf-hint`（14px 圆点）。**悬浮走 CSS `::after` 气泡，不用原生 `title`**——title 要悬停近一秒才出、且只有那 14px 圆点能触发，用户实报「悬浮没有文字」。三条硬约束：① **面板里这一行是 `<div class="tf-row">` 而不是 `<label>`**，包在 label 里点它会顺着 label 打开取色器；② 文字靠 `.tf-row > .tf-tip { width:auto; flex:none }` 从 `.tf-row > span { width:30px }` 手里逃出来 + `white-space:nowrap`，否则折成两行（**这条 headless 视口量不出来，是用户肉眼报的**）；面板里字号不写死，继承 13px 才跟「背景」标签一致；**要加第二枚悬浮就再补一条容器级规则，别往 JS 里写内联样式**；③ 气泡 `right:0` 往左长、**宽 150px 是算出来的**：`#inspector` 是 `overflow:auto`，探到面板内容左缘外会被**静默裁掉**，而且往左溢出连 `scrollWidth` 都不涨（横滚量不到），只能拿「触发点右缘 − 气泡宽 ≥ 面板内容左缘」这条断言钉住（冒烟 `[22]` + 探针各一条）。验悬浮必须**真鼠标 `mouseMoved` 上去再读 `getComputedStyle(tip,'::after').visibility`**，`.click()` 和只读属性都不算。
- **顶栏署名是纯文字 `.tb-author`**（r146：原先包着「作者：abububu903 + (i)」那枚 `.tf-tip` 整枚撤掉，12px / `#8892a0` 改由 `.tb-author` 自己给）：**撤悬浮要连着删 `#topbar .tf-tip` 的两条规则**（选择器列表里那半条 + 单独补字号的那整条），留着就是死规则；文案仍是「作者：abububu903」（r142 起，实测宽 125px，原先那串内部署名 184px 会把顶栏撑破——**「`.tb-right` 右缘不越过 `innerWidth`」这条钉在冒烟 `[25]`，改署名文案就会撞它**）。
- **面板里「一行就一个动作」的按钮走 `.tpl-action`，不用 `.tpl-mini`**（保存为整版/组件模板、更新模板、补回内置模板）：`width:100%` 吃满整行让右缘跟容器齐平，六项样式逐条照抄「层级」那排的 `.ip-actions button`。`.tpl-mini` 留给录入行里的「确定 / 取消」——那是 34px 高、`#c6ccd4` 边框的另一种长相。
- **「套用即编辑」靠元素上那枚 `el.tpl` 印记**（r143 建、r144/r145 定稿，templates.js 的 `tagTpl`，两条套用路径各调一次）：印记 = 模板 id，右面板底部那枚 `.tpl-action` 于是从「保存为整版/组件模板」换成「更新模板」，列表里对应卡片描蓝（`.tpl-item.is-editing`）。
- **「模板」分区一块面板只挂一次、常驻**（r144 起）：`panels.js` 的 `mountTplSection` 在**每个分支**（空选中 / 单选属性 / 多选）都挂，挂哪一档问 `PS.tpl.sectionKind()`（`naming` 中按 `savingComponent` 站队；否则认到组件走 component，其余走 page）。**别再挂两块**——两个录入行会抢 focus，`BOOT_READY` 也依赖空画布时那一块存在。
- **组件档的识别判据是「印记全覆盖」，不是 `selGroupInfo().whole`**（r147 换的，别改回去）：`compRecOfSel()` ① 选中里带印记的那些必须同一条组件记录，且**该记录在画布上的印记元素一个不漏都在选中里**（缺一件就不给更新，否则那件会被抹掉）；② 选中里**一个印记都没有**（用户是「选中组件 → 点工具栏插了个矩形」，`PS.commands.insertRect` 把选中态滑到了新散件上）时，退一步认 `soleCompOnCanvas()`——画布上的印记全属同一条**组件**记录才算唯一，混进第二种印记或那是条整版都不认。整版档仍是 `pageRecOfCanvas()`（画布印记**按件数取多数**那条 page）。写回的集合由 `compMembers(rec, PS.selected())` 算 = 印记元素 ∪ 选中里的无印记元素，**不是** `PS.selected()` 本身。
- **`directUpdate` 的组件分支会就地改画布**（r147，唯一的写侧副作用）：新加那几件补上 `rec.id` 印记、并进印记元素所在的 `g` 组，`PS.history.commit()` 之后把选中扩成整组件。**这一步不是为了好看**：不接住，那件新元素下次一被单独选中就落到印记集合之外，再点一次更新会把刚加的东西抹回去（模板记录本身仍不进撤销栈，见下一条）。代价：更新一次 = 画布多一条可撤销记录 + 选中范围变化。
- **整版 = 多个组件的组合**（r145，用户定的口径）：`applyPage` **不再调 `asGroup`**，靠 `build()` 里 `regroupCopies` 原样换 id 保留记录里的分组划分；只有 `applyComp` 还并成一组。内置种子的「整版」那条 2026-12-02 用**用户本机导出的那张海报覆盖过**（r148：20 件 = 5 组 + 2 件散件，导出元素身上的 `tpl` 印记已剥掉——印记是套用时才打的；写法见 `js/templates-seed.js` 头注）——**旧存档里那条是一个大组的，套用回来仍是一大块**，只能用户在画布上拆好再点「更新模板」写回（`updateRec` 原样存画布的 `g`，所以拆完存一次就永久生效）。**没有模块级「编辑态」变量**，状态全挂在元素身上，所以撤销 / 新建项目 / 换存档 / 刷新都自愈，不需要补清理钩子（序列化是 `JSON.stringify(PS.state)`，印记跟着进项目存档，重开还能继续更新同一个模板）。三个复制出口各 `delete copy.tpl` 一次（model.js 的 `PS.dup`、interaction.js 的 `dupForDrag`、commands.js 的 `pasteClipboard`）——副本不该写回原模板；已知代价：⌘X+⌘V 共用 `copySelected`，印记会一起丢。套用后仍是**空选中**（整版），所以那两条路径必须自己 `PS.bus.emit('inspector-refresh')`，见 §2 第 11 条。
- **模板更新是「点击即原地覆盖」，不进撤销栈、不过录入行、不改名**（用户定的口径，r144：只覆盖，不另存）：`saveSection` 的按钮直接调 `directUpdate(rec)` → `updateRec(rec, liveEls)`（组件传 `compMembers()` 算出的「印记元素 ∪ 新增散件」、整版传画布全量）；`updateRec` 先备份 `{elements, canvas}`，`persistUser()` 失败要还原备份 + 再清一次 `thumbCache` 并重渲染；不管成败都要 `delete thumbCache[rec.id]`，并自己 `renderList()`（更新不经过录入行收场，卡片描蓝状态得自己跟上）。**录入行只剩「新建保存」一条路**，改名能力随 r144 撤掉（`namingRec` / `startUpdate` 已删）。按钮文案只写「更新模板」四个字、不拼模板名：`.tpl-action` 是 28px 整行，名字允许到 24 字必然折行溢出，是哪个模板由卡片描蓝和 HUD 回执说。
- **内置素材种子和内置模板种子的生效方式不同**：`js/materials.js` 每次开面板现读 `window.PS_MATERIAL_SEED`（`adopt()` 只过一遍字段），**不经 localStorage、没有 `restoreBuiltIn` 那套「只补不改」**——所以增删 `js/materials-data.js` 里的记录，用户刷新页面即刻生效；而内置模板改一条，对已有本机记录的老用户无效（见 §5 上一轮那条）。r149 按用户要求删掉「背景01」（`m00201`，876×47 的窄条），12 条 = 元素 7 / 背景 1 / 标题 4，冒烟 `[21]` 的分组数量断言钉着；已经插到画布上的那张不受影响（元素自带 dataURL）。
- **内置种子可以「从用户本机 localStorage 反向导出」重建**（r150，2026-12-08）：取法是在页面里读 `PS.TPL_STORAGE_KEY` → 收集 `{$b}` → `PS.blobs.prefetch` 预热 → `PS.blobs.get` 换回内联 dataURL → 拼成 `[{id,name,kind,elements,canvas?}]` 喂 `node tools/make-seed.js --replace`。这条路有两个坑：① **src 已经是内联串的元素别再拿它的 `srcId` 去池子里找**（「容器3」那张就是内联 src + 陈旧 srcId，找错就报「图片池缺本体」）；② `--name` / `--kind` 作用于**紧跟其后**的那个输入文件，选项要写在文件名前面。这轮动的是「背景模板」7 件 → 8 件（拿掉一张带第三方标识的图），`--replace` 顺带把种子里 9 个陈旧 `srcId` 清零——`normalizeImages` 本来就会 `delete e.srcId`，旧数据是更早的版本留下的。**冒烟 `[20]` 那条 `个数 === 7` 跟着改成 8**，包围盒 1039×600 没变（新图右缘仍是 1039）。**代价照旧：老用户本机已有记录，`restoreBuiltIn` 只补不改，拿不到这条新种子**，得他自己删了重补。
- **`make-seed.js --check` 只报问题数、不报明细，而且 exit 0**（`report()` 只打 `problems.length`）：要看逐条明细走 `--dry` 或正式生成，那两条路会打 `✗` 并拒绝写文件。同理记住 **`node tests/run-all.js | tail -30` 的退出码是 `tail` 的**——管道会把闸门的 1 吞成 0，要么 `set -o pipefail`，要么别加管道。
- **图片 / 矢量形状的阴影用 `filter: drop-shadow`，矩形才用 `box-shadow`**（view.js 的 `applyStyle` 三个分支：rect 用 box-shadow、text 用 text-shadow、image 用 drop-shadow）。原因是图片有透明通道，box-shadow 只会照着盒子画，透明 PNG 就得到一个方影子。导出那条 foreignObject → SVG → canvas 的路**带得住 CSS filter**（r119 实测：方影子指纹点从压暗变白底、轮廓影子点从白底变压暗），别因为「担心导出丢样式」就退回 box-shadow。
- **矢量形状是「带 `el.shape` 标记的 image 元素」，`src` 属于派生数据**（shapes.js 的 `svgOf(def, fill)` → data URI，固有尺寸 = `def.vb`）。所以：改画法要改 `svgOf`（手改 `el.src` 会被下一次 `setFill` 冲掉）；用户已有存档里躺的是旧规则生成的 src，`PS.load` 在 `PS.state = s` 后调 `PS.shape.syncAll()`（model.js）补回来——`el.shape` 在就意味着 src 可重生成，位图（`shape` 早被 image.js / pixel.js 删掉）不受影响。
- **`preserveAspectRatio="none"` 是形状能变形的唯一开关**（r121，写在 `svgOf` 里）：SVG 默认 `xMidYMid meet`，把圆拉成 400×200 的盒子时只有盒子在动、画仍居中保比例（实测画出来 184×184 → 补上这条后 368×184）。形状面板的缩略图不会被这条带坏，格子是方格 + `object-fit:contain`（实测椭圆在 36×36 里画成 34×21，仍是自己的比例）。
- **形状表单只有 填充 / 透明，故意不给描边**（2026-10-13 用户定的口径）：描边要烘进那张 SVG，粗细会跟着元素缩放、拉扁时横竖不等粗、路径外半截被 viewBox 裁掉，跟矩形的 CSS `border` 不是一回事。阴影要给（走上面那条 drop-shadow）。
- **这一路元素在界面上叫「图形」，在代码里叫 shape**（2026-10-14 用户改的文案，r125）：侧栏入口 `#btn-shape` 的 `<span>` 与 title、面板标题（`shapes.js` 的 `head.firstChild.nodeValue`，替换态是「替换为」）、属性分区标题（`form-image.js` 的 `section('图形')`）四处统一；`PS.shape` / `shapes.js` / `el.shape` 这些标识符不动。冒烟拿中文当 selector，`tests/smoke.js` 里读分区标题那句（`x.名 === '图形'`）跟着走。
- **双击形状走的是 interaction.js `.el-image` 分支里的形状那一支**：`PS.shapePanel.openForReplace(id)` 让面板进「替换为」态（标题变「替换为」、当前格子加 `.is-current`），点格子 = `PS.shape.swap` 只换轮廓，位置/尺寸/填充/透明/阴影全留着、也不新建元素；× 与 Esc 收面板（keyboard.js 把 Esc 先给面板，再落回取消选中）。位图双击仍然进裁剪，别把这两支合回去。
- 视图刷新走事件总线 `PS.bus`（model.js 顶部）：手势收尾时 `emit('inspector-refresh')`，历史变化 `emit('history')` / `emit('committed')`。不要直接调面板的渲染函数。
- 持久化：结构进 localStorage（`PS.STORAGE_KEY = 'poster-studio.project.v1'`），**图片 blob 进 IndexedDB**（js/blobs.js）。写冲突由 `PS.tabId()` + `PS.decideWrite()` 判定（model.js，`decideWrite` 的注释里标了 `bootMark` 那条例外），另有 `PS.newState()` 与 `copyKey()` 副本槽。
  → **验证时别在同一浏览器开两个编辑器实例**，会掉进冲突分支，测出来的不是你要的行为。

## 6. 禁区（改交互时不要顺手做）

- 不引入 npm 依赖、不建打包工具。零依赖是这个项目的既有选择，`tests/browser.js` 连 Playwright 都没用。
- 不重构相邻面板（panels.js / ui.js / canvas-panel.js / topbar.js）。
- 不要往 index.html 重新塞 `?v=`，也不要把人工目测换回 `python3 -m http.server`：防缓存这条路上只有 no-store 一个正确答案，见 §1。
- 不整读这几个大文件：`js/materials-data.js`（696KB）、`js/templates-seed.js`（367KB）、`js/pixel.js`（30KB）、`js/text.js`（33KB）。按行号取片段。
- 不为了让冒烟变绿而放宽断言；断言可疑就先用 `PS_ROOT=` 跑旧 worktree 做负向对照，确认它真的会红。
- 冒烟段**不许吃上一段留下的现场**（元素、选中、缩放、开着的面板都算）。段前 `scene()` 只保证「跟你没关系」，不替你搭场景：新段自己插元素、自己算坐标。这条不是洁癖——段独立性改造当天，`smoke 31` 单跑就红了，红的原因是它一直偷偷用前面某段留下的缩放值。

## 7. 提需求的方式

- 一次给**能共用同一轮验证**的改动（同一手势链上的打包提，不相关的拆开）。**跨档的别捆在一起提**：往 `DEFS` 加两个形状（A 档，1 秒）顺手带上改一个面板标题（D 档，要 grep 一堆 selector）——捆了就只能按最高档跑全量。
- 需求里能标档就标（「A：加 3 个形状」），不标我自己按 §2.0 认。
- 附标注截图，改动点编号 ①②③。
- 写清三件事：现状行为 / 期望行为 / 不该被影响的范围（通常会点名 §3 的三处副本或 §5 的短路链）。

## 8. 文件地图（交互入口）

**只写文件 + 函数名，不写行号**——行号是唯一必然腐烂的信息。定位靠搜名字：
`grep -n "function startMove" js/interaction.js`

### 主战场 `js/interaction.js`

- `PS.selectSingle` / `PS.select` / `PS.setSelection` / `PS.toggleSelect` —— 选中态唯一入口（⌥ 收到组内单件、shift 增删、按组撑满都在这一层）
- `PS.interaction.init` —— 所有指针监听的装配点：
  - `stage` 的 `pointerdown`：命中分流。先看 `dataset.handle`（`rot` → `startRotate`，其余 → `startResize`）；命中元素 → `startMove(e, PS.selected(), e.altKey)`；空白 → `startMarquee`
  - `viewport` 的 `pointerdown`：画布外灰区——取消选中 / 空格平移 / 框选
  - `stage` 的 `dblclick`：文字就地编辑、图片进裁剪（都强制单选）
  - `document` 的 `pointermove` / `pointerup`：**所有拖拽共用这一个循环**
- `startMove` —— 移动（单选/整组）+ 智能吸附。⌥ 分支、HUD、`if (moved)` 单次提交都在这一个函数里
- `dupForDrag` —— ⌥ 副本：零偏移，整组才另立新组（语义见 §5）
- `startResize` —— 缩放，支持旋转态、锚定对边/对角
- `startRotate` —— 旋转（shift 吸 15°）
- `startMarquee` —— 空白处拖拽框选（含 shift 追加选中）
- `startPan` —— 空格平移，只滚视口，不进历史
- `startGradDrag` —— 渐变方向拖拽
- `abortDrag` / `endCommit` —— 「没有抬起就收尾」的那条路：`abortDrag` 被三个出口调用（见 §2 第 10 条），`endCommit` 是 resize / rotate / grad 三者共用的 `up` 兼 `cancel`
- `snapBox` —— 吸附本体，阈值 `T = 6 / PS.view.zoom` 就在函数开头
- `alignSel` / `PS.groupBBox` —— 对齐与多选包围盒（面板的对齐按钮复用 `alignSel`）
- `nudge` / `flushNudge` —— 方向键微调，一串合并成一步历史
- `openMenu` 与右键菜单本体 —— Esc / scroll / resize / blur 都会关它

### 视图与命中（改手柄长相、光标、缩放读数在这儿）

- `js/view.js` —— `PS.view`（`zoom` / `panKey` / `hud` / `nodeOf` / `updateEl` / `updateEls` / `renderAll` / `showGuides`）；选中框的 8 个缩放手柄 + 旋转手柄 DOM、`data-handle`（nw…se / rot）与光标全在这一文件里
- `js/model.js` —— `PS.LIMITS`、`PS.bus`、`PS.state`、`PS.sel` / `PS.selIds` / `PS.selected()`；元素工厂 `makeRect` / `makeText` / `makeImage`；`PS.add` / `PS.remove` / `PS.dup` / `PS.idsOfGroup` / `PS.group` / `PS.ungroup`

### 相邻但独立（动手前先确认它们的互斥短路）

- 撤销重做 `js/history.js` —— `PS.history` 的 `commit` / `amend` / `undo` / `redo` / `stats`
- 快捷键 `js/keyboard.js` —— `PS.keyboard`；`document` 上一个 `keydown` 做全部分流（像素/裁剪/文字编辑各有前置 return），缩放键 ⌘= ⌘- ⌘0 ⇧⌘1 在这儿
- 裁剪 `js/crop.js` —— `PS.crop.isActive()` 会短路框选、平移、双击；自己另有一份 pointerdown 和一份坐标换算
- 像素编辑 `js/pixel.js` —— `PS.pixel` 同样有 `isActive()` 短路；`toCanvasPt`，文件大，按名字取片段
- 文字 `js/text.js` —— `editingId` / `begin` / `end` / `flush`；双击入口在 interaction.js
- 形状 `js/shapes.js` —— 私有 `DEFS`（一行一个形状：`name` / `cat` / `vb` / `body`，加减形状是改这张表，不是新造元素类型）+ `svgOf(def, fill)` + `PS.shape`（`src` / `insert` / `swap` / `setFill` / `syncSrc` / `syncAll`）与 `PS.shapePanel`（`renderList` 循环铺格子）；渐变填充走 `setFill`
- 命令 `js/commands.js` —— `PS.actions` / `PS.commands` / `PS.clipboard`
- 右侧面板 `js/panels.js`（多选走 `renderMultiForm`）、`js/ui.js`、`js/canvas-panel.js`、`js/topbar.js`
- 本机字体 `js/local-fonts.js` —— `PS.localFonts`：`button()` 造「字体」行下面那枚，`load()` 读清单并去重排序，`has()` 给下拉回显用；只在点击里调，见 §5 那条
- 填充取色 `js/fill-picker.js` —— 面板控件用 `mousedown` 而不是 pointer，且又有一份 rect 换算
- 图片与素材 `js/image.js`、`js/materials.js`；模板 `js/templates.js`（`tagTpl` 印记 / `sectionKind` + `compRecOfSel` / `pageRecOfCanvas` 判挂哪档 / `directUpdate` + `updateRec` 覆盖那一条，语义见 §5）
- 导出 `js/export.js` —— `PS.exporter`（png 栅格化；超过面积上限会**静默出空白图**）
- 启动装配与自动保存 `js/app.js`

### 别整读

`js/materials-data.js`、`js/templates-seed.js`（内联种子数据，几十万字符）、`js/pixel.js`、`js/text.js`

### 测试

- `tests/browser.js` —— 脚手架：no-store 静态服务 + headless Chrome + CDP（`startServer(rootDir, port)` 也给人工目测复用，别各抄一份，见文件头注释）
- `tests/serve.js` —— 人工目测用的那台固定端口服务（就是上面 `startServer` 的 10 行包装）
- `tests/smoke.js` —— 真浏览器流程与断言，`realClick` / `realDrag` / `realKey`（后两者已支持 modifiers）；段独立性靠三样东西：**段公共夹具区**（`SETUP` / `IMG` / `CLEAR` / `ctr` / `deleteWorks`）、`scene()`（段前重置）、`want('NN')`（选段守卫）
- `tests/*.test.js` + `tests/load-ps.js` —— 纯函数单测，Node 里用 vm 塞假 window
- `tests/run-all.js` —— 两层闸门，带超时兜底（页面主线程烧死要判失败，别挂着等人工中断），第三个参数是冒烟段号
