<!--
UNK-AI-PLUGIN-SDK-GUIDE
docVersion: 1.5.0
sdkApiVersion: 1
minHostVersion: 0.20.15
lastUpdated: 2026-12-18
maintenance:
  1. 每次修改 src/types/plugin-sdk.ts、插件宿主能力配额、CSS 主题令牌或 ZIP 校验规则时，请同步更新本文件正文、头部 docVersion，并在文末 CHANGELOG 注释块及版本表格中追加一条变更记录。
  2. 同时同步更新 src/sidepanel/features/plugins/plugin-vite-sdk-guide.ts 中的 version / sdkApiVersion 元数据。
  3. 保持文档中“最小可运行插件模板”的四个代码块可直接通过 parsePluginZip 静态校验与边界扫描。
-->

# UNK AI 工作台插件开发技术文档

- 文档版本：`v1.5.0`
- 插件 SDK 版本：`apiVersion = 1`
- 适配宿主最低版本：`UNK AI 0.20.15`
- 最后更新：`2026-12-18`

本文档是面向开发者与 AI 编码助手的独立规范。将本文档直接提供给 AI，即可在不读取 UNK AI 完整源码仓库的前提下，按严格契约设计、编写并打包可导入的工作台插件。

---

## 1. 给 AI 编码助手的核心指令（必读红线）

开发 UNK AI 插件时，请严格遵守以下全部约束：

1. **执行环境与隔离模型**：插件运行在 Chrome Manifest V3 扩展侧栏环境（原生 TypeScript + 原生 DOM + 内联 CSS），没有 `iframe` 沙箱，也不是 Node.js 环境；禁止依赖第三方 UI 框架构建运行时，请使用原生 DOM API。
2. **严格 TypeScript 语法要求**：
   - 导入本地源码必须显式写出 `.ts` 后缀（例如 `./board.ts`），纯类型导入必须使用 `import type`。
   - 宿主启用了 `strict`、`noUncheckedIndexedAccess`、`verbatimModuleSyntax` 与 `erasableSyntaxOnly`：禁止 `any`、`@ts-ignore`、`enum`、`namespace` 与构造器参数属性（`constructor(private x: number)`），优先使用字面量、可辨识联合与 `const ... as const`。
3. **导入边界白名单**：
   - 唯一的跨目录允许导入路径为 `../../types/plugin-sdk.ts`（当插件位于 `src/plugins/<id>/` 时）；如果是子目录文件，请按实际相对层数指向 `types/plugin-sdk.ts`。
   - 其他运行时模块只能从当前插件目录内相对导入 `.ts` 文件，禁止静态或动态 `import()` 外部目录或外部包。
   - 样式文件只能通过 `?inline` 作为字符串导入（例如 `import css from './style.css?inline';`），再通过 `ui.mountStyle(css)` 挂载。
4. **静态安全检查禁用标识符**：
   - 静态包扫描会拦截任何位置作为独立标识符出现的受限全局名：`chrome`、`browser`、`fetch`、`XMLHttpRequest`、`WebSocket`、`eval`、`require`、`Function`。不仅不能调用，也请避免在变量名或对象简写属性名中使用这些词。
   - 所有网络请求、模型调用、页面读取、截图、文件下载与存储均必须通过 `onActivate(ctx)` 传入的 `ctx` 能力接口完成。
5. **主题与样式强制规范**：
   - 插件样式禁止写死主题十六进制主色调（如硬编码橙色/蓝色按钮或背景），必须优先使用宿主提供的 `--unk-*` 语义 CSS 变量，从而自动适配 UNK AI 的亮暗模式、六套配色（`forest`、`matcha`、`parchment`、`ocean`、`dusk`、`wine`）、四套字体及界面密度。
   - 内联 CSS 字符串不得超过 `65536` 字符，禁止 `@import`、`@font-face`、`@property`、`@keyframes`、`@namespace`、`@page` 与 `url(...)`。
6. **交互与清理边界**：
   - 将所有事件监听、异步定时器、临时任务全部绑定 `ctx.scope.signal` 或注册到 `ctx.scope.onDispose(...)`。
   - 切换会话或退出工作台时，宿主会中止 `scope.signal`；所有异步回调恢复后若发现信号已中止，不得再写入 DOM 或持久化状态。
7. **独立外置开发与零侵入主仓库约束**：
   - 每个具体插件必须在 UNK AI 主仓库之外的独立插件目录或独立仓库中开发，镜像 `types/plugin-sdk.ts` + `plugins/<plugin-id>/` + `tests/` + `docs/`。
   - 插件专属的单元测试、浏览器验收脚本、需求文档与设计方案一律保留在插件自己的独立目录中，严禁写入 UNK AI 主仓库的 `tests/`、`docs/` 或 `output/`。
   - 主仓库 `src/plugins/<plugin-id>/` 与可分发 `.zip` 包仅保留运行时文件与用户操作手册（`MANUAL.md` 等）；`parsePluginZip` 与宿主边界测试会直接拒绝包含 `tests/`、`__tests__/` 目录或 `*.test.*` / `*.spec.*` 文件的压缩包与源码目录。

---

## 2. 目录结构与 ZIP 导入打包规范

### 2.1 目录结构

每个插件位于扩展源码的独立子目录 `src/plugins/<plugin-id>/` 下：

```text
<plugin-id>/
├── manifest.ts        # 必需：纯静态清单声明
├── plugin.ts          # 必需：export default defineUnkPlugin(...) 入口
├── style.css          # 可选：内联样式，通过 './style.css?inline' 导入
├── MANUAL.md          # 可选：本地操作手册（Markdown，建议提供）
└── *.ts               # 可选：插件内部拆分模块
```

### 2.2 ZIP 压缩包限制、免构建分发与生效流程

