# JallFinder

> 面向影视 / 设计项目的本地素材浏览器：多工作区、卡片浏览、高级搜索、标签、内置 AI 助手。
> Electron + React 19 + TypeScript + HeroUI 3 + Tailwind CSS v4，纯本地运行，无后端、无数据库。

## 功能

**浏览**

- 多工作区：系统文件夹选择器添加，侧栏树逐层展开；右键可重命名 / 移除
- 卡片网格：图片、视频（自动截首帧）、音频、工程文件各有图标与缩略图
- 多选（Ctrl / Shift 区间）+ 复制 / 剪切 / 粘贴 + 批量移入回收站
- 键盘操作：`↑↓←→` 移动选中、`Enter` 打开、`Backspace` 上级、`F2` 重命名、`Delete` 删除、
  `Ctrl+A/C/X/V` 全选/复制/剪切/粘贴、`Ctrl+F` 搜索、`Ctrl+R`/`F5` 刷新、`Esc` 关闭或取消选择
- 每个目录记住滚动位置，来回切换不丢进度
- 右键：复制路径 / 复制名称 / 在资源管理器中显示；压缩包双击 = 打开所在目录（不解压）

**搜索**

- 三种模式：通配符（`*` `?`）、正则、高级字段表达式
- 高级语法：`name/type/path/tag/size/modified/dir` + `contains` / `matches`，
  支持 `&& || !` 与括号，字符串必须加引号，如 `type=='png' && size>1MB`

**预览**

- 文本 / 代码（Monaco 只读，2MB 上限）、图片（缩放拖动）、视频 / 音频、PDF、DOCX
- HTML / SVG / Markdown 渲染与源码切换（iframe sandbox + DOMPurify）
- 字幕与剪辑清单（srt / ass / vtt / edl / fcpxml / otio）直接按文本预览

**影视素材**

- 视频卡片在可见时截取首帧做缩略图（并发 2，缓存 120，失败回退图标）
- 徽标显示「时长 · 分辨率」，如 `0:03 · 1080p`
- 详细信息面板展示时长 / 分辨率 / 帧率 / 编码 / 音频声道 / 容器（自研 ISO BMFF 解析，MP4/MOV/M4V/M4A）
- 多选状态栏合计体积与总时长

**标签**

- 右键文件打标签，8 色循环，卡片显示彩色胶囊；点胶囊 = 按该标签筛选
- 存于工作区 `<根>/.jallfinder/tags.yaml`，以 NTFS 文件 ID 为键，重命名/移动后标签跟随

**AI**

- 左侧面板切换「工作区 / AI」，对话回复以 Markdown 渲染
- 工具调用（23 个）：列目录、读文件、看图片、看压缩包、媒体信息、校验和、序列帧检查、体积统计、
  建/写/改/移/复制/删除、搜索、标签管理；破坏性操作合并为一次确认（弹窗里会标出空目录/子项数量），
  执行完自动刷新主面板
- 文档正文：PDF（可指定页码）、Word / Excel / PowerPoint（含 97-2003 旧格式）、OpenDocument
  （odt/ods/odp）、EPUB、RTF、HTML、Premiere `.prproj` 都由自研解析器提取文字后交给模型，
  只有 PDF 用到随包分发的 pdfjs；ZIP 交付包可用「查看压缩包」列出内容
- 选中图片后可「附图」直接让模型看图（需支持视觉的模型）
- API Key / Base URL / 模型 / 推理档位 / 工具调用上限在设置窗配置，请求由主进程代理，密钥不下发渲染层
- 每条回复右下角显示输出速度（`xxx tok/s`，按该次请求的 token 数与耗时计算）

**外观**

- 明暗模式（跟随系统 / 深 / 浅）× 颜色主题（默认 / 午夜蓝 / 森林 / 暖阳 / 紫罗兰 / 品红）两个正交维度，
  每套主题都有暗色与亮色两版
