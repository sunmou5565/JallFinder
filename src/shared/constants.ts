import type { AiSettings, ReasoningLevel, TagsState } from "./types";


export const DEFAULT_SETTINGS = { searchMode: "wildcard", mode: "system", accent: "default", windowOpacity: 1 } as const;

export const MIN_WINDOW_OPACITY = 0.5;

/** 标签可选颜色（与设计语言的低调色调一致） */
export const TAG_COLORS = [
  "#8da9e8",
  "#7bc8a4",
  "#e8b787",
  "#c94c58",
  "#c3a1f5",
  "#7fc8d4",
  "#d8c17d",
  "#9aa5b8",
] as const;

export const DEFAULT_TAGS: TagsState = { definitions: [], assignments: {} };

/** 可选推理档位（顺序即下拉顺序） */
export const REASONING_LEVELS: ReasoningLevel[] = ["off", "minimal", "low", "medium", "high", "max"];

export const DEFAULT_AI_SETTINGS: AiSettings = {
  apiKey: "",
  baseUrl: "https://api.openai.com/v1",
  model: "",
  maxToolSteps: 40,
  reasoning: {
    enabled: false,
    levels: [
      { level: "off", value: "" },
      { level: "low", value: "low" },
      { level: "medium", value: "medium" },
      { level: "high", value: "high" },
    ],
    selectedLevel: "",
  },
};

/** 工具调用上限的可设置范围 */
export const MIN_TOOL_STEPS = 1;
export const MAX_TOOL_STEPS = 500;

/** 压缩包类扩展名：双击不尝试解压，直接在资源管理器中定位 */
export const ARCHIVE_EXTENSIONS = ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "iso", "cab"];

export const languageByExtension: Record<string, string> = {
  c: "c", h: "cpp", cc: "cpp", cpp: "cpp", cxx: "cpp", hh: "cpp", hpp: "cpp", hxx: "cpp",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescript",
  json: "json", jsonc: "json", txt: "plaintext", log: "plaintext", md: "markdown", markdown: "markdown",
  html: "html", htm: "html", css: "css", scss: "scss", less: "less", xml: "xml", svg: "xml",
  py: "python", java: "java", cs: "csharp", go: "go", rs: "rust", sql: "sql",
  yaml: "yaml", yml: "yaml", sh: "shell", bash: "shell", ps1: "powershell", bat: "bat", cmd: "bat",
  php: "php", rb: "ruby", lua: "lua", ini: "ini", conf: "ini", toml: "ini", env: "shell",
  // 影视：字幕 / 剪辑清单按纯文本或对应语法预览
  srt: "plaintext", ass: "plaintext", ssa: "plaintext", vtt: "plaintext", cue: "plaintext",
  edl: "plaintext", fcpxml: "xml", otio: "json",
  gitignore: "plaintext",
};
