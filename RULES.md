# JallFinder — Agent 开发手册

> 本文件是 JallFinder 项目的 Agent 事实库与设计契约。**改任何代码前先读本文档 + [DESIGN_RULES.md](./DESIGN_RULES.md)**。
> 本文档中的「设计原则」为硬性约束；「路线图」为已知待办，非原则。

---

## 1. 项目一句话

JallFinder 是一个 **Electron + React 19 + TypeScript + HeroUI 3 + Tailwind CSS v4** 的本地素材浏览器 / 文件工作台。
无后端、无数据库，纯本机文件系统读取；渲染层只通过受限 preload IPC 访问磁盘。

## 2. 技术栈

| 层 | 选型 |
|---|---|
| 桌面壳 | Electron 45（frameless + transparent + Windows 11 Acrylic） |
| 渲染 | React 19 + Vite 8 + TypeScript 5.9（strict） |
| UI 组件 | HeroUI 3（`@heroui/react` + `@heroui/styles`） |
| 样式 | Tailwind CSS v4；`src/styles.css` 只存全局基线 + 动画 + 拖动区域 |
| 布局 | react-resizable-panels v4（`Group` / `Panel` / `Separator` / `usePanelRef`） |
| 预览 | Monaco 0.58（只读）、pdfjs-dist 6、mammoth（DOCX）、marked + DOMPurify（HTML/SVG/MD） |
| 主进程 | CommonJS 编译到 `dist-electron/`（`tsconfig.electron.json` 独立） |

## 3. 进程架构与数据流

```
┌─ Renderer (src/) ─────────────────────────────────────────┐
│  App.tsx 组合 → features/* 功能模块                        │
│  window.workspaceApi.*（preload 白名单）                    │
└────────────┬───────────────────────────────────────────────┘
             │ contextIsolation + sandbox + nodeIntegration:false
┌─ preload.ts ──────────────────────────────────────────────┐
│  contextBridge 暴露窄接口，仅转发 ipcRenderer.invoke       │
└────────────┬───────────────────────────────────────────────┘
┌─ Main (electron/) ────────────────────────────────────────┐
│  main.ts 注册各领域 IPC                                    │
│  workspace/ipc.ts（fs 操作）· ai/ipc.ts（AI 代理 + 工具）   │
│  tags/ipc.ts（工作区标签）· config/store.ts（YAML 配置）    │
│  protocol.handle("jallfinder-media") → Range 流式媒体           │
└───────────────────────────────────────────────────────────┘
```

**规则**：Renderer 永远不直接访问 Node/fs。所有文件系统与配置操作都必须走 `ipcMain.handle` 窄接口。

### 关键实现索引

| 能力 | 位置 |
|---|---|
| 应用外壳 / 布局 / 状态组合 | `src/app/App.tsx`、`src/app/ui.ts`（样式 token） |
| 左面板（视图切换 + 工作区树） | `src/features/workspaces/WorkspaceSidebar.tsx`、`WorkspaceTreeItem.tsx` |
| 文件卡片 | `src/features/file-browser/AssetCard.tsx`、`EntryDetailsPanel.tsx` |
| 右键菜单 | `src/features/file-browser/ContextMenus.tsx`（三种上下文）+ `src/shared/components/ContextMenu.tsx`（HeroUI Menu 外壳） |
| 文本/代码预览 | `src/features/preview/PreviewPanel.tsx`、`CodeEditor.tsx`、`monacoSetup.ts` |
| 媒体预览 | `src/features/preview/MediaPreviewPanel.tsx`、`mediaTypes.ts`、`renderedDocument.ts` |
| 设置窗口（独立进程入口） | `settings.html`、`src/settings/main.tsx`、`src/features/settings/SettingsWindow.tsx`、`electron/windows/settings.ts`、`electron/preload-settings.ts` |
| AI 对话面板 | `src/features/ai/AiChatPanel.tsx`（左侧面板 AI 视图、附图与缩略图）、`MarkdownMessage.tsx`（marked + DOMPurify 渲染回复）、`ApprovalDialog.tsx`（破坏性操作审批）；主进程 `electron/ai/{ipc,toolDefinitions,tools,vision,documents,zip,pdfText,mediaProbe}.ts`；回归测试 `node test/{aiTools,aiChat,documentText,mediaTools}.test.cjs` |
| 操作弹窗 | `src/features/dialogs/ActionDialog.tsx`（**待迁移，见 §6**） |
| 右键菜单 | `src/shared/components/ContextMenu.tsx`（HeroUI Menu 外壳） |
| 共享类型/常量/存储 | `src/shared/{types,constants,paths,storage,format}.ts` |
| 主进程 / 窗口 | `electron/main.ts`、`electron/windows/settings.ts` |
| preload 白名单 | `electron/preload.ts`（主窗）、`electron/preload-settings.ts`（设置窗）；两者与 `src/vite-env.d.ts` 保持同步 |
| fs IPC / 媒体协议 | `electron/workspace/ipc.ts` |
| 高级搜索语法 | `electron/workspace/searchFilter.ts`（词法 + 语法 + 求值，纯函数）；回归测试 `node test/searchFilter.test.cjs` |
| 影视元数据解析 | `electron/ai/mediaProbe.ts`（自研 ISO BMFF 解析：时长/分辨率/帧率/编码/声道，不依赖 ffprobe）；测试 `node test/mediaTools.test.cjs` |
| YAML 配置模块 | `electron/config/store.ts`（读写 + 校验 + 坏文件回退 + 防抖落盘） |