- Acrylic 半透明窗体 + 窗体透明度调节

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面容器 | Electron 45（frameless / transparent / acrylic） |
| 渲染 | React 19 + TypeScript 5.9（strict）+ Vite 8 |
| UI | HeroUI 3（无 Provider）、Tailwind CSS v4、lucide-react |
| 编辑器 | Monaco（只读预览） |
| 配置 | YAML（`yaml` 包），主进程原子写 + 防抖 |
| 校验 | 无运行时 schema 库，手写 sanitize |

## 快速开始

```bash
npm install
npm run dev      # Vite + tsc watch + nodemon 热重启
```

要求 Node ≥ 20（开发验证于 Node 24 / Windows 11）。

```bash
npm run build    # 主进程 + 类型检查 + 渲染层构建
npm start        # 运行构建产物
npm test         # 五个回归脚本（搜索语法 / 文本嗅探 / 文档提取 / AI 工具与对话 / 媒体解析）
npm run typecheck
```

### 打包

```bash
npm run dist     # = npm run build && electron-builder --win portable --x64
```

产物：`release/JallFinder-<版本>-portable.exe`（单文件、免安装、无需管理员权限）。

- 首次启动会解压到 `%TEMP%\JallFinder`，之后直接运行
- 配置写在 **exe 同目录** 的 `config/jallfinder.yaml`（便携版特性，不碰 AppData 与注册表）
- 未做代码签名，首次运行可能出现「安全警告」或 SmartScreen 提示，选择继续运行即可
- 想换输出目录：`--config.directories.output="D:/somewhere"`

> 部分受限环境（沙箱 / 低完整性令牌）里 `%APPDATA%` 不可写，Chromium 单实例锁会让进程直接退出。
> `npm run dev` / `npm start` 都经过 `scripts/launch-electron.mjs`：正常环境原样启动；检测到该崩溃码时
> 自动复制一份 Electron 到 `%LOCALAPPDATA%\JallFinderRuntime` 并从工作区外启动。详见 RULES.md。

## 目录结构

```text
electron/                 主进程（按领域分目录）
  config/                 YAML 配置：读写、校验、防抖原子写、损坏回退
  workspace/              目录读取、递归搜索、高级语法解析、文件操作、媒体协议
  media/                  媒体元数据探测（自研 ISO BMFF 解析）
  tags/                   工作区标签读写与迁移
  ai/                     AI 代理：请求循环、工具定义、工具实现、审批
  windows/                独立窗口（设置窗）
  main.ts / preload*.ts   入口与两个窗口的窄接口
src/
  app/                    应用外壳（App.tsx 组合状态与布局）、UI token（ui.ts）、样式
  features/               file-browser / preview / workspaces / ai / tags / settings / dialogs
  shared/                 类型、路径、格式化、媒体分类、主题
  settings/               设置窗独立入口
test/                     回归脚本（*.test.cjs）+ 本机示例素材（已在 .gitignore 中排除）
scripts/                  Electron 启动包装
```

## 数据位置

| 内容 | 路径 |
| --- | --- |
| 应用配置（含 API Key） | `<应用根>/config/jallfinder.yaml`，不入库 |
| 工作区标签 | `<工作区>/.jallfinder/tags.yaml` |
| 窗口与缓存 | Electron userData（`%APPDATA%/jallfinder`；受限环境回退到 `<应用根>/.appdata`） |

## 已知限制

- 媒体元数据仅解析 MP4 / MOV / M4V / M4A；BRAW / R3D / MXF 等需要厂商 SDK，卡片会回退到图标
- 视频首帧依赖 Chromium 解码，个别编码可能取不到帧
- 递归搜索遍历整棵工作区（含 `node_modules` 等），大仓库下会慢
- 目前只在 Windows 11 上验证过；macOS / Linux 未做适配

## 文档

- [RULES.md](./RULES.md)：项目事实库、进程架构、功能地图、踩坑记录
- [DESIGN_RULES.md](./DESIGN_RULES.md)：产品意图与体验取舍
- [DESIGN.md](./DESIGN.md)：视觉与组件规范
- [AGENTS.md](./AGENTS.md)：AI Agent 在本仓库的协作约定