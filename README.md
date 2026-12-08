# 海报工坊 · 本地海报编辑器

在浏览器里做一张能直接发出去的图：拖排版、套模板、改文字、修照片、导出 PNG。**不用装软件、不用注册、不用会员**，打开页面就是编辑器，你的图也不会上传到任何地方。

[打开工具 →](https://abububu903.github.io/poster-studio/) · [English](#english)

作者：abububu903 · 许可见 [LICENSE](LICENSE)（© abububu903，保留所有权利）

## 适合做什么

手机活动海报、小程序推送图、课程或群通知的封面图、朋友圈配图 —— 那种"要得急、改三轮、内容全是字"的图。它有现成的排版模板和一批装饰图形，改字换色就能出稿；手上已经有一张图要改（裁一刀、打码、换底色、抠掉一小块），也能在这里做。

## 打开就用

- **点上面的「打开工具」直接进**，不用装任何东西，也不用联网（页面里没有一条外部请求）。
- **担心链接打不开**（`github.io` 在中国大陆时好时坏）：下载本仓库，双击里面的 `index.html` 也行 —— 实测（Chrome 直接开 `file://`）：无报错启动，本机存储可写，12 张内置素材和内置模板照常加载出来。
- 想用本地服务边改边看：`node tests/serve.js` → http://127.0.0.1:8801/index.html
- **建议用 Chrome 或 Edge**：只有「读取本机已装字体」这一项是 Chrome 独有的，Safari / Firefox 打开其他功能都正常。

## 三分钟出第一张

1. 打开就是 **1000×1500** 的白底画布（手机海报常用比例）。右侧「画布」里可切「小程序推送图」（520×416），或自己填任意宽高。
2. 左侧点「模板」→「整版」→ 点那条内置模板：画布上落下 **20 个元素**（标题、正文、色块、图形排好的一套），自动进入可编辑状态。
3. **双击**画布上的文字直接改字，右侧挑本机字体、调字号字重行距；文字颜色、色块颜色点一下就能换。
4. 左侧「图形」里挑一枚「爆炸贴」（自带 200×200），拖到角上，换个醒目的主色。
5. 右上「导出」→ 出一张 **1000×1500 的 PNG**，尺寸和画布一比一。

中途做错任何一步，**⌘Z / Ctrl+Z** 一路退回去（撤销栈留最近 50 步）。做一半想下次接着弄，什么都不用点 —— 它自动存在你自己浏览器里；要发给同事接着改，走「文件 → 存档（导出 JSON）」，那个文件连图一起带走。

## 有什么

| 你想要的 | 怎么做 |
| --- | --- |
| 摆元素 | 鼠标拖动、四角缩放、旋转；拖动时会自动出现**对齐参考线**，方向键可以 1px 微调 |
| 快速复制 | 按住 **⌥ / Alt 拖动** = 原地复制一份 |
| 管理一堆元素 | 多选后 **⌘G / Ctrl+G** 编组，**⌘⇧G** 拆组；图层前后顺序在面板里调 |
| 写字 | 双击即改；读本机已装字体（点「读取本机字体」列出），字号 / 字重 / 行距 / 字距 / 下划线 / 删除线 / 阴影 / 对齐 |
| 放形状 | 40 个单色图形（基础 10、箭头 8、装饰 12、标签气泡 10）。换主色 = 重新生成，可以随意拉扁拉伸、旋转，缩放不糊 |
| 用现成素材 | 12 张内置 PNG（元素 7、背景 1、标题 4），点一下按原图尺寸进画布 |
| 存自己的模板 | 排好一版点「保存为整版模板」；选中几件点「保存为组件模板」。内置模板改完点「更新模板」会原地覆盖那一条，增件删件都存得回去 |
| 放自己的图 | 选本地文件、直接把图拖进画布、或者截图后 ⌘V 粘贴 |
| 改一张图 | 裁剪；马赛克、模糊（打码）；复制图章（抹掉一小块）；按容差换色（在图上点着吸色，最多 6 个色点） |
| 定尺寸和底色 | 画布宽高手填 + 两个预设 + 吸管取色；背景色任意 |
| 缩放视图 | ± / 1:1 / 适应窗口，范围 5%–800%，只影响你看的大小，不影响导出尺寸 |
| 交出去 | 导出 PNG（按画布尺寸 1:1）；或「存档（导出 JSON）」把整份工程连同图片打成一个文件 |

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

- **不会上传**：整个工具是浏览器里跑的静态页面，没有任何服务器、没有账号体系，代码里也没有一条外部请求。
- **只存在你这台电脑的这个浏览器里**：自动保存走本机存储。所以**换浏览器、换电脑、清理浏览器数据 = 工程没了**，长期保存或给别人，请用「存档（导出 JSON）」。
- 免费：放在 GitHub Pages 上不产生任何费用，你下载自己用也不需要。

## 已知边界

- **一张画布**，没有多页、没有图层面板（顺序能调，但没有 PS 那种图层树）。
- 导出的是**一张扁平 PNG**，不带透明分层的工程概念；文字是排版结果，不是可编辑的矢量文件。
- 图片元素多、图又大时，导出要等几秒；画布超过像素上限会自动降倍率。
- 「吸管取色」用的是 macOS 系统取色器：某些软件开启屏幕内容保护时（聊天软件的防截图功能），它会吸到不准的颜色，界面里那枚 `(i)` 就是在提示这件事。
- 手机端没有适配；键盘手势按 Mac 布局标注。
- 内置素材是那 12 张 PNG + 40 个图形，不带商用图库；你自己的图、你自己的字体请自行确认授权（字体尤其注意）。

---

## English

- A poster editor that runs entirely in your browser. No install, no account, no upload — drop shapes, type copy, apply a layout template, export a PNG. Nothing leaves your machine.
- Built for the fast-turnaround kind of graphic: phone posters, mini-program push images, announcement covers, social feed cards. Canvas starts at 1000×1500 px; presets and any custom size are one field away.
- Seven built-in templates (one full page, six reusable components), 40 single-color vector shapes that recolor and stretch without getting blurry, 12 bitmap assets. Edit a template, then overwrite it in place.
- Real image retouching too: crop, mosaic, blur, clone stamp, and replace-a-color-by-tolerance picked straight off the picture.
- Auto-saves to local storage. Use File → "存档（导出 JSON）" for a single file that carries the whole project including images — that is also how you hand a half-finished poster to a colleague.
- Works offline; Chrome or Edge recommended (locally installed fonts are listed through a Chromium-only API). Ctrl = ⌘, Alt = ⌥ on Windows.

## 给想看代码的人

- 纯原生 JavaScript，**零 npm 依赖、零构建步骤**：没有打包器、没有框架、没有 lockfile。全局只挂一个 `PS` 命名空间，`index.html` 里 `<script>` 的书写顺序就是依赖顺序，`app.js` 放最后。
- 图片本体存 IndexedDB（按 `srcId` 引用），结构存 localStorage，所以存档文件不会被图片撑爆；导出走 DOM → SVG `foreignObject` → canvas 栅格化。

| 路径 | 是什么 |
| --- | --- |
| `index.html` `css/app.css` | 页面骨架 + 全部样式，各一个文件 |
| `js/interaction.js` | 选中 / 移动 / 缩放 / 旋转 / 吸附 —— 交互主战场 |
| `js/model.js` `view.js` `history.js` | 状态、渲染、撤销栈（50 步） |
| `js/templates.js` + `js/templates-seed.js` | 模板逻辑 + 内置模板种子（图片 base64 内联） |
| `js/materials.js` + `js/materials-data.js` | 素材库 + 内置素材种子（base64 内联） |
| `js/shapes.js` `js/pixel.js` `js/crop.js` `js/local-fonts.js` `js/export.js` | 图形、像素编辑、裁剪、本机字体、PNG 导出 |
| `js/blobs.js` | 图片池读写、7 天孤儿回收 |
| `tools/make-seed.js` | 把「存档 JSON」转成内置模板种子，顺带查重名、查引用式图片 |
| `tests/run-all.js` | 两层验证闸门：72 条纯函数单测 + 真 Chrome 冒烟（34 段 / 270 条断言） |
| `AGENTS.md` | 改代码前该读的约定和坑，也是这个仓库的 contributor guide |

改完跑一条命令验证：

```bash
node tests/run-all.js          # 两层都跑；退出码非 0 就是有东西改坏了
node tests/run-all.js unit     # 只跑纯函数单测，秒级
node tests/run-all.js smoke 20 # 只跑冒烟第 20 段（段号见 tests/smoke.js）
```

冒烟层要真起一个浏览器：按 `/Applications/Google Chrome.app/...` 找 Chrome（可用环境变量 `CHROME_PATH` 覆盖），在 headless 里点界面、读 DOM 断言。它**找控件靠界面上的中文文案**，所以改文案前先去 `tests/smoke.js` 里搜一遍那句话，否则绿的是测试、坏的是产品。