### 双入口构建

Vite 用 `build.rolldownOptions.input` 打两个 HTML：`index.html`（主窗）与 `settings.html`（设置窗）。
`base: "./"` 是硬要求——Electron 用 `file://` 加载构建产物，绝对路径 `/assets/...` 会解析到磁盘根而白屏。
两个窗口各有独立 preload：主窗 `workspaceApi`，设置窗 `settingsApi`（`close` / `getConfig` / `notifyChanged`）。

### IPC 通道清单

`workspace:pick` `workspace:read-directory` `workspace:search` `workspace:get-thumbnail`
`workspace:read-text-file` `workspace:get-media-url` `workspace:read-docx`
`workspace:open-default` `workspace:trash` `workspace:trash-many`
`workspace:create-entry` `workspace:transfer-entries`
`window:minimize` `window:toggle-maximize` `window:close`
`settings:open`（invoke，由主窗打开设置窗）`settings:close`（invoke，设置窗自关）
`settings:changed`（send，设置窗 → 主进程落盘 YAML → 广播给其它所有窗口）
`config:get` `config:set`（invoke，YAML 配置读写，见 §4 P2）
`ai:status`（invoke，返回 `{ configured, model, reasoning }`，不含密钥）`ai:chat`（invoke，主进程代理 OpenAI 兼容 `/chat/completions`，可带档位 id）
`ai:changed`（send，AI 配置变更后广播公开状态给所有窗口）
`tags:load` `tags:save`（invoke，读写 `<工作区根>/.jallfinder/tags.yaml`）
`ai:approval-response`（invoke，渲染层回应删除审批）`ai:approval-request`（send，主进程请求删除审批，带 `items[]`：每个目标是文件还是目录、目录有几个子项，用来标记空目录）
`workspace:changed`（send，AI 改动磁盘后广播 `{ kind: "files" | "tags", paths }`；渲染层据此刷新当前目录 / 重载标签）
`workspace:read-sheet`（invoke，返回 `{ sheets: [{ name, rows }], truncated }` 给表格预览）

## 4. 设计原则（硬性约束，按优先级）

### P1. HeroUI 优先
- 所有交互控件一律用 `@heroui/react`：Button、Card、Input、Menu、Accordion、Switch、ToggleButtonGroup、Spinner、Checkbox 等。
- **只有 HeroUI 确实没有的组件才手写**（例如右键菜单的定位外壳）。手写组件必须复用 `src/app/ui.ts` 的样式 token，保持相同圆角、间距、状态色。
- 不逐个手写基础控件；若 HeroUI 无法满足关键交互，先做独立组件 Demo 再征求确认（DESIGN_RULES.md 同款约定）。
- Tailwind 类优先写在组件附近，重复类抽成 `ui.ts` 常量；不新增成段的手写 CSS。

### P1+. HeroUI v3 Agent Skill（工具链）

- Skill 名 `heroui-react`，已装于 `~/.dsh/skills/heroui-react`（用户级，全项目可用）。官方安装器只识别 Claude Code / Cursor / OpenCode / Codex / Antigravity，不识别 DSH，故按 `https://docs.heroui.com/skills/heroui-react.tar.gz` 手动安装。
- 文档来源优先级：`node_modules/@heroui/react/docs/`（随项目版本走，当前 3.2.8）→ 网络回退 heroui.com。
- 常用脚本（在项目根目录运行）：

```bash
node ~/.dsh/skills/heroui-react/scripts/list_components.mjs
node ~/.dsh/skills/heroui-react/scripts/get_component_docs.mjs Button Card
node ~/.dsh/skills/heroui-react/scripts/get_source.mjs Button
node ~/.dsh/skills/heroui-react/scripts/get_styles.mjs Button
node ~/.dsh/skills/heroui-react/scripts/get_theme.mjs
node ~/.dsh/skills/heroui-react/scripts/get_docs.mjs /docs/react/getting-started/theming
```

