# 海报工坊 · 本地海报编辑器

在浏览器里做一张能直接发出去的图：**哪怕这台电脑装不了任何设计软件**。拖排版、套模板、改文字、修照片、导出 PNG，不用装、不用注册、不用会员，你的图也不会上传到任何地方。

[打开工具 →](https://abububu903.github.io/poster-studio/) · [English](#english)

作者：abububu903 · 许可见 [LICENSE](LICENSE)（© abububu903，保留所有权利）

## 适合做什么

在一台装不了设计软件的电脑上，打开网页就能开始做图。不用装、不用注册、不用联网。

适合手机海报、小程序推送图、通知封面、朋友圈配图这类「要得急、改三轮、内容全是字」的图；也适合改一张现成的图——裁剪、打码、换底色、抠掉一小块。

## 打开就用

- **点上面的「打开工具」直接进**，不用装任何东西，也不用联网 —— 页面里没有任何外部请求，断网也能打开。
- **链接打不开**（`github.io` 在中国大陆时好时坏）：下载本仓库，双击里面的 `index.html` 同样能用，内置素材和模板照常加载。
- **建议用 Chrome 或 Edge**：只有「读取本机字体」这一项是 Chrome 独有的，Safari / Firefox 打开其他功能都正常。

## 从头做一张

1. 打开就是 **1000×1500** 的白底画布（手机海报常用比例）。右侧「画布」里可切「小程序推送图」（520×416），或自己填任意宽高。
2. 左侧点「模板」→「整版」→ 点那条内置模板：画布上落下 **20 个元素**（标题、正文、色块、图形排好的一套），自动进入可编辑状态。
3. **双击**画布上的文字直接改字，右侧挑本机字体、调字号字重行距；文字颜色、色块颜色点一下就能换。
4. 左侧「图形」里挑一枚「爆炸贴」（自带 200×200），拖到角上，换个醒目的主色。
5. 右上「导出」→ 出一张 **1000×1500 的 PNG**，尺寸和画布一比一。

中途做错任何一步，**⌘Z / Ctrl+Z** 一路退回去（撤销栈留最近 50 步）。做一半想下次接着弄，什么都不用点 —— 它自动存在你自己浏览器里。要发给同事接着改，走「文件 → 存档（导出 JSON）」，那个文件连图一起带走；同事收到后点「文件 → 打开存档…」就能接着改。

## 有什么

| 你想要的 | 怎么做 |
| --- | --- |
| 摆元素 | 鼠标拖动、四角缩放、旋转；拖动时会自动出现**对齐参考线**，方向键可以 1px 微调 |
| 快速复制 | 按住 **⌥ / Alt 拖动** = 原地复制一份 |
| 管理一堆元素 | 多选后 **⌘G / Ctrl+G** 编组，**⌘⇧G** 拆组；图层前后顺序在面板里调 |
| 写字 | 双击即改；读本机已装字体（点「读取本机字体」列出），字号 / 字重 / 行距 / 字距 / 下划线 / 删除线 / 阴影 / 对齐 |
| 放形状 | 40 个单色图形（基础 10、箭头 8、装饰 12、标签气泡 10）。换主色 = 重新生成，可以随意拉扁拉伸、旋转，缩放不糊 |
| 用现成素材 | 12 张内置 PNG（元素 7、背景 1、标题 4），点一下按原图尺寸进画布 |
| 用现成模板 | 内置 7 个：1 个「整版」+ 6 个可复用组件（背景模板、容器 3 个、标题 2 个） |
| 存自己的模板 | 排好一版点「保存为整版模板」；选中几件点「保存为组件模板」。内置模板改完点「更新模板」会原地覆盖那一条，增件删件都存得回去 |
| 放自己的图 | 选本地文件、直接把图拖进画布、或者截图后 ⌘V 粘贴 |
| 改一张图 | 裁剪；马赛克、模糊（打码）；复制图章（抹掉一小块）；按容差换色（在图上点着吸色，最多 6 个色点） |
| 定尺寸和底色 | 画布宽高手填 + 两个预设 + 吸管取色；背景色任意 |
| 缩放视图 | ± / 1:1 / 适应窗口，范围 5%–800%，只影响你看的大小，不影响导出尺寸 |
| 交出去 | 导出 PNG（按画布尺寸 1:1）；或「文件 → 存档（导出 JSON）」把整份工程连同图片打成一个文件 |
| 读回存档 | 「文件 → 打开存档…」选中 JSON 即恢复整份工程（**会替换当前画布**）。文件不是本工具导出的会提示「存档打不开：文件不是本工具导出的 JSON」 |

## 快捷键

| 键 | 作用 | 键 | 作用 |
| --- | --- | --- | --- |
| ⌘Z / ⇧⌘Z | 撤销 / 重做 | ⌘C / ⌘X / ⌘V | 复制 / 剪切 / 粘贴 |
| ⌘A | 全选 | ⌘D | 原地复制选中 |
| ⌘G / ⇧⌘G | 编组 / 拆组 | ⌘⇧R / ⌘⇧T | 插矩形 / 插文字 |
| Delete | 删除选中 | 方向键 | 1px 微调 |
| ⌘+ / ⌘− / ⌘0 | 放大 / 缩小 / 1:1 | ⌥ + 拖动 | 拖动的同时复制 |

Windows 和 Linux 上 `Ctrl` 就是 `⌘`、`Alt` 就是 `⌥`。Esc：先收面板，再取消选中。

## 你的图会去哪儿

- **不会上传**：它是一个纯静态页面，没有服务器、没有账号体系，代码里也没有一条外部请求。
- **只存在你这台电脑的这个浏览器里**：排版结构和图片素材分开存在浏览器本机存储里，所以自动保存既不占网页内存、也不会外传。反过来说，**换浏览器、换电脑、清理浏览器数据 = 工程没了**。
- 要长期保存或发给别人，用「文件 → 存档（导出 JSON）」：**图片会一并打进那个文件**，换台机器打开也能接着做。
- 免费：放在 GitHub Pages 上不产生任何费用，你下载自己用也不需要。

## 已知边界

- **一张画布**，没有多页、没有图层面板（顺序能调，但没有 PS 那种图层树）。
- 导出的是**一张扁平 PNG**，不带透明分层；文字是排版结果，不是可继续编辑的矢量文件。
- 导出时要把整页重新绘制一遍再转成图片，所以**图大、元素多时会慢几秒**；画布超过像素上限会自动降倍率。
- 「吸管取色」用的是 macOS 系统取色器：某些软件开启屏幕内容保护时（聊天软件的防截图功能），它会吸到不准的颜色。界面里「吸管取色」旁边那枚 `i` 就是提示这件事，悬浮上去是「吸色不准时，请缩小或关闭防截图保护的软件」。
- 手机端没有适配；键盘手势按 Mac 布局标注。
- 内置素材是那 12 张 PNG + 40 个图形，不带商用图库；你自己的图、你自己的字体请自行确认授权（字体尤其注意）。

---

## English

- Make a poster on a machine where you can't install design software. It runs entirely in your browser — no install, no sign-up, no subscription, no upload. Drag, template, type, retouch, export a PNG.
- Built for the fast-turnaround kind of graphic: phone posters, mini-program push images, announcement covers, social feed cards. Canvas starts at 1000×1500 px; presets and any custom size are one field away.
- Seven built-in templates (one full page, six reusable components), 40 single-color vector shapes that recolor and stretch without getting blurry, 12 bitmap assets. Edit a template, then overwrite it in place.
- Real image retouching too: crop, mosaic, blur, clone stamp, and replace-a-color-by-tolerance picked straight off the picture.
- Auto-saves to your browser's local storage — nothing leaves the machine. File → "存档（导出 JSON）" produces one self-contained file with the images embedded, so it opens on another computer; your colleague picks it up with File → "打开存档…".
- Works offline; Chrome or Edge recommended (locally installed fonts are listed through a Chromium-only API). Ctrl = ⌘, Alt = ⌥ on Windows.