用户可在侧栏「＋ → 工作台 → 管理」或设置页「插件中心」通过「发现插件」（官方仓库 `persomLing/unk-ai-plugins`）或「导入插件 ZIP」安装：

- 压缩包格式：`.zip`，大小 `1 B` 至 `8 MiB`（`8 * 1024 * 1024`）。
- 解压总量上限：`<= 16 MiB`，单文件 `<= 2 MiB`，文件数量 `<= 64` 个；自动忽略 `__MACOSX` 与 `.DS_Store`。
- ZIP 目录结构：支持文件直接位于压缩包根目录，也支持仅包含一层顶层目录（导入器会自动剥离唯一顶层目录）。
- 支持两种包格式：
  1. **预编译运行包（`packageFormat: 2`，普通用户免构建）**：包含 `manifest.json`、`plugin.js`（esbuild 打包的自包含浏览器 ESM 产物，内联 CSS，禁止外部导入与受限全局对象）及可选 `MANUAL.md`。安装后写入当前扩展根目录下的 `plugins/<id>/` 与 `plugins/installed.json`，点击「重新加载扩展」即可直接运行，无需 Node.js。
  2. **开发者源码包（`manifest.ts` + `plugin.ts`）**：允许 `.ts`、`.css`、`.md`、`.json`、`.txt`、`.svg`，禁止隐藏点文件、路径穿越（`..`）以及仅大小写不同的重名文件。导入后写入本机 `src/plugins/<id>/`，运行 `npm run build` 或等待 `npm run dev` 监听构建完成后点击「重新加载扩展」。公开打包 `npm run build:public`（`npm run release`）会排除 `src/plugins/` 中的本机开发插件，而保留通用插件中心、官方仓库发现与运行时安装能力。

### 2.3 外置插件仓库结构与三层测试流程

建议在主仓库之外维护每个插件的独立目录或独立 Git 仓库：

```text
my-plugin-repo/
├── tsconfig.json               # 开启 strict / noUncheckedIndexedAccess / verbatimModuleSyntax / erasableSyntaxOnly
├── types/
│   └── plugin-sdk.ts           # 从 UNK AI 仓库 src/types/plugin-sdk.ts 同步
├── plugins/
│   └── <plugin-id>/            # 仅放运行时文件与用户手册（打包 ZIP 时只取此目录）
│       ├── manifest.ts
│       ├── plugin.ts           # 薄入口，只负责传入内联 CSS 字符串与绑定视图/逻辑模块
│       ├── style.css
│       ├── MANUAL.md
│       └── *.ts
├── tests/                      # 独立维护单元测试与交互测试（*.test.js）
├── docs/                       # 独立维护需求文档、设计方案与验收记录
└── scripts/                    # 仅打包 plugins/<plugin-id>/ 为 .zip，自动排除 tests/ 与 docs/
```

三层测试流程：

1. **外置仓快速单测与类型检查**：在插件独立仓库中运行 `tsc --noEmit` 与 `node --test tests/*.test.js`。将界面与业务逻辑拆到可单独导入的 `.ts` 模块（`plugin.ts` 仅作薄入口导入 `?inline` 样式），在测试中传入模拟 DOM 与 `PluginActiveContext` 替身验证交互、权限、取消信号与 `scope.dispose()` 清理。
2. **ZIP 打包静检**：打包脚本仅压缩 `plugins/<plugin-id>/`（不带开发 `tests/` 与开发过程 `docs/`），通过宿主的 `parsePluginZip` 或在插件中心导入，确认清单格式、文件大小、禁止全局对象、CSS 规则和导入边界全部通过。
3. **本机工作台联调**：通过「导入插件 ZIP」安装到 UNK AI 本机 `src/plugins/<id>/` 后，在主仓库运行 `npm run typecheck`、`node --test tests/plugin-boundaries.test.js` 与 `npm run build`，在隔离的 Chrome 配置中加载 `dist/` 实测主题变量、模型调用、页面读取与切换清理。

---

## 3. 清单契约（`manifest.ts`）

### 3.1 静态解析器硬性要求

导入 ZIP 时，宿主使用零求值词法解析器读取 `manifest.ts`（不会执行 JS 逻辑）：

- 文件头部仅允许 `import type ... from '...';`（禁止任何运行时 `import`）。
- 导出形式必须为 `export default { ... };` 或 `export default Object.freeze({ ... });`，末尾允许 `as const` / `as PluginManifest` / `satisfies PluginManifest`。
- 所有字段值必须是静态字面量（字符串、数字、布尔值、数组或普通对象），禁止模板插值（`${...}`）、函数调用、变量引用以及 `__proto__` / `prototype` / `constructor` 键名。

### 3.2 `PluginManifest` 字段说明与校验规则