- v3 硬规则：**无 Provider**（不要 `HeroUIProvider` / `framer-motion` / `@heroui/theme`）；compound 组件（`Card.Header`、`Card.Content`）；优先 `onPress` 而非 `onClick`；CSS 中 `@import "tailwindcss"` 必须在 `@import "@heroui/styles"` 之前（`src/styles.css` 已满足）；不 patch `node_modules`。
- 已知手写例外：`AssetCard` 用 `role="button"` + `onClick` 自建卡片交互（v3 的 Card 是展示容器，无 pressable API），属「HeroUI 没有该交互」的手写范畴，须复用 `ui.ts` token 保持一致。

### P2. 本地 YAML 配置（✅ 已落地 2026-11-25）
- 配置持久化由主进程 `electron/config/store.ts` 统一管理，**固定存应用根 `./config/jallfinder.yaml`**（用户决策：不放 userData；开发态即项目根，`app.getAppPath()` 解析）。依赖 `yaml`。
- 已迁移的 5 个旧 localStorage key（启动时由 renderer 一次性收集 → `config:set` → 清除旧键，见 `src/shared/storage.ts` 的 `collectLegacyConfig` / `clearLegacyConfig`）：
  - 工作区列表 `WORKSPACES_KEY` → `workspaces`
  - 当前活动路径 `ACTIVE_PATH_KEY` → `activePath`
  - 设置 `SETTINGS_KEY` → `settings`（主题、正则搜索开关）
  - 面板布局 `OUTER_LAYOUT_KEY`、`PREVIEW_LAYOUT_KEY` → `layout.outer` / `layout.preview`
- 写入为 300ms 防抖 + 临时文件原子替换，退出前同步 flush；坏 YAML 自动备份为 `.corrupt` 并回退默认值，不崩溃。
- 窗口位置/尺寸记忆等新持久化需求一律走 `config:get` / `config:set`，禁止再开新 localStorage key。
- 配置项：`workspaces` / `activePath` / `settings{searchMode,theme,windowOpacity}` / `ai{apiKey,baseUrl,model,reasoning{enabled,levels[]}}` / `layout{outer,preview}`。**API Key 以明文存于 YAML**（仅本机，注意勿分享该文件）。
- **标签属于工作区，不放全局配置**：存 `<工作区根>/.jallfinder/tags.yaml`（definitions + assignments）。**assignments 以文件 ID `id:<dev>:<ino>` 为键**，重命名/移动后依然命中；旧版相对路径键会在列目录时由 `reconcileWorkspaceTags()` 自动迁移为 ID 键。通过 `tags:load` / `tags:save` 读写。
- 设置窗保存策略：**只有「AI」分类手动保存**（草稿 + 保存/还原按钮）；界面（主题、窗体透明度）与搜索设置**即时生效并自动落盘**。窗体透明度由主进程 `mainWindow.setOpacity()` 应用（0.5–1）。

### P3. 设计语言一致性
- 文案：中文、平实、简短（DESIGN_RULES.md 全部适用）。
- **设置项不写常驻解释文案**：说明统一收进标题旁的「?」悬浮提示（`HelpHint` / `FieldLabel`，见 `SettingsWindow.tsx`）。页面上只留「标题 + 控件」，不要每行下面挂一句解释性小字——那是自以为是的噪音。
- 视觉 token 全局统一：强调蓝紫 `#8da9e8 / #a9c6ff`、危险色 `#c94c58`、低对比边框 `white/6~10%`、字号体系（正文 ≥ 11px，次要信息 10px，禁止 9px 以下正文）。
- 圆角 / 间距 / 状态色（选中、悬停、禁用、错误）与现有 `ui.ts` 保持一致；子窗口与主窗同材质。
- 空状态、加载、错误、无结果必须彼此区分，不做装饰性替换。

### P4. 工程化与结构化
- 目录分层：`electron/{workspace,ai,tags,config,windows}` 按领域划分主进程能力；`src/{app,features,shared}` 渲染层，`features` 内再按功能分子目录。App.tsx 只做状态组合与布局，视图块抽到对应 feature。
- 配置模块必须独立成 `electron/config/`，带默认值 + 类型校验 + 失败回退（写坏 YAML 不崩溃，回退默认值）。
- 每个新 IPC 通道 = 类型（`src/shared/types.ts`）+ preload 方法 + `vite-env.d.ts` 三处同步。
- 新增功能先扩对应 feature，再由 App.tsx 组合；跨功能共用才进 `src/shared`。

## 5. 功能地图（现状）

