import path from "node:path";
import fs from "node:fs/promises";
import { accessSync, constants as fsConstants, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { app, BrowserWindow, ipcMain } from "electron";
import { parse, stringify } from "yaml";

// 与 src/shared/types.ts 的 AppConfig 保持同构（双 tsconfig，主进程不跨 rootDir 引用渲染层类型）
interface Workspace {
  name: string;
  path: string;
}
interface AppSettings {
  searchMode: "wildcard" | "regex" | "advanced";
  mode: ThemeMode;
  accent: AccentId;
  windowOpacity: number;
}

const MIN_WINDOW_OPACITY = 0.5;

function sanitizeOpacity(value: unknown, fallback: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(MIN_WINDOW_OPACITY, value));
}
type ReasoningLevel = "off" | "minimal" | "low" | "medium" | "high" | "max";
type ThemeMode = "system" | "dark" | "light";
type AccentId = "default" | "midnight" | "forest" | "amber" | "violet" | "magenta";
const MODE_IDS: ThemeMode[] = ["system", "dark", "light"];
const ACCENT_IDS: AccentId[] = ["default", "midnight", "forest", "amber", "violet", "magenta"];
interface ReasoningRow {
  level: ReasoningLevel;
  value: string;
}
interface ReasoningSettings {
  enabled: boolean;
  levels: ReasoningRow[];
  selectedLevel: string;
}
interface AiSettings {
  apiKey: string;
  baseUrl: string;
  model: string;
  maxToolSteps: number;
  reasoning: ReasoningSettings;
}
interface TagDefinition {
  id: string;
  name: string;
  color: string;
}
interface TagsState {
  definitions: TagDefinition[];
  assignments: Record<string, string[]>;
}
type PanelLayout = Record<string, number>;
interface AppConfig {
  workspaces: Workspace[];
  activePath: string;
  settings: AppSettings;
  ai: AiSettings;
  tags: TagsState;
  layout: { outer: PanelLayout; preview: PanelLayout };
}

const MAX_TAGS = 64;
const MAX_ASSIGNMENTS = 20000;

function sanitizeTags(value: unknown, fallback: TagsState): TagsState {
  if (typeof value !== "object" || value === null) {
    return { definitions: fallback.definitions.map((tag) => ({ ...tag })), assignments: { ...fallback.assignments } };
  }
  const raw = value as Record<string, unknown>;
  const definitions: TagDefinition[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.definitions)) {
    for (const item of raw.definitions) {
      if (definitions.length >= MAX_TAGS) break;
      if (typeof item !== "object" || item === null) continue;
      const row = item as Record<string, unknown>;
      const id = typeof row.id === "string" ? row.id.trim() : "";
      const name = typeof row.name === "string" ? row.name.trim() : "";
      const color = typeof row.color === "string" && /^#[0-9a-fA-F]{6}$/.test(row.color) ? row.color.toLowerCase() : "";
      if (!id || !name || !color || seen.has(id)) continue;
      seen.add(id);
      definitions.push({ id, name: name.slice(0, 24), color });
    }
  }
  const knownIds = new Set(definitions.map((tag) => tag.id));
  const assignments: Record<string, string[]> = {};
  let count = 0;
  if (typeof raw.assignments === "object" && raw.assignments !== null) {
    for (const [key, value] of Object.entries(raw.assignments as Record<string, unknown>)) {
      if (count >= MAX_ASSIGNMENTS) break;
      if (!Array.isArray(value)) continue;
      const ids = [...new Set(value.filter((item): item is string => typeof item === "string" && knownIds.has(item)))];
      if (ids.length === 0) continue;
      assignments[key] = ids;
      count += 1;
    }
  }
  return { definitions, assignments };
}

const DEFAULT_OUTER_LAYOUT: PanelLayout = { sidebar: 22, content: 78 };
const DEFAULT_PREVIEW_LAYOUT: PanelLayout = { files: 70, preview: 30 };

function defaultConfig(): AppConfig {
  return {
    workspaces: [],
    activePath: "",
    settings: { searchMode: "wildcard", mode: "system", accent: "default", windowOpacity: 1 },
    ai: {
      apiKey: "",
      baseUrl: "https://api.openai.com/v1",
      model: "",
      maxToolSteps: DEFAULT_TOOL_STEPS,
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
    },
    tags: { definitions: [], assignments: {} },
    layout: { outer: { ...DEFAULT_OUTER_LAYOUT }, preview: { ...DEFAULT_PREVIEW_LAYOUT } },
  };
}