| 字段 | 类型 / 正则要求 | 必填 | 说明 |
| --- | --- | --- | --- |
| `apiVersion` | 字面量 `1` | 是 | 当前固定为 `1` |
| `id` | `/^[a-z][a-z0-9-]{0,47}$/` | 是 | 全局唯一 ID，必须与目录名完全一致 |
| `version` | `/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/` | 是 | 语义化版本号，如 `1.0.0` |
| `name` | 非空字符串，长度 `<= 24` | 是 | 工作台显示名称 |
| `description` | 字符串，长度 `<= 120` | 是 | 工作台卡片简介（默认收起态显示） |
| `exclusiveMode` | 字面量 `true` | 是 | 当前版本所有插件均以独占模式接入当前会话 |
| `compatibility` | 可选对象，字段均为布尔值 | 否 | 声明可组合的宿主能力。旧清单默认关闭多标签比较，提示词优化保持开启 |
| `compatibility.multiTabCompare` | 布尔值 | 否 | 设为 `true` 后，用户可在工作台中使用 `@` 标签引用与 `/compare`。资料由用户明确选择并仅加入本轮 |
| `compatibility.promptOptimize` | 布尔值 | 否 | 设为 `false` 后，工作台期间禁用提示词优化。默认开启时，最多向辅助模型提供清单中的短简介作为不可信背景 |
| `compatibility.skills` | 布尔值 | 否 | 设为 `true` 后，工作台可与单轮或常驻 Skill 同回合使用。宿主仍会固定 Skill 快照并校验上下文容量，旧清单默认关闭 |
| `icon` | `/^[a-z][a-z0-9-]{0,40}$/` | 是 | 宿主内置图标名 |
| `slashCommand` | `/^\/[a-z][a-z0-9-]{0,30}$/` | 否 | 快捷斜杠命令，不得与宿主保留命令或已装插件冲突 |
| `manual` | 相对 `.md`/`.markdown` 路径，`<= 120` 字符 | 否 | 随包附带的本地操作手册路径（声明时 ZIP 内必须存在）；省略时自动尝试根目录 `MANUAL.md` / `README.md` |
| `permissions` | `PluginPermission[]`（去重校验） | 是 | 运行所需宿主权限清单 |

### 3.3 宿主保留命令与常用内置图标

- **不可占用的保留命令**：`/fund`、`/compare`、`/sum`、`/video`、`/img`、`/new`、`/check`、`/screen`、`/pk`、`/portfolio`、`/strategy`、`/plan`、`/rules`、`/pagefund`、`/temp`。
- **常用内置图标名**：`layers`、`sparkles`、`wand`、`image`、`video`、`file`、`article`、`folder`、`search`、`file-search`、`globe`、`compass`、`scale`、`pie-chart`、`trending-up`、`palette`、`cpu`、`scan`、`crop`、`list-checks`、`message`、`shield-check`、`plug`、`download`。

### 3.4 可申请权限清单（`PLUGIN_PERMISSIONS`）

| 权限键 | 中文含义 | 对应可调用能力 |
| --- | --- | --- |
| `page-read` | 读取当前网页 | `page.readCurrentPage`、`page.listFigures`、`page.captureFigure`、`page.captureViewport` |
| `tab-read` | 读取所选标签页的主体图 | `page.listReadableTabs`、传入 `tabKey` 的跨标签页 `page.listFigures` / `page.captureFigure` |
| `page-control` | 在当前已绑定标签页内观察和执行页面交互 | `tabControl.bindCurrentTab`、`observe`、`click`、`type`、`scroll`、`focusTab` |
| `vision` | 向视觉模型发送选定的图片 | `model.completeText` / `model.streamText` 中传入 `imageAssetIds` |
| `model` | 使用辅助对话模型 | `model.completeText`、`model.streamText` |
| `image-generation` | 调用生图模型 | `image.generate`、`image.edit` |
| `research` | 联网检索公开资料 | `research.search`、`research.fetchSource` |
| `storage` | 保存本机偏好和会话草稿 | `storage` 下全部读写与草稿接口 |
| `records` | 保存较大的本机工作台数据 | `records.load`、`records.save` |
| `document-read` | 解析用户选择的本机文档 | `documents.read` |
| `download` | 下载文件 | `archive.createZip`、`export.downloadFile` |
| `save-image` | 将图片附到本工作台的回答 | `image.attachToReply` |

页面控制依赖当前侧栏连接和标签页许可。关闭侧栏、切换到其他活动标签或刷新文档后，重新核对目标。每次观察后使用新快照中的元素引用。已提交的点击超时后需要用户核实结果。

说明：用户可在「设置 → 插件中心」随时停用插件或关闭其中某几项权限；真实可用权限取「清单声明 ∩ 用户当前授权」，无权限调用会抛出中文错误提示。未声明 `storage` / `download` 等权限时 `capabilities` 对应项为 `false`。

---

## 4. 插件入口与生命周期（`plugin.ts` & `PluginEffectScope`）

### 4.1 `defineUnkPlugin` 导出结构

```ts
import { defineUnkPlugin } from '../../types/plugin-sdk.ts';
import manifest from './manifest.ts';

export default defineUnkPlugin({
  manifest,
  onEnable(ctx) {
    // 可选：扩展首次发现并处于启用状态时执行一次轻量注册，只含 manifest 与 scope
  },
  onActivate(ctx) {
    // 每次进入工作台、恢复带 activePluginId 的历史会话时执行
    // 支持同步或返回 Promise；切出或销毁时宿主会自动中止 ctx.scope.signal 并释放资源
  },
});
```

### 4.2 `PluginEffectScope` 作用域契约

- `scope.signal: AbortSignal`：激活结束或局部 `fork` 被释放时触发中止；可调用 `scope.signal.throwIfAborted()` 快速校验。
- `scope.onDispose(cleanup: () => void | Promise<void>): Dispose`：注册清理回调，支持按返回函数提前注销；作用域释放时按 **LIFO 逆序** 执行，即使某条清理抛错也会继续执行其余清理。
- `scope.fork(label?: string): PluginEffectScope`：派生子作用域，父级释放时连带释放子级（例如 `ui.mountRegion`、`chat.registerMessageBlock` 的每次挂载都会收到独立 `regionScope`）。

---

## 5. `PluginActiveContext` 完整宿主接口与硬性配额

激活后宿主通过 `ctx` 暴露 10 组只读冻结对象，所有数据校验失败或超时都会拒绝执行。

### 5.1 `ctx.ui`（界面、插槽、主题与导航）