- 多工作区：添加/重命名/移除、侧栏 HeroUI Accordion 树形展开
- 目录浏览：卡片网格、双击进入、返回上级、刷新、目录缓存（内存 Map）；工具栏面包屑展示「工作区根 → 逐级子目录」，除当前级外每一级可点击跳转，超过 4 段时折叠中间段为「…」
- 多选（Ctrl/Shift/区间）+ 复制/剪切/粘贴 + 批量移入系统回收站；剪切原地粘贴=空操作，复制遇同名自动命名 `名称(副本 - 1).ext`；多选时选择栏与状态栏显示合计体积（文件夹不计入）
- **键盘操作**（`src/features/file-browser/useKeyboardShortcuts.ts`，输入框内自动让位）：↑↓←→ 移动选中并滚入视野、Enter 打开（文件夹进入 / 文件用默认应用）、Backspace 返回上级、F2 重命名、Delete 删除（走确认框）、Ctrl+A 全选、Ctrl+C/X/V 复制/剪切/粘贴、Ctrl+F 聚焦搜索、Ctrl+R / F5 刷新、Esc 关闭弹窗或取消选择；搜索框内 Esc 清空并失焦、↓ 跳到结果
- **滚动记忆**：每个目录记住滚动位置（`scrollMemory` Map），返回上级或来回切换时还原；恢复动作要等 `isLoading` 结束，否则会在新内容渲染前覆盖成 0
- **右键菜单**：文件/文件夹可「复制路径」（`Ctrl+C` 是复制文件，不是复制路径）、「复制名称」、「在资源管理器中显示」（`workspace:reveal` → `explorer.exe /select,`）；空白处可「复制当前路径」「在资源管理器中打开」
- **标签胶囊 = 筛选入口**：点卡片上的标签胶囊会切到高级搜索并填入 `tag=='名称'`（名称含单引号时改用双引号），一次点击看全该标签的文件
- **窗口标题跟随目录**：`document.title` 写成 `目录名 — JallFinder`，任务栏悬停可见；自定义标题栏仍固定显示产品名
- **`Ctrl+Shift+N` 新建文件夹**（与资源管理器一致）
- **影视素材能力**（`src/shared/media.ts` 统一分类与格式化）：
  - 卡片：视频在可见时用 `<video>` + canvas 截取首帧作为缩略图（并发上限 2、缓存 120 条、15s 超时，失败回退图标）；徽标显示「时长 · 分辨率」（`0:03 · 1080p`）
  - 元数据：主进程 `workspace:media-info` 复用自研 ISO BMFF 解析（MP4/MOV/M4V/M4A），按路径缓存 600 条；其它容器返回 `supported:false` + 提示
  - 详细信息面板补「时长 / 分辨率 / 帧率 / 编码 / 音频 / 容器」；多选状态栏合计「体积 · 时长」
  - 格式识别覆盖 braw / r3d / mxf / aep / prproj / drp / fcpxml / cube 等，工程类用 Box 图标
  - 字幕与剪辑清单（srt / ass / vtt / edl / fcpxml / otio）可直接文本预览
- 递归搜索：三种模式（设置切换）——`*`/`?` 通配、正则、**高级搜索**（字段过滤表达式；字段 name/type/path/tag/size/modified/dir，比较 == != > >= < <= contains matches，组合 && || ! 与括号；**name/type/path/tag 的值必须用单引号或双引号括起来**，如 `type=='png'`、`tag=='重要'`；size 带 KB/MB/GB 单位，modified 支持日期与 7d/24h 相对时间；matches 支持正则字面量 `/…/flags`）。250ms 防抖，限额 500 结果 / 25000 目录；语法帮助在设置窗「搜索模式」旁的问号悬浮提示中
- 预览：文本/代码（Monaco 只读，2MB 上限）、图片（缩放+拖动，缩略图 8MB 上限）、视频/音频（倍速）、PDF（翻页/缩放/适合宽度）、DOCX（mammoth→iframe）、XLSX（自研解析→表格，可切工作表）、HTML/SVG/MD 渲染/源码切换（iframe sandbox + DOMPurify + CSP `default-src 'none'`）。其它二进制文档（doc/ppt/odt/epub/xls…）在文本预览里自动退回「正文提取」结果，不再抛「这不是文本文件」
- **文本预览不靠扩展名白名单**：`workspace:read-text-file` 读前 64KB 按内容嗅探（`electron/workspace/textSniff.ts`）——含 NUL 或控制字符占比 >2% 判为二进制，其余按文本返回。因此 `.gitattributes`、`LICENSE`、`Makefile` 这类没有扩展名的文件也能直接预览；GBK 文本不会被误判（不强制 UTF-8）。渲染层对「非媒体文件」一律先按文本尝试，语言取 `languageByExtension` 或 `plaintext`
- 详细信息面板、**外观（明暗模式 × 颜色主题两个独立维度）**、Acrylic 半透明窗体、窗体透明度（50%–100%，即时生效）、状态栏
- **外观系统 = 明暗模式 × 颜色主题**（两个正交维度，配置字段 `settings.mode` / `settings.accent`）：
  - `mode`: system / dark / light → 写到 `<html data-mode>`；
  - `accent`: default / midnight / forest / amber / violet / magenta → 写到 `<html data-accent>`；
  - CSS 用组合选择器 `:root[data-accent="x"][data-mode="dark"]` 与 `...="light"`，**每套颜色主题都有暗色和亮色两版**。