/**
 * 配置目录：
 * - 开发态 = 项目根 ./config（便于手动改）
 * - 便携版 = 便携 exe 所在目录 ./config（electron-builder 注入 PORTABLE_EXECUTABLE_DIR）
 * - 安装版 = exe 同目录 ./config；不可写时退回 userData/config
 */
let cachedConfigRoot: string | null = null;

function configRoot() {
  if (cachedConfigRoot) return cachedConfigRoot;
  const candidates: string[] = [];
  if (process.env.PORTABLE_EXECUTABLE_DIR) candidates.push(process.env.PORTABLE_EXECUTABLE_DIR);
  if (app.isPackaged) candidates.push(path.dirname(process.execPath));
  candidates.push(app.getAppPath());

  for (const base of candidates) {
    const dir = path.join(base, "config");
    try {
      mkdirSync(dir, { recursive: true });
      accessSync(dir, fsConstants.W_OK);
      cachedConfigRoot = dir;
      return dir;
    } catch {
      // 换下一个候选目录
    }
  }
  cachedConfigRoot = path.join(app.getPath("userData"), "config");
  return cachedConfigRoot;
}

function configFilePath() {
  return path.join(configRoot(), "jallfinder.yaml");
}

function sanitizeWorkspaces(value: unknown): Workspace[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: Workspace[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const { name, path: workspacePath } = item as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim() || typeof workspacePath !== "string" || !workspacePath.trim()) continue;
    if (seen.has(workspacePath)) continue;
    seen.add(workspacePath);
    result.push({ name, path: workspacePath });
  }
  return result;
}

/** 旧版单一 theme 字段 → (mode, accent) */
function legacyTheme(theme: unknown): { mode: ThemeMode; accent: AccentId } | null {
  if (theme === "light") return { mode: "light", accent: "default" };
  if (theme === "dark") return { mode: "dark", accent: "default" };
  if (theme === "midnight" || theme === "forest" || theme === "amber" || theme === "violet" || theme === "magenta") {
    return { mode: "dark", accent: theme };
  }
  return null;
}

function sanitizeSettings(value: unknown, fallback: AppSettings): AppSettings {
  if (typeof value !== "object" || value === null) return { ...fallback };
  const raw = value as Record<string, unknown>;
  // 兼容旧配置 useRegexSearch 布尔开关：true → regex，false → wildcard
  const legacyMode = raw.useRegexSearch === true ? "regex" : "wildcard";
  const migrated = legacyTheme(raw.theme);
  const searchMode = raw.searchMode === "wildcard" || raw.searchMode === "regex" || raw.searchMode === "advanced"
    ? raw.searchMode
    : raw.useRegexSearch !== undefined ? legacyMode : fallback.searchMode;
  return {
    searchMode,
    mode: MODE_IDS.find((id) => id === raw.mode) ?? migrated?.mode ?? fallback.mode,
    accent: ACCENT_IDS.find((id) => id === raw.accent) ?? migrated?.accent ?? fallback.accent,
    windowOpacity: sanitizeOpacity(raw.windowOpacity, fallback.windowOpacity),
  };
}

function sanitizeLayout(value: unknown, fallback: PanelLayout): PanelLayout {
  if (typeof value !== "object" || value === null) return { ...fallback };
  const raw = value as Record<string, unknown>;
  const panelIds = Object.keys(fallback);
  const sizes = panelIds.map((panelId) => raw[panelId]);
  if (sizes.some((size) => typeof size !== "number" || !Number.isFinite(size) || size <= 0)) return { ...fallback };
  const total = (sizes as number[]).reduce((sum, size) => sum + size, 0);
  if (Math.abs(total - 100) > 1) return { ...fallback };
  return Object.fromEntries(panelIds.map((panelId, index) => [panelId, sizes[index] as number]));
}

const REASONING_LEVEL_VALUES: ReasoningLevel[] = ["off", "minimal", "low", "medium", "high", "max"];
const MAX_REASONING_ROWS = 12;

/** 工具调用上限：默认 40 步，可设 1–500 */
const DEFAULT_TOOL_STEPS = 40;
const MIN_TOOL_STEPS = 1;
const MAX_TOOL_STEPS = 500;

function sanitizeToolSteps(value: unknown, fallback: number): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(MAX_TOOL_STEPS, Math.max(MIN_TOOL_STEPS, Math.round(numeric)));
}