| 方法 | 说明与约束 |
| --- | --- |
| `mountStyle(cssText)` | 注入局部 CSS，宿主自动使用 `@scope ([data-active-plugin="<id>"])` 隔离；最多 `65536` 字符，禁止 `@import`/`@font-face`/`@property`/`@keyframes`/`@namespace`/`@page`/`url(...)`。 |
| `mountRegion(region, render)` | 挂载界面到 4 个受控插槽之一：`'mode.header'`（顶部模式条）、`'mode.welcome'`（空会话欢迎卡片区，发消息后宿主自动隐藏）、`'composer.above'`（输入框上方状态/快捷条）、`'workbench.pane'`（主工作区面板）。同一区域单次激活只能挂载 1 次；抛错会自动销毁该区域子作用域。 |
| `setShellLayout(layout)` | 设置布局标记：`'default'` \| `'studio'` \| `'report'` \| `'split'`，返回撤销函数。 |
| `setWorkbenchVisible(visible)` | 打开/关闭 `workbench.pane` 全区或分栏视图；打开前必须先挂载 `'workbench.pane'`。当主对话区容器宽度 `>= 960 px` 时并排分栏展示对话与工作台；窄屏下打开工作台会全屏替代对话视图，请务必在 `mode.header` 提供返回对话按钮。 |
| `isWorkbenchVisible()` | 返回当前工作台面板是否展开。 |
| `toast(message)` | 在侧栏展示非阻塞状态轻提示。 |
| `openLightbox(assetIds, options?)` | 用宿主灯箱预览已注册的 `assets` 图片（1 至 24 张有效 `assetId`）。 |
| `openSettings()` | 打开 UNK AI 设置页。 |
| `getTheme()` | 返回当前快照 `{ mode: 'light' \| 'dark', palette: string, font: string, density: string, texture: string, reducedMotion: boolean }`。 |
| `onThemeChange(listener)` | 监听主题模式、配色、字体、密度、纹理或减弱动画设置变更，按引用去重后回调，返回取消监听函数。 |
| `exit()` | 退出当前工作台并返回普通对话视图。 |

### 5.2 `ctx.chat`（上下文注入、提问提交与自定义消息卡片）

