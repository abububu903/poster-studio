# 海报工坊 · 本地海报编辑器

原生 JS 写的海报编辑器：拖拽排版、套模板、改字体、导 PNG，全流程跑在你自己的浏览器里，**图片不上传任何服务器**。零 npm 依赖、零构建步骤。

[打开工具 →](https://abububu903.github.io/poster-studio/) · [English](#english)

作者：abububu903 · 许可见 [LICENSE](LICENSE)（© abububu903，保留所有权利）

## 打开就用

- **点上面「打开工具」直接进编辑器**，不用注册、不用装东西；画的东西和你导入的图全在你自己浏览器的本地存储里，服务器上没有副本。
- **下载仓库，双击 `index.html`** 同样能用。实测（Chrome headless，`file://` 直接打开）：应用正常启动、无未捕获异常，localStorage 和 IndexedDB 都可用，素材/模板种子按需注入成功。
- 想边改边看：`node tests/serve.js` → http://127.0.0.1:8801/index.html （这台内置静态服务带 `no-store`，改完代码刷新一定是新包）
- 页面本身不联网：代码里没有任何外部 `http(s)://` 引用。上面三种打开方式（Pages、离线双击、本地静态服务）跑的是同一份代码。
- **建议用 Chrome / Edge**：「读取本机字体」（`queryLocalFonts`）是 Chromium 独有能力，Safari / Firefox 下这一项会缺。

## 一个例子

1. 打开就是 1000×1500 白底画布（手机海报常用比例），尺寸和背景色在右侧「画布」分区随时改。
2. 左侧「模板」→ 整版那档，点内置的「整版」：画布落下 **20 个元素**（5 组 + 2 件散件），自动进入编辑态。
3. 双击标题直接改字，右侧挑本机字体、调字号字重；点「图形」插一枚「爆炸贴」（固有尺寸 200×200），拖到角上换主色。
4. 按住 **⌥ 拖动** = 原地复制一份；多选后 **⌘G** 编组，**⌘⇧G** 拆组。
5. 右上「导出」→ 按画布尺寸 1:1 出一张 1000×1500 的 PNG。中间任何一步做坏了，**⌘Z** 一路退回去。

## 有什么

| 分区 | 内容 |
| --- | --- |
| 插入 | 矩形 / 文字 / 图片 / 图形 / 素材 / 模板（侧栏六项） |
| 图形 | 40 个单色 SVG：基础 10、箭头 8、装饰 12、标签气泡 10。换主色 = 重新生成，可自由拉扁拉伸、可旋转 |
| 素材 | 内置 12 张 PNG（元素 7 / 背景 1 / 标题 4），点一下**按原图尺寸**插进画布，画布尺寸不动 |
| 模板 | 两档：**整版**（1 条内置）和**组件**（6 条内置）。套用即进入编辑态，改完点右面板「更新模板」原地覆盖那一条；增件删件都存得回去 |
| 文字 | 读本机已装字体、字号/字重/行距/字距、下划线删除线、阴影 |
| 图片 | 本地文件、直接拖入画布、或粘贴；裁剪；像素级编辑：马赛克 / 模糊 / 复制图章 / 按容差换色（在图上点选吸色，最多 6 个色点） |
| 画布 | 尺寸、背景色、缩放（± / 1:1 / 适应）、智能吸附对齐 |
| 存档 | 「文件 → 存档（导出 JSON）」把整份工程（含图）打成一个文件，「打开存档…」原样读回；平时改动自动存在本机 |
| 导出 | PNG，按画布尺寸 1:1 栅格化 |

## 快捷键

| 键 | 作用 | 键 | 作用 |
| --- | --- | --- | --- |
| ⌘Z / ⇧⌘Z | 撤销 / 重做 | ⌘C / ⌘X / ⌘V | 复制 / 剪切 / 粘贴 |
| ⌘A | 全选 | ⌘D | 原地复制选中 |
| ⌘G / ⇧⌘G | 编组 / 拆组 | ⌘⇧R / ⌘⇧T | 插矩形 / 插文字 |
| Delete | 删除选中 | 方向键 | 1px 微调 |
| ⌘+ / ⌘− / ⌘0 | 放大 / 缩小 / 1:1 | ⌥ + 拖动 | 拖动的同时复制 |

Windows 下 `Ctrl` 等价于 `⌘`。Esc：先收面板，再取消选中。

## 文件说明

| 路径 | 是什么 |
| --- | --- |
| `index.html` | 页面骨架；`<script>` 的书写顺序就是依赖顺序，`app.js` 最后 |
| `css/app.css` | 全部样式，单文件 |
| `js/interaction.js` | 选中 / 移动 / 缩放 / 旋转 / 吸附，交互主战场 |
| `js/model.js` `view.js` `history.js` | 状态、渲染、撤销栈 |
| `js/templates.js` + `js/templates-seed.js` | 模板逻辑 + 内置模板种子（图片 base64 内联） |
| `js/materials.js` + `js/materials-data.js` | 素材库 + 内置素材种子（base64 内联） |
| `js/shapes.js` | 40 个图形的 SVG 定义与主色重生成 |
| `js/pixel.js` `crop.js` `local-fonts.js` `export.js` | 像素编辑、裁剪、本机字体、PNG 导出 |
| `js/blobs.js` | 图片本体进 IndexedDB，结构进 localStorage |
| `tools/make-seed.js` | 把「存档（导出 JSON）」转成内置模板种子，顺带查重名、查引用式图片（种子必须全内联，换台机器才打得开） |
| `tests/run-all.js` | 两层验证闸门：72 条纯函数单测 + 真 Chrome 冒烟（34 段 / 270 条断言） |
| `AGENTS.md` | 改代码前该读的约定和坑，**也是这个仓库的 contributor guide** |

## 改完之后怎么验证

```bash
node tests/run-all.js          # 两层都跑；退出码非 0 就是有东西改坏了
node tests/run-all.js unit     # 只跑纯函数单测，秒级
node tests/run-all.js smoke 20 # 只跑冒烟的第 20 段（段号见 tests/smoke.js）
```

单测层是纯 Node，冒烟层要真起一个浏览器：它按 `/Applications/Google Chrome.app/...` 找 Chrome（可用环境变量 `CHROME_PATH` 指到别处），在 headless 里点界面、读 DOM 断言。冒烟**找控件靠界面上的中文文案**，所以改文案前先去 `tests/smoke.js` 里搜一遍那句话，否则绿的是测试、坏的是产品。每一段在验什么、以及坐标系那几个坑，都写在 `AGENTS.md` 里。

## 已知边界

- **单画布**，没有多页、没有图层面板；元素是平铺数组 + 可选分组。
- 图片本体是 base64 内联在两个种子文件里（`materials-data.js` 676 KB、`templates-seed.js` 312 KB）。首屏不解析，打开对应面板才注入 `<script>`——所以「素材面板第一次点开会有一点延迟」是设计，不是卡住。
- 导出走 DOM → SVG `foreignObject` → canvas 栅格化，元素越多加上图片越大时耗时按秒计；画布超像素上限会自动降倍率。
- 背景色那行的「吸管取色」用的是 macOS 系统取色器：某些软件开启屏幕内容保护时（聊天软件的防截图功能），它会吸到不准的颜色，界面里那枚 `(i)` 就是在提示这件事。
- 移动端没有适配；键盘手势按 macOS 布局标注。
- 数据在本机浏览器里：清站点数据 = 工程和图一起没了，长期保存请走「存档（导出 JSON）」。换浏览器 / 换机器时，那份 JSON 就是唯一的搬运方式。
- 演示站挂在 `github.io` 上，中国大陆访问时好时坏。打不开就按上面第 2 条下载仓库双击 `index.html`，功能是同一份，不需要服务器。

## English

- [Open the tool →](https://abububu903.github.io/poster-studio/) — a local poster editor written in plain JavaScript: no dependencies, no build step. Download the repo and open `index.html` and it runs too; nothing you draw or upload leaves your machine.
- Insert rectangles, text, your own images, 40 one-color vector shapes, 12 built-in bitmap assets; apply templates in two tiers (full page / component) and overwrite them in place after editing.
- Canvas defaults to 1000×1500 px. Undo/redo, grouping, smart alignment guides, ⌥-drag to duplicate, per-pixel editing (mosaic, blur, clone stamp, color replace), cropping.
- Export a PNG at 1:1 canvas size, or a JSON archive that carries the whole project including images.
- Best in Chrome or Edge — reading locally installed fonts relies on a Chromium-only API.
- Change it safely: `node tests/run-all.js` is the two-layer gate (unit tests plus a real-Chrome smoke suite). `AGENTS.md` is the contributor guide — what each smoke segment proves, the coordinate-model pitfalls, and the do-not-touch list.