- 取色：颜色主题的强调色取自 **Ant Design 官方色阶**（geekblue / green / gold / purple / magenta）；主体表面是**低饱和近中性染色**（侧栏 0.3、面板 0.52 透明度），所以整体有色调但不刺眼。
- 强调色分两层：`--jf-accent`（柔和色，文字/图标/描边）与 `--ui-accent`（饱和色，HeroUI 控件如滑杆/开关/主按钮，配白色前景）。**不要**把柔和色直接塞给 HeroUI 的 `--accent`，也不要硬改 `.slider__thumb::after`（那是圆点本体）。
- **标签**：右键文件 → 标签…，可打标签、改颜色（8 色循环）、新建/删除；文件卡片显示彩色胶囊。数据存工作区 `.jallfinder/tags.yaml`，以文件 ID（`dev:ino`，NTFS 文件 ID）为键，**重命名/移动后标签跟随**；`WorkspaceEntry.fileId` 由主进程 `fs.stat(..., { bigint: true })` 提供。`.jallfinder`（以及旧版 `.af`）属于内部元数据目录，`workspace:read-directory` / `workspace:search` 与 AI 的 `list_directory` / `directory_tree` / `search_files` 都会过滤掉，界面上不显示（`electron/workspace/hiddenEntries.ts`）
- **拖放**：卡片可拖（`draggable`，选中多项时整批带走，payload 用 `application/x-jallfinder-paths` 存绝对路径）；落点是文件夹卡片、面包屑任意一级、网格空白处（= 当前目录）。内部拖动默认**移动**、按住 Ctrl 复制；从资源管理器拖入默认**复制**、按住 Shift 移动（拖入时铺一层提示遮罩）。外部路径通过 preload 的 `getDroppedPaths`（`webUtils.getPathForFile`，Electron 已移除 `File.path`）取，落地复用 `workspace:transfer-entries`（同名自动加「(副本 - n)」，跨盘自动降级为复制+删除）
- **左侧面板双视图**：顶部标签切换「工作区」（Accordion 目录树）与「AI」（对话面板）
- **AI 对话**：回复以 Markdown 渲染（marked + DOMPurify，链接不跳转）；API Key、Base URL、模型名称在设置窗「AI」分类配置，落盘 `config/jallfinder.yaml` 的 `ai:` 段；请求由主进程代理发出，密钥不下发渲染层
- **看图（多模态）**：两条通路都走 OpenAI 兼容的 `image_url` data URL 部件——① 工具 `view_image`（`electron/ai/vision.ts`），工具消息本身只能放文本，所以读完图片后主进程会在工具结果后面补一条带图片的用户消息；② 对话面板「附图」按钮，把文件网格里选中的图片作为 `ChatMessage.attachments`（绝对路径）随用户消息发出，主进程再读盘转 data URL。单张 ≤ 8 MB，单条消息 ≤ 6 张、单次请求 ≤ 10 张；无视觉能力的模型会返回 400，`callChatApi` 会把这类报错翻译成「当前模型不接受图片输入」
- **文档正文**：`electron/ai/documents.ts` 统一入口，`read_file` 遇到文档自动提取文字，不新增运行时依赖——
  - OOXML（docx/xlsx/pptx）：自研 ZIP 读取器（`electron/ai/zip.ts`）+ XML 抽取（Word 表格按制表符分列、跳过 `w:delText`；Excel 走 sharedStrings + 单元格引用；PowerPoint 按页序合并 `a:t`）
  - 旧版 Office（doc/xls/ppt）：`electron/ai/cfb.ts` 解 OLE2 复合文档（FAT/DIFAT/mini stream），`electron/ai/legacyOffice.ts` 再按格式解析——Word 走 FIB 的 Clx 片段表（失败时按 UTF-16 文本流粗提取）、Excel 走 BIFF8 记录（含 SST 的 CONTINUE 跨记录拼接）、PowerPoint 走记录树（容器 = `verInstance & 0xF == 0xF`）里的 `TextCharsAtom`/`TextBytesAtom`
  - OpenDocument（odt/ods/odp）与 EPUB：ZIP + `textFromMarkup()`（同一套标记转文本规则也用于 HTML）
  - RTF 去控制字（GBK + `\uN` 转义）；`.prproj` 等 gzip XML 工程按「字段: 值」列出；PDF 交给 pdfjs（`electron/ai/pdfText.ts`，默认前 40 页、可用 `pages: "3-5"` 指定）
  - Apple Pages/Numbers/Keynote、.msg、.psd、.ai 只给「导出/另存」提示
  - **打包注意**：pdfjs 以 `extraResources` 复制到 `resources/pdfjs`（只带 `pdf.mjs` + `pdf.worker.mjs`），主进程按 `process.resourcesPath` → `node_modules` → `cwd` 顺序动态 import，所以别把 pdfjs 挪进 `dependencies`（会把 36 MB 全塞进包）
- **AI 工具**（全部用 Node fs 实现，不调用系统命令）：`list_directory`、`read_file`（文本 + 各类文档正文，PDF 支持 `pages` 页码）、`view_image`、`list_archive`（ZIP 清单，RAR/7z 给提示）、`file_info`、`media_info`（MP4/MOV 时长/分辨率/帧率/编码，自研解析）、`checksum`（md5/sha1/sha256 流式校验）、`find_sequences`（序列帧分组 + 缺帧统计）、`disk_usage`（目录体积统计）、`create_entry`、`write_file`（覆盖需批准）、`edit_file`（精确替换，要求唯一匹配）、`move_entry`、`copy_entry`、`directory_tree`、`search_files`（高级过滤 + 文件名/内容匹配）、`list_tags`/`create_tag`/`update_tag`/`delete_tag`/`tag_files`、`trash_entries`（回收站，需批准）、`delete_entries`（永久删除，需批准）。**破坏性操作**（永久删除 / 回收站 / 覆盖已有文件）由 `planApprovals()` 合并为一次用户确认。所有路径必须落在已添加的工作区内，且禁止删除工作区根目录。工具循环步数上限来自设置（`ai.maxToolSteps`，默认 40，可设 1–500；每步 = 一次模型请求，并行调用算一步），单轮时长按 `maxToolSteps × 30s` 放宽（保底 5 分钟、最多 1 小时），到点后不再给工具、改让模型基于已有信息收尾，不直接报错；单轮最多回传 12 张图片，超出后 `view_image` 直接返回「已达上限」。每次回复都会带上 `tokensPerSecond`（按该次请求的 `usage.completion_tokens / 耗时` 计算），对话气泡右下角显示 `xxx tok/s`。系统提示词每次请求动态生成（工作区列表、当前目录、日期、规则）
- **推理等级**：设置窗可启用「档位 → API 参数值」映射表（off/minimal/low/medium/high/max，可增删行），对话面板顶部按档位切换，选中档的参数值作为 `reasoning_effort` 发送；值为空则不发送该字段

## 6. 任务清单 / 技术债（非设计原则，按此顺序执行）

1. **YAML 配置模块**：✅ 已完成（2026-11-25）：`electron/config/store.ts` 落地（读写 + schema 校验 + 默认值 + 坏文件回退 + 防抖原子写），5 个 localStorage key 已迁移并清除，配置文件固定在 `./config/jallfinder.yaml`。
2. **非模态窗口迁移（任务）**：✅ 设置窗已完成（2026-11-25）：`electron/windows/settings.ts` 用 `{ parent, modal: false, frame: false }` 建窗，单例复用、`ready-to-show` 防白闪、独立 preload。⏳ 剩余：操作确认类窗口（任务 4）仍待迁移。
3. **设置页重构（任务）**：✅ 已完成（2026-11-25）：从 HeroUI Modal 改为独立 Electron 窗口（480×420，`settings.html` 独立入口），扁平化设计——纯色表面、1px 分隔线、无渐变 / 无阴影 / 无模糊，行式布局（标签左 / 控件右），字号 11–13px。主题切换经 `settings:changed` 广播，主窗实时跟随。设置状态仍存 localStorage（待任务 1 迁 YAML）。
4. **操作弹窗迁移（任务）**：ActionDialog（新建 / 重命名 / 删除确认）迁到非模态子窗口，可复用 `electron/windows/` 的建窗封装。
5. **构建产物**：✅ 已重建（2026-11-25，`npm run build` 通过）：index.html 标题乱码已修复，mammoth/pdf worker 资源齐全。
6. **打包分发**：✅ 已完成（2026-11-26）：electron-builder 便携版 `portable` 目标、输出 `release/`、图标 `build/icon.ico`；pdfjs 走 `extraResources`（见「文档正文」）。⚠️ 工作区目录内的 exe 受低完整性限制无法自解压，验证打包产物时把 exe 放到桌面 / `%LOCALAPPDATA%\Temp` 再运行。
7. **主题 token 化（已完成 2026-11-25）**：废弃「键名当类名」的 `.theme-light` 覆盖方案，改为 `styles.css` 里 `:root` / `:root[data-theme="light"]` 两套 `--jf-*` 变量（约 40 个：fg / fg-strong / fg-muted / fg-faint / border / border-strong / surface-1..3 / hover / sidebar / panel / overlay / media / accent / danger / ok / warn / icon-* / frame-bg）。`ui.ts` 全部 140 个 token、`AssetCard`、选择工具栏、`ActionDialog`、`CodeEditor` 均已改为引用变量，`text-white/` 类硬编码清零。新增 Ui 颜色时**必须走变量**，不要直接写 hex 或 `white/xx`。