| 方法 | 说明与约束 |
| --- | --- |
| `registerContextProvider(provider)` | 注册文本上下文提供器（返回 `string`）。最多同时注册 `8` 个；合并后的工作台快照上限 `56,000` 字符（超出会在用户发消息时报错拦截），并受 `ChatService` `60,000` 字符总预算限制。 |
| `registerMessageBlock(name, render)` | 注册已完成回复中的自定义交互块。`name` 需匹配 `/^[a-z][a-z0-9-]{0,47}$/`，最多 `8` 个渲染器。当助手回答中包含围栏代码块 ```` ```unk-plugin:<id>:<name> ```` 且仅在该回合归属当前插件并已完成时，宿主会在代码围栏上方渲染交互容器并传入原始 `payload`；单块内容 `<= 16,000` 字符，单次同步最多挂载 `20` 块（原始代码块保留作兜底）。 |
| `setComposerPlaceholder(text)` | 覆盖底部输入框提示语（截断至 `120` 字符），退出自动恢复。 |
| `prefillComposer(text)` | 将文案预填到主对话框输入框，不自动发送。 |
| `submitTurn(text, event)` | 通过插件内用户真实点击按钮发起一轮主对话提问。`event` 必须是 `composedPath()` 包含当前插件已挂载 `.unk-plugin-root` 节点的可信点击事件，每个 `MouseEvent` 仅能提交一次，且遵守主队列忙闲及模式互斥校验。 |
| `getState()` / `onStateChange(fn)` | 查询或订阅 `{ hasConversation, messageCount, canAttachToReply, isBusy }` 只读状态。 |

### 5.3 `ctx.model`（辅助对话与视觉理解模型）

- 共享并发上限：与 `image.generate/edit`、`research` 合计最多同时运行 **2 个** 异步请求，超出请先提示用户等待。
- `getCapabilities()`：返回 `{ chat, vision, image, contextLength }`（受当前配置及插件权限共同约束）。
- `completeText(input)` / `streamText(input, onDelta)`：
  - 需要 `model` 权限；若传入 `imageAssetIds`，同时需要 `vision` 权限及支持视觉的模型。
  - 硬性边界：超时 `30s`；`messages` 1–24 条且 `role` 仅允许 `'user' | 'assistant'`，字符总数 `<= 12,000`；`temperature` 范围 `0..2`；`maxTokens` 实际封顶不超过 `min(1200, profile.maxTokens)`；`imageAssetIds` 1–4 张互异图片且总量 `<= 16 MiB`，最后一条消息必须是 `user`。

### 5.4 `ctx.page`（网页阅读与主体图提取）

所有接口均强制校验：**宿主「基于当前页」开关必须开启**，且绑定捕获时的 `tabId + URL + documentId`，切标签或页内导航会直接拒绝。

- `readCurrentPage({ deep?, signal? })`（需 `page-read`）：读取当前 `http(s)` 页面正文，返回 `{ title, url, text, truncated }`，最长 `12,000` 字符，超时 `20s`。
- `listReadableTabs(signal?)`（需 `page-read` + `tab-read`）：列出最多 `50` 个可访问 `http(s)` 标签页 `{ key, title, origin }`（5s 超时）；`key` 仅供本次激活传入 `listFigures`。
- `listFigures({ tabKey?, signal? })`（需 `page-read`；有 `tabKey` 时还需 `tab-read`）：提取页面候选主体图列表 `{ key, label }[]`，最多 `32` 个（20s 超时）。
- `captureFigure(key, signal?)` / `captureViewport(signal?)`（需 `page-read`）：截取指定图元或当前可视视口并写入 `ctx.assets`（20s 超时）。

### 5.5 `ctx.image` 与 `ctx.assets`（图片资产、生图与回传）

- **`ctx.assets`**：管理当前激活周期内的内存图片（退出工作台自动释放并 `revokeObjectURL`）：
  - `put(blob)`：仅接收 PNG/JPEG/WebP，单张 `<= 8 MiB`、分辨率 `<= 24,000,000` 像素；同时最多保留 **24 张**（替换旧图请调用 `release(assetId)` 避免超限）。
  - `getBlob(assetId)` / `release(assetId)`。
- **`ctx.image`**：
  - `generate({ prompt, size?, signal? })`（需 `image-generation`）：`size` 仅接受 `'auto' | '1024x1024' | '1536x1024' | '1024x1536'`，返回注册后的 `PluginImage`。
  - `edit({ prompt, referenceAssetId, size?, signal? })`（需 `image-generation`）：以 `assets` 中已有图片作参考生图。
  - `saveCanvas(canvas, { mime?, quality? })`：将 Canvas 导出为 `'image/png' | 'image/jpeg' | 'image/webp'` 资产（像素上限 `16,777,216`、大小 `<= 8 MiB`，10s 超时）。
  - `attachToReply(source, filename)`（需 `save-image`）：将 `assetId` 或 `HTMLCanvasElement` 附到当前工作台归属的助手回复中，返回 `'saved' | 'pending'`（30s 超时）。

### 5.6 `ctx.research`（公开资料联网检索，需 `research`）

- `search(query, signal?)`：搜索公开资料，返回 `{ sourceId, title, url, text, readStatus, truncated, capturedAt }[]`；此时 `readStatus` 为搜索摘要状态（`'search-summary'`）。
- `fetchSource(sourceId, signal?)`：抓取指定来源正文，返回 `readStatus === 'body'`。向用户呈现规则或事实依据时，应诚实区分“仅搜索摘要”与“已读取正文”。

### 5.7 `ctx.storage`（隔离偏好与会话草稿，需 `storage`）

- 底层通过插件专属键 `unkPluginData:<id>` 按键串行与 Web Lock 写入，`5s` 超时，**偏好与所有会话草稿合计上限 `64 KiB`（`65,536` 字节）**。
- 较大的 Workbench 记录可声明 `records` 权限，调用 `ctx.records.load(signal?)` 取得当前记录和版本标识。用 `ctx.records.save(revision, value, signal?)` 更新，首次写入使用 `null`。宿主在 IndexedDB 事务内核对版本并限制单插件 JSON 记录为 4 MiB。插件中心的清空与卸载会清理该记录。
- 声明 `document-read` 后可使用 `ctx.documents.read(file, signal?)` 本机解析用户选中的 TXT、PDF 或 DOCX。结果包含正文、截断标记及可见的 PDF 页数。无法提取正文的扫描 PDF 会报错。
- `ctx.model.describe()` 返回当前模型及服务来源，省略认证和端点路径。获得用户对目的地的授权后可将这两个字段作为 `expectedDestination` 传入模型请求。宿主在发起请求前重新核验。
- 偏好接口：`get(key)`、`set(key, value)`、`remove(key)`、`clear()`、`usage()`、`listKeys()`；合法键名匹配 `/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/`。
- 草稿使用 `getDraft()`、`saveDraft(value, { expected }?)` 和 `removeDraft({ expected }?)`，支持用 `{ expected }` 避免覆盖预览后已变化的草稿。新对话建会话前在当前工作台内存中暂存，单份上限为 64 KiB。首轮建会话时，宿主在原有插件存储配额内将草稿转存到对应会话。已有目标草稿或超出配额时，暂存草稿留在当前工作台。退出工作台、切换会话或关闭侧栏会清除未转存的草稿。

### 5.8 `ctx.archive` 与 `ctx.export`（打包与下载，需 `download`）

- `archive.createZip(entries, signal?)`：1–32 个文件，路径仅允许至多一级目录如 `images/01.png` 或平面文件，扩展名限 `png|jpe?g|webp|txt|md|json|csv`，ZIP 总大小 `< 20 MiB`，不重复压缩图片（`level: 0`），超时 `15s`。
- `export.downloadFile({ blob, filename, signal? })`：大小 `<= 20 MiB`，安全文件名（允许 `.png/.jpg/.jpeg/.webp/.txt/.md/.json/.csv/.zip/.unkproject`），超时 `61s`。

---

## 6. 主题适配与样式规范（Paper & Ink 令牌契约）

### 6.1 宿主内置基座样式与 `--unk-*` 变量

插件挂载时，宿主 `.unk-plugin-root` 已具备零优先级 `:where(...)` 基础样式（自动继承字体、字号、墨水前景色、次按钮/主按钮（`.button-primary` 或 `[data-variant="primary"]`）、输入框、禁用态与焦点环），并注入完整语义变量：

| 类别 | 可用 CSS 变量 |
| --- | --- |
| 表面与纸张 | `--unk-bg`、`--unk-surface`、`--unk-surface-alt`、`--unk-surface-card`、`--unk-surface-glass` |
| 文字与墨色 | `--unk-ink`、`--unk-ink-secondary`、`--unk-muted`、`--unk-subtle` |
| 边框线条 | `--unk-line`、`--unk-line-strong` |
| 主题强调色 | `--unk-accent`、`--unk-accent-hover`、`--unk-accent-light`、`--unk-accent-soft`、`--unk-accent-glow`、`--unk-accent-fill`、`--unk-accent-fill-hover`、`--unk-accent-line`、`--unk-on-accent` |
| 功能状态色 | `--unk-warm`、`--unk-warm-soft`、`--unk-warm-line`、`--unk-danger`、`--unk-danger-hover`、`--unk-danger-soft`、`--unk-danger-line`、`--unk-info` |
| 字体与比例 | `--unk-font`、`--unk-display-font`、`--unk-mono-font`、`--unk-font-size`、`--unk-density` |
| 圆角、阴影与动效 | `--unk-radius-xs`、`--unk-radius-sm`、`--unk-radius-md`、`--unk-radius-lg`、`--unk-radius-pill`、`--unk-shadow-xs`、`--unk-shadow-sm`、`--unk-shadow-md`、`--unk-motion-press`、`--unk-motion-tap`、`--unk-motion-panel`、`--unk-ease-out`、`--unk-transition` |

### 6.2 编写建议

- 在插件 `style.css` 中使用 `:scope` 与 `--unk-*` 声明组件样式，例如：
  - 主操作按钮：背景 `--unk-accent`、文字 `--unk-on-accent`、悬停 `--unk-accent-hover`。
  - 高亮浅底框：背景 `--unk-accent-soft`、边框 `1px solid var(--unk-accent-line)`。
  - 输入与文本域：字体使用 `var(--unk-font)`，聚焦态使用 `box-shadow: 0 0 0 3px var(--unk-accent-glow)`。
  - 等宽信息/版本号：字体使用 `var(--unk-mono-font)`。
- 窄侧栏（常见 `320px`）优先使用单列网格与 `@container (min-width: ...)`，避免横向滚动溢出。
- 仅在需要重绘 `<canvas>` 等非 CSS 图形时使用 `ctx.ui.getTheme()` / `ctx.ui.onThemeChange(...)`。

### 6.3 按钮与交互动效强制规范

- **统一动效令牌与曲线**：插件交互过渡统一使用 `var(--unk-transition)`、`var(--unk-motion-press)`（`50ms`）、`var(--unk-motion-tap)`（`85ms`）、`var(--unk-motion-panel)`（`140ms`）与单调减速曲线 `var(--unk-ease-out)`，禁止使用 `transition: all`、布局属性过渡（`width`/`height`/`padding`/`margin`）和慢起步或末尾过冲回弹曲线。
- **热路径零同步重排与零重渲染**：禁止在悬停/点击热路径读取 `offsetWidth`、`getBoundingClientRect` 后立刻触发同步重排，禁止为常规控件引入 WebGL2、整树 DOM 截图或无休止的 `requestAnimationFrame` 循环。
- **复用宿主触感与分段/菜单控件**：
  - `.unk-plugin-root` 下的普通按钮及主按钮（`.button-primary` 或 `[data-variant="primary"]`）自动继承宿主按压缩放与落点内发光；其他自定义强调按钮可加 `data-press-glow` 复用落点内发光。
  - 分段切换条统一使用容器类 `.unk-segmented`（或 `[data-segmented]`），子 `<button>` 通过 `aria-pressed="true"`、`aria-selected="true"` 或 `.is-active` 标记选中态，宿主会自动附着滑动底块指示器。
  - 浮动选项菜单容器可加 `data-menu-glider` 复用宿主选项滑行高亮块。
- **减弱动态兼容**：所有自定义脚本动效（WAAPI / 定时器动画）必须尊重 `ctx.ui.getTheme().reducedMotion` 或 `prefers-reduced-motion: reduce`。

---

## 7. 最小可运行插件模板（4 文件合规样板 `hello-workbench`）

以下 4 个文件可直接按原路径组织（或直接打包为 `.zip` 导入侧栏），已通过静态清单、边界及 CSS 规范校验：

#### 1) `manifest.ts`

```ts
import type { PluginManifest } from '../../types/plugin-sdk.ts';

