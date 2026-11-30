export type Workspace = { name: string; path: string };

export interface WorkspaceEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number | null;
  modifiedAt: string;
  extension: string;
  /** 文件系统标识 dev:ino，重命名/移动后不变（NTFS 文件 ID） */
  fileId?: string;
}

export interface WorkspaceSearchResult {
  entries: WorkspaceEntry[];
  truncated: boolean;
}

export interface TextPreviewResult {
  content: string;
  truncated: boolean;
  totalBytes: number;
}

/** 表格预览：每个工作表一张二维表 */
export interface SheetTable {
  name: string;
  rows: string[][];
}

export interface SheetPreview {
  sheets: SheetTable[];
  truncated: boolean;
}

/** 主进程通知：AI 改动了磁盘（文件或标签），渲染层据此刷新 */
export interface WorkspaceChanged {
  kind: "files" | "tags";
  paths: string[];
}

export type SearchMode = "wildcard" | "regex" | "advanced";

/** 明暗模式 */
export type ThemeMode = "system" | "dark" | "light";

/** 颜色主题（强调色系），与明暗模式正交 */
export type AccentId = "default" | "midnight" | "forest" | "amber" | "violet" | "magenta";

/** 标签定义 */
export interface TagDefinition {
  id: string;
  name: string;
  /** 十六进制颜色，如 #8da9e8 */
  color: string;
}

/** 标签：定义表 + 按绝对路径的记录 */
export interface TagsState {
  definitions: TagDefinition[];
  assignments: Record<string, string[]>;
}

export interface AppSettings {
  searchMode: SearchMode;
  mode: ThemeMode;
  accent: AccentId;
  /** 主窗整体不透明度 0.5–1 */
  windowOpacity: number;
}

export type PanelLayout = Record<string, number>;

/** 推理档位：可选预设档，映射到实际发送的 API 参数值 */
export type ReasoningLevel = "off" | "minimal" | "low" | "medium" | "high" | "max";

export interface ReasoningRow {
  level: ReasoningLevel;
  /** 实际发送给 API 的参数值（reasoning_effort）；留空表示不发送 */
  value: string;
}

export interface ReasoningSettings {
  enabled: boolean;
  levels: ReasoningRow[];
  /** 对话面板上次选中的档位（空串表示未选择，UI 回退到第一档） */
  selectedLevel: string;
}

/** AI 服务配置：OpenAI 兼容接口 */
export interface AiSettings {
  apiKey: string;
  baseUrl: string;
  model: string;
  /** 单轮对话最多调用多少次工具（每步 = 一次模型请求） */
  maxToolSteps: number;
  reasoning: ReasoningSettings;
}

/** AI 面板可见的公开状态（不含 API Key） */
export interface AiStatus {
  configured: boolean;
  model: string;
  reasoning: ReasoningSettings;
}

/** 主进程 YAML 配置（./config/jallfinder.yaml）的完整形状 */
export interface AppConfig {
  workspaces: Workspace[];
  activePath: string;
  settings: AppSettings;
  ai: AiSettings;
  tags: TagsState;
  layout: { outer: PanelLayout; preview: PanelLayout };
}

/** config:set 的局部更新补丁 */
export interface AppConfigPatch {
  workspaces?: Workspace[];
  activePath?: string;
  settings?: Partial<AppSettings>;
  ai?: Partial<Omit<AiSettings, "reasoning">> & { reasoning?: Partial<ReasoningSettings> };
  tags?: TagsState;
  layout?: { outer?: PanelLayout; preview?: PanelLayout };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  /** 随消息一起发给模型看的图片（绝对路径） */
  attachments?: string[];
}

/** ai:chat 的返回：回复正文 + 这一轮的生成速度 */
export interface AiChatResult {
  content: string;
  /** 输出速度（token/秒，按最终那次请求的耗时计算） */
  tokensPerSecond: number;
  completionTokens: number;
  elapsedMs: number;
}

/** 单条轨道信息（视频 / 音频） */
export interface MediaTrackSummary {
  codec: string;
  codecName: string;
  width?: number;
  height?: number;
  fps?: number;
  channels?: number;
  sampleRate?: number;
}

/** 主进程解析出的媒体元数据（MP4/MOV/M4V/M4A；其它容器返回 supported:false） */
export interface MediaInfo {
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
  supported: boolean;
  note?: string;
  container?: string;
  durationSeconds?: number | null;
  timecode?: string;
  tracks?: number;
  video?: MediaTrackSummary | null;
  audio?: MediaTrackSummary | null;
}