function sanitizeReasoning(value: unknown, fallback: ReasoningSettings): ReasoningSettings {
  if (typeof value !== "object" || value === null) {
    return {
      enabled: fallback.enabled,
      levels: fallback.levels.map((row) => ({ ...row })),
      selectedLevel: fallback.selectedLevel,
    };
  }
  const raw = value as Record<string, unknown>;
  const enabled = typeof raw.enabled === "boolean" ? raw.enabled : fallback.enabled;
  if (!Array.isArray(raw.levels)) {
    const selectedLevel = typeof raw.selectedLevel === "string" ? raw.selectedLevel : fallback.selectedLevel;
    return {
      enabled,
      levels: fallback.levels.map((row) => ({ ...row })),
      selectedLevel: fallback.levels.some((row) => row.level === selectedLevel) ? selectedLevel : fallback.selectedLevel,
    };
  }
  const seen = new Set<string>();
  const levels: ReasoningRow[] = [];
  for (const item of raw.levels) {
    if (levels.length >= MAX_REASONING_ROWS) break;
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    const level = REASONING_LEVEL_VALUES.find((candidate) => candidate === row.level);
    if (!level || seen.has(level)) continue;
    seen.add(level);
    levels.push({ level, value: typeof row.value === "string" ? row.value.trim() : "" });
  }
  // 选中档位必须仍然存在，否则清空由 UI 回退到第一档
  const requested = typeof raw.selectedLevel === "string" ? raw.selectedLevel : fallback.selectedLevel;
  const selectedLevel = levels.some((row) => row.level === requested) ? requested : "";
  return { enabled, levels, selectedLevel };
}

function sanitizeAi(value: unknown, fallback: AiSettings): AiSettings {
  if (typeof value !== "object" || value === null) {
    return { ...fallback, reasoning: sanitizeReasoning(undefined, fallback.reasoning) };
  }
  const raw = value as Record<string, unknown>;
  return {
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey.trim() : fallback.apiKey,
    baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : fallback.baseUrl,
    model: typeof raw.model === "string" ? raw.model.trim() : fallback.model,
    maxToolSteps: sanitizeToolSteps(raw.maxToolSteps, fallback.maxToolSteps),
    reasoning: sanitizeReasoning(raw.reasoning, fallback.reasoning),
  };
}

function sanitizeConfig(raw: unknown): AppConfig {
  const defaults = defaultConfig();
  if (typeof raw !== "object" || raw === null) return defaults;
  const value = raw as Record<string, unknown>;
  const layout = (typeof value.layout === "object" && value.layout !== null ? value.layout : {}) as Record<string, unknown>;
  return {
    workspaces: sanitizeWorkspaces(value.workspaces),
    activePath: typeof value.activePath === "string" ? value.activePath : "",
    settings: sanitizeSettings(value.settings, defaults.settings),
    ai: sanitizeAi(value.ai, defaults.ai),
    tags: sanitizeTags(value.tags, defaults.tags),
    layout: {
      outer: sanitizeLayout(layout.outer, DEFAULT_OUTER_LAYOUT),
      preview: sanitizeLayout(layout.preview, DEFAULT_PREVIEW_LAYOUT),
    },
  };
}

function mergePatch(current: AppConfig, patch: unknown): AppConfig {
  if (typeof patch !== "object" || patch === null) return current;
  const value = patch as Record<string, unknown>;
  const next: AppConfig = { ...current, layout: { ...current.layout } };
  if ("workspaces" in value) next.workspaces = sanitizeWorkspaces(value.workspaces);
  if ("activePath" in value) next.activePath = typeof value.activePath === "string" ? value.activePath : "";
  if ("settings" in value) next.settings = sanitizeSettings(value.settings, current.settings);
  if ("ai" in value && typeof value.ai === "object" && value.ai !== null) {
    next.ai = sanitizeAi({ ...current.ai, ...(value.ai as Record<string, unknown>) }, current.ai);
  }
  if ("tags" in value) next.tags = sanitizeTags(value.tags, current.tags);
  if ("layout" in value && typeof value.layout === "object" && value.layout !== null) {
    const layout = value.layout as Record<string, unknown>;
    if ("outer" in layout) next.layout.outer = sanitizeLayout(layout.outer, current.layout.outer);
    if ("preview" in layout) next.layout.preview = sanitizeLayout(layout.preview, current.layout.preview);
  }
  return next;
}