export default {
  apiVersion: 1,
  id: 'hello-workbench',
  version: '1.0.0',
  name: '示例工作台',
  description: '最小合规工作台模板：包含模式条、工作区面板、主题变量与本地草稿示例。',
  exclusiveMode: true,
  compatibility: { multiTabCompare: true, promptOptimize: true, skills: false },
  icon: 'sparkles',
  slashCommand: '/hello',
  manual: 'MANUAL.md',
  permissions: ['storage'],
} satisfies PluginManifest;
```

#### 2) `style.css`

```css
.hello-bar,
.hello-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.hello-bar strong {
  margin-right: auto;
  color: var(--unk-accent);
}

.hello-card {
  display: grid;
  gap: 10px;
  margin-top: 12px;
  padding: 16px;
  border: 1px solid var(--unk-accent-line);
  border-radius: var(--unk-radius-md);
  background: var(--unk-surface);
  box-shadow: var(--unk-shadow-xs);
}

.hello-card h3,
.hello-card p {
  margin: 0;
}

.hello-card p {
  color: var(--unk-ink-secondary);
  font-size: 12px;
}

.hello-input {
  width: 100%;
  min-height: 72px;
  padding: 8px 10px;
  box-sizing: border-box;
  resize: vertical;
}

.hello-primary {
  border-color: transparent;
  background: var(--unk-accent);
  color: var(--unk-on-accent);
}

.hello-primary:enabled:hover {
  border-color: transparent;
  background: var(--unk-accent-hover);
  color: var(--unk-on-accent);
}
```

#### 3) `plugin.ts`

```ts
import { defineUnkPlugin } from '../../types/plugin-sdk.ts';
import manifest from './manifest.ts';
import css from './style.css?inline';