### 主题实现要点（避免重复踩坑）

- 渐变类变量必须写成 `bg-[image:var(--jf-frame-bg)]`；写成 `bg-[var(--x)]` 会被 Tailwind 归为 `background-color`，渐变值非法导致整个背景失效（本轮踩过，表现为深色主题变成透明灰）。
- HeroUI 的 Modal / Menu 走 portal 挂到 `body`，变量定义在 `:root` 才能覆盖到，不要只定义在 `.jf-frame` 上。
- 预览 iframe（HTML/SVG/MD/DOCX）是独立文档，CSS 变量不跨 frame 继承，主题必须以参数传入：`createRenderedDocument(ext, source, isDark)`。
- HeroUI 组件 CSS 在 **layer 之外**，优先级高于 Tailwind utilities：`.button--sm { h-9 }`、`.input { text-base sm:text-sm }` 等会压掉工具类。改字号/尺寸/字重必须加 `!`（如 `!text-[15px]`、`!font-medium`、`!size-5`），否则静默失效（本轮踩过两次：帮助按钮实际 36px 把行撑高；搜索框设 12px 实际渲染 14px）。
- **HeroUI 强调色与页面强调色要分开**：HeroUI 的 `--accent` 默认是饱和色 + `--accent-foreground` 白色（滑杆圆点、主按钮文字都用它）。把页面上的柔和文字色塞给 `--accent` 会出现「淡色填充 + 深色圆点」的怪相，且前景色不能随意改成深色。本项目做法：控件用 `--ui-accent`（每个主题一套饱和色），映射 `--accent: var(--ui-accent)`、`--accent-foreground: #ffffff`；页面文字/图标仍用柔和的 `--jf-accent`。**不要**用 `.slider__thumb::after { background: ... !important }` 硬改——那正是圆点本体的白色填充，会被涂成和轨道同色而"消失"。
- **Vite `watch.usePolling` 必须配合 `watch.ignored`**：应用运行期会写 `config/jallfinder.yaml` 与 `.jallfinder/tags.yaml`，若被 watcher 监视会形成「写配置 → 整页 reload → 重新加载 → 再写配置」的死循环（本轮踩过，表现为界面在两个状态间每秒闪烁）。已在 `vite.config.mts` 排除 config / .jallfinder / dist / .shots / .heroui-docs / test。同时 App 侧用 `persistConfig()` 做内容去重，避免无变化也写盘。
- 主进程必须挂容灾兜底（`electron/main.ts` 顶部）：`process.stdout/stderr` 的 `error` 监听 + `uncaughtException` / `unhandledRejection` 处理。脱离父进程运行时启动管道会关闭，任何 `console.*` 写入触发 EPIPE 直接炸掉整个应用（本轮踩过）。配置落盘失败静默保留待写标记重试，不刷日志。
- **`backdrop-filter` 在 `transparent: true` + `backgroundMaterial: "acrylic"` 的主窗里是无效的**（本轮踩过：模糊滑块怎么调都没反应）。真正模糊桌面的是 Windows DWM 的 Acrylic 图层，位于 Chromium 合成面之外，CSS 采样不到；而系统 Acrylic 的模糊半径 DWM 固定，Electron 只暴露材质类型（none/auto/mica/acrylic/tabbed），**没有强度参数**。因此「背景模糊度 / 背景浓度」类设置已移除，只保留窗体透明度（`mainWindow.setOpacity()`）。

### 网格布局与缩略图（避免重复踩坑）

- **文件网格的高度必须显式 `h-full`，不能只写 `flex-1`**：父级是 react-resizable-panels 的 `Panel`（普通块级 div，不是 flex 容器），`flex-1` 不生效，网格会按内容撑高——超过一屏的卡片被裁掉且**无法滚动**（本轮踩过：24 个文件时网格下沿到 1316px，窗口只有 901px）。判据：`grid.scrollHeight === grid.clientHeight` 且 `getBoundingClientRect().bottom > innerHeight`。
- 缩略图：整页共用一个 `IntersectionObserver`（按元素登记回调），并用有上限（160）的 Map 缓存 dataURL；不要每个卡片各自 new 一个 observer。
- **右键菜单要夹在视口内**：`ContextMenu` 先按鼠标位置渲染（`visibility: hidden`），`useLayoutEffect` 里量尺寸后把 `left/top` 收敛到 `[8, innerWidth/Height - 尺寸 - 8]`，再显示；菜单比视口还高时 `max-height: calc(100vh - 16px)` + 内部滚动。否则靠近窗口底边右键，菜单会被直接裁掉（用户报过）。