let current: AppConfig | null = null;
let writeTimer: NodeJS.Timeout | null = null;
let pendingWrite = false;

async function readFileWithRetry(file: string): Promise<string> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await fs.readFile(file, "utf8");
    } catch (error) {
      lastError = error;
      // 只对「暂时打不开」重试；文件确实不存在则直接抛出交给上层处理
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw error;
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  }
  throw lastError;
}

/** 旧版本（Afine 时期）的配置文件名，首次启动自动改名迁移 */
const LEGACY_CONFIG_FILE = "afine.yaml";

async function adoptLegacyConfigFile(file: string): Promise<boolean> {
  const legacy = path.join(path.dirname(file), LEGACY_CONFIG_FILE);
  try {
    await fs.rename(legacy, file);
    return true;
  } catch {
    return false;
  }
}

async function loadFromDisk(): Promise<AppConfig> {
  const file = configFilePath();
  let raw: string;
  try {
    raw = await readFileWithRetry(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // 只有「从未保存过配置」才回退默认值。
    // 文件存在却读不到（被占用 / 权限）时抛错：宁可本次不写盘，也不能用默认值覆盖真实配置。
    if (code !== "ENOENT") throw error;
    if (!(await adoptLegacyConfigFile(file))) return defaultConfig();
    raw = await fs.readFile(file, "utf8");
  }
  try {
    return sanitizeConfig(parse(raw));
  } catch {
    // 写坏的 YAML：备份原文件后回退默认值
    try {
      await fs.rename(file, `${file}.corrupt`);
    } catch {
      // 备份失败不阻塞回退
    }
    return defaultConfig();
  }
}

async function writeToDisk(config: AppConfig) {
  const file = configFilePath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const content = `# JallFinder 配置（自动保存，可手动编辑；写坏会自动回退默认值并备份为 .corrupt）\n${stringify(config)}`;
  const temporary = `${file}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  await fs.rename(temporary, file);
}

function scheduleWrite() {
  pendingWrite = true;
  if (writeTimer) clearTimeout(writeTimer);
  // 拖动分隔条等高频变更合并落盘
  writeTimer = setTimeout(() => {
    writeTimer = null;
    void flushWrite();
  }, 300);
}

async function flushWrite() {
  if (!pendingWrite || !current) return;
  pendingWrite = false;
  try {
    await writeToDisk(current);
  } catch {
    // 写入失败（文件被占用等）：保留待写标记，下次变更或退出时重试，不崩溃不刷日志
    pendingWrite = true;
  }
}

function flushWriteSync() {
  if (!pendingWrite || !current) return;
  pendingWrite = false;
  try {
    const file = configFilePath();
    mkdirSync(path.dirname(file), { recursive: true });
    const content = `# JallFinder 配置（自动保存，可手动编辑；写坏会自动回退默认值并备份为 .corrupt）\n${stringify(current)}`;
    writeFileSync(`${file}.tmp`, content, "utf8");
    renameSync(`${file}.tmp`, file);
  } catch {
    // 退出前写入失败静默放弃，不阻塞退出
  }
}

/** 广播给所有窗口的 AI 公开状态（不含 API Key） */
export function aiStatusOf(config: AppConfig) {
  return {
    configured: Boolean(config.ai.apiKey && config.ai.baseUrl && config.ai.model),
    model: config.ai.model,
    reasoning: config.ai.reasoning,
  };
}

function broadcastAiChanged() {
  if (!current) return;
  const payload = aiStatusOf(current);
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("ai:changed", payload);
  }
}

export async function getConfig(): Promise<AppConfig> {
  if (!current) current = await loadFromDisk();
  return current;
}

export async function updateConfig(patch: unknown): Promise<AppConfig> {
  const patchHasAi = typeof patch === "object" && patch !== null && "ai" in patch;
  current = mergePatch(current ?? await loadFromDisk(), patch);
  scheduleWrite();
  // AI 配置变更需要通知渲染层刷新「是否已配置」状态
  if (patchHasAi) broadcastAiChanged();
  return current;
}

export function registerConfigIpc() {
  ipcMain.handle("config:get", () => getConfig());
  ipcMain.handle("config:set", (_event, patch: unknown) => updateConfig(patch));
  app.on("before-quit", () => {
    if (writeTimer) clearTimeout(writeTimer);
    flushWriteSync();
  });
}