export default defineUnkPlugin({
  manifest,
  onActivate(ctx) {
    const { ui, chat, storage, scope } = ctx;
    const { signal } = scope;
    let noteText = '';

    ui.mountStyle(css);
    ui.setShellLayout('studio');
    chat.setComposerPlaceholder('输入需要结合当前工作台摘要提问的内容…');
    chat.registerContextProvider(() => (noteText.trim() ? `【工作台笔记】\n${noteText.trim()}` : ''));

    ui.mountRegion('mode.header', (root, regionScope) => {
      const doc = root.ownerDocument;
      root.classList.add('hello-bar');
      const title = doc.createElement('strong');
      title.textContent = manifest.name;

      const toggleBtn = doc.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.textContent = '打开面板';
      toggleBtn.addEventListener('click', () => {
        ui.setWorkbenchVisible(!ui.isWorkbenchVisible());
        toggleBtn.textContent = ui.isWorkbenchVisible() ? '返回对话' : '打开面板';
      }, { signal: regionScope.signal });

      const exitBtn = doc.createElement('button');
      exitBtn.type = 'button';
      exitBtn.textContent = '退出';
      exitBtn.addEventListener('click', () => ui.exit(), { signal: regionScope.signal });

      root.append(title, toggleBtn, exitBtn);
    });

    ui.mountRegion('workbench.pane', (root, regionScope) => {
      const doc = root.ownerDocument;
      const card = doc.createElement('section');
      card.className = 'hello-card';

      const heading = doc.createElement('h3');
      heading.textContent = '工作台笔记草稿';
      const hint = doc.createElement('p');
      hint.textContent = '此处填写的内容会在下次提问时作为本轮工作台资料自动随问题发出。';

      const input = doc.createElement('textarea');
      input.className = 'hello-input';
      input.placeholder = '填写要注入对话上下文的要点…';
      input.addEventListener('input', () => { noteText = input.value; }, { signal: regionScope.signal });

      const row = doc.createElement('div');
      row.className = 'hello-row';

      const askBtn = doc.createElement('button');
      askBtn.type = 'button';
      askBtn.className = 'hello-primary';
      askBtn.textContent = '结合笔记提问';
      askBtn.addEventListener('click', event => {
        void chat.submitTurn('请结合工作台笔记给出整理建议。', event).catch(error => {
          if (!signal.aborted) ui.toast((error as Error).message);
        });
      }, { signal: regionScope.signal });

      const saveBtn = doc.createElement('button');
      saveBtn.type = 'button';
      saveBtn.textContent = '保存偏好';
      saveBtn.addEventListener('click', () => {
        void storage.set('lastNote', noteText)
          .then(() => { if (!signal.aborted) ui.toast('已保存到本地偏好。'); })
          .catch(error => { if (!signal.aborted) ui.toast((error as Error).message); });
      }, { signal: regionScope.signal });

      row.append(askBtn, saveBtn);
      card.append(heading, hint, input, row);
      root.append(card);
    });
  },
});
```

#### 4) `MANUAL.md`

```markdown
# 示例工作台使用说明

## 适用场景

用于在侧栏中记录结构化工作台要点，并在发起提问时自动携带该要点进入对话上下文。

## 基本操作