### 打开所在目录 / 资源管理器（避免重复踩坑）

- **压缩包双击 = 打开所在目录，绝不解压**：`workspace:open-default` 里 `ARCHIVE_EXTENSIONS` 命中后走 `launchExplorer`。
- **不要用 `shell.openPath` 打开目录**：ShellExecute 被系统拒绝时会弹一个**模态**「Windows 无法访问指定设备、路径或文件」错误框（调用方进程名做标题），而 `shell.openPath` 仍返回空串假装成功。现在的实现是 `spawn("explorer.exe", [...])` 并校验退出码——explorer 成功也会立刻退出（0 或 1），失败则是 `0xC0000142`（进程初始化失败）；500ms 内没退出视为已在运行。
- `shell.showItemInFolder` 无返回值、失败静默，只能当最后兜底；`revealInExplorer`（`explorer.exe /select,`）同样走 `launchExplorer` 校验。
- **环境陷阱（本机 DSH 沙箱）**：沙箱会把**工作区目录内**的 exe 强制降为 Low 完整性（同样 exe 复制到 `%LOCALAPPDATA%` 下就是 Medium）。Low 进程无法启动 `explorer.exe`（0xC0000142），于是「双击压缩包」必然失败并弹上面那个错误框。验证「打开目录」这类系统集成时，必须用工作区外的 Electron 副本启动，例如：`C:\Users\yhvy5\AppData\Local\JallFinderRuntime\electron\electron.exe . --no-sandbox`。工作区内的 `node_modules/electron/dist/electron.exe` 只适合验证渲染层。
- 佐证：Low 进程写 `%TEMP%` / `%APPDATA%` 也是 `EPERM`（日志里一堆 "Gpu Cache Creation failed: 拒绝访问"），排查时别把它当应用 bug。

## 7. 开发与构建

```bash
npm install        # 安装依赖（引入 yaml 后需重装）
npm run dev        # 主进程 watch + vite dev + nodemon 热重启 Electron
npm run typecheck  # 仅渲染层 strict 检查
npm run build      # build:electron + typecheck + vite build
npm start          # 运行已构建产物
```

注意：改 `electron/**` 需 `npm run build:electron`（或 dev 模式自动）；改 `src/**` 走 Vite；双端 TypeScript 各自有独立 tsconfig。

**启动即崩溃（nodemon: app crashed，不弹窗）**：受限环境（沙箱 / 低完整性令牌）里直接跑工作区内的 `electron.exe` 会失败——`%APPDATA%` 不可写导致 Chromium 单实例锁建不出来，进程以 `0x80000003` 退出；同环境下 Chromium 沙箱也无法初始化，且低完整性进程打不开资源管理器。
`npm run dev` / `npm start` 现在都经 `scripts/launch-electron.mjs`：
1. 正常环境直接启动（行为与以前完全一致）；
2. 检测到上述崩溃码后，把 Electron 运行时复制到 `%LOCALAPPDATA%\JallFinderRuntime\electron`（仅首次，约 350MB），改用这份**工作区外**的副本启动——权限正常，系统集成可用；
3. 用 `.appdata/.external-runtime` 记住该决定，下次直接走副本；
4. 通过 `JALLFINDER_PARENT_PID` 让主进程跟随启动器退出（Windows 上父进程被杀不会级联），避免热重启后留下占着单实例锁的孤儿窗口。

排查时别把这些当成应用 bug：单实例锁失败、`Gpu Cache Creation failed: 拒绝访问`、`explorer.exe` 起不来，都是低完整性环境的副作用。

**HMR 失效排查**：Agent 编辑工具走原子写（临时文件 + rename），本机 Vite watcher 偶发 EBUSY 漏掉最终事件，模块缓存会停在中间版本（表现为"代码改了但界面没变"）。排查：`Invoke-WebRequest http://127.0.0.1:5173/src/app/App.tsx` 检查下发内容是否含新逻辑；确认缓存陈旧则重启 Vite 再重启窗口。

- **便携版 exe 必须放在工作区外运行（本机沙箱）**：工作区内的可执行文件会被降为低完整性令牌，而 NSIS 自解压需要往 `%TEMP%` 写文件（那是中等完整性的目录）——结果是双击后**毫无反应、连解压目录都不创建**。同样的文件放到桌面就能正常启动。另外主进程已做降级：userData 不可写时改用 `%TEMP%\JallFinder-data` 并关闭 Chromium 沙箱。