1. 通过输入栏「＋ → 工作台」或输入 `/hello` 进入工作台。
2. 点击顶部「打开面板」填写工作台要点。
3. 点击「结合笔记提问」直接发起一轮提问，或返回对话继续追问。
```

---

## 8. 交付前自检清单

- [ ] `manifest.ts` 仅含静态字面量与可选 `import type`，`id`、版本号、图标与斜杠命令通过校验且未冲突。
- [ ] `.ts` 文件相对导入均显式带 `.ts` 后缀，类型使用 `import type`，无受限全局标识符（`chrome`、`browser`、`fetch`、`XMLHttpRequest`、`WebSocket`、`eval`、`require`、`Function`）。
- [ ] `style.css` 全面使用 `--unk-*` 语义令牌，字符数 `<= 65536`，不含 `@import`、`@font-face`、`@property`、`@keyframes`、`@namespace`、`@page` 或 `url(...)`。
- [ ] 已声明 `MANUAL.md`（或自定 `manual` 路径）说明功能范围、核心操作及权限需求。
- [ ] 所有异步操作在 `await` 返回前后检验 `ctx.scope.signal.aborted`（或任务取消信号），清理逻辑均注册于 `ctx.scope.onDispose(...)`。
- [ ] 插件专属测试与需求/设计文档均保留在插件自己的外部仓库中；导出的 `.zip` 仅包含运行时文件与用户操作手册，不含 `tests/`、`__tests__/` 或 `*.test.*` / `*.spec.*`。
- [ ] 在外部仓库通过 `tsc --noEmit` 与 `node --test` 后，将其导入 UNK AI 本机 `src/plugins/<id>/`；在主仓库运行 `npm run typecheck`、`node --test tests/plugin-boundaries.test.js` 与 `npm run build`，在隔离的浏览器配置中加载 `dist/` 验证插件。

---

## 9. 文档版本更新与迁移说明

| 文档版本 | 更新日期 | 适用 SDK | 主要变更 | 开发者与 AI 迁移建议 |
| --- | --- | --- | --- | --- |
| `v1.5.0` | `2026-12-18` | `apiVersion: 1` | 新增插件动效令牌（`--unk-motion-press/tap/panel`、`--unk-ease-out`）、主按钮按压缩放/落点内发光继承，以及宿主 `.unk-segmented` / `[data-segmented]` 分段滑块、`data-press-glow`、`data-menu-glider` 复用规范（第 6.3 节）。 | 开发插件时优先复用 `--unk-transition`、`.unk-segmented` 与 `data-menu-glider` / `data-press-glow`，禁止 `transition: all`、布局过渡与热路径同步重排。 |
| `v1.4.0` | `2026-12-16` | `apiVersion: 1` | 新增兼容声明，按清单控制 `@`/`/compare` 多标签引用、提示词优化及 Skill 组合。旧清单缺省关闭多标签比较和 Skill 组合、开启提示词优化。 | 新插件模板显式设置 `multiTabCompare`、`promptOptimize` 与 `skills`。简介会作为最多 120 字的不可信背景提供给提示词优化模型。 |
| `v1.3.0` | `2026-12-15` | `apiVersion: 1` | 新增 `packageFormat: 2` 预编译插件包（`manifest.json` + 自包含 `plugin.js` + 可选 `MANUAL.md`）、`plugins/installed.json` 免构建运行时加载器与官方插件市场（`persomLing/unk-ai-plugins`）检索/校验安装协议。 | 面向终端用户发布插件时使用 `unk-ai-plugins` 仓库的 esbuild 脚本打包为 `packageFormat: 2` ZIP 并同步 `registry.json`；本机联调可继续直接导入源码 ZIP。 |
| `v1.2.0` | `2026-12-15` | `apiVersion: 1` | 新增独立外置插件开发与零侵入主仓库约束、三层测试流程，并在 `parsePluginZip` 与宿主边界测试中禁止插件包或 `src/plugins/<id>/` 包含 `tests/`、`__tests__/` 及 `*.test.*`/`*.spec.*`。 | 在外部独立仓库维护插件源码、测试与需求设计文档，打包 ZIP 时仅输出运行时文件与 `MANUAL.md`。 |
| `v1.1.0` | `2026-12-15` | `apiVersion: 1` | 新增宿主 `--unk-*` 语义主题令牌与零优先级 Paper & Ink 基础样式；`PluginThemeSnapshot` 扩展 `font`、`density`、`texture`；新增清单 `manual` 相对路径与 ZIP/设置页/侧栏手动操作手册规范，补充本机版构建步骤。 | 迁移现有插件或生成新插件时，移除硬编码色值，按钮/输入框与主题高亮统一接入 `--unk-*` 变量，并为工作台随包补充 `MANUAL.md`。 |
| `v1.0.0` | `2026-12-14` | `apiVersion: 1` | 确立 V1 插件 SDK：`defineUnkPlugin`、4 个插槽区域、10 组宿主能力、静态边界校验与 ZIP 导入安装规范。 | 基线版本，全部插件需符合 `manifest.ts` + `plugin.ts` + `PluginEffectScope` 清理规范。 |

<!--
==============================================================================
[CHANGELOG & AI DIFF NOTES - 供后续版本迭代时给开发者或 AI 快速核对]

[v1.5.0] - 2026-12-18 (Min Host: UNK AI 0.20.17, SDK apiVersion: 1)
- 新增 --unk-motion-press / --unk-motion-tap / --unk-motion-panel / --unk-ease-out 动效令牌，为 .unk-plugin-root 按钮补充按压缩放，为 .button-primary / [data-variant="primary"] 自动接通宿主按压内发光。
- 新增宿主公共分段滑块控制（.unk-segmented / [data-segmented]）以及 [data-menu-glider] / [data-press-glow] 复用属性，并在第 6.3 节明确禁止 transition: all、布局过渡、同步重排与 WebGL2 控件渲染。

[v1.3.0] - 2026-12-15 (Min Host: UNK AI 0.20.15, SDK apiVersion: 1)
- 新增 packageFormat: 2 预编译运行包格式（manifest.json + 单文件 plugin.js + 可选 MANUAL.md），支持扩展目录内免编译加载与官方 GitHub 仓库（persomLing/unk-ai-plugins）在线搜索、SHA-256 校验安装与一键更新。
- parsePluginZip 同时兼容 precompiled 与 source 两种格式，并对预编译 plugin.js 执行自包含 ESM 与受限全局对象扫描。

[v1.2.0] - 2026-12-15 (Min Host: UNK AI 0.20.15, SDK apiVersion: 1)
- 确立外置独立开发规范：插件专属测试、需求文档与设计方案留在外部插件仓库，禁止写入主仓库 tests/、docs/ 或 output/。
- ZIP 打包与宿主边界校验新增测试文件拦截：禁止包含 tests/、__tests__/、*.test.* 与 *.spec.*，仅允许运行时文件与用户操作手册。
- 新增外置插件三层测试流程说明（外部 Node 单测 + parsePluginZip 静检 + 本机 dist/ 浏览器联调）。

[v1.1.0] - 2026-12-15 (Min Host: UNK AI 0.20.15, SDK apiVersion: 1)
- 扩展统一从 dist/ 加载，使用 npm run build 或 npm run dev 构建（npm run build:public 仅用于公开打包，剔除 src/plugins/*）。
- 新增主题桥接层：宿主在 [data-active-plugin] 与 .unk-plugin-root 注入完整 --unk-* 变量及 :where(...) Paper & Ink 默认控件样式。
  AI 生成样式时可直接复用 --unk-accent / --unk-on-accent / --unk-surface / --unk-ink / --unk-font / --unk-radius-* 等变量，切勿再写死十六进制色值。
- 扩展主题快照：ctx.ui.getTheme() 与 onThemeChange() 返回对象除 mode / palette / reducedMotion 外，新增 font / density / texture 三个只读字段。
- 新增插件操作手册规范：manifest.manual（可选相对路径）支持在 ZIP 校验期检查文件存在性，并在侧栏与设置页安全渲染（<= 256 KiB，禁止远程资源与脚本）。

[v1.0.0] - 2026-12-14 (SDK apiVersion: 1)
- 建立首个稳定插件基座：defineUnkPlugin、PluginEffectScope、4 个挂载区域、10 组受控能力、Web Lock 存储（64 KiB）与静态包导入校验。

[下次更新维护模板 - 复制以下结构到上方最新条目前]
[vX.Y.Z] - YYYY-MM-DD (Min Host: UNK AI X.Y.Z, SDK apiVersion: N)
- Breaking Changes: ...
- Added / Changed Capabilities: ...
- Migration Guide for AI Agents: ...
==============================================================================
-->
