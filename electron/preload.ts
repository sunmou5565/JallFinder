import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";

interface AppSettingsShape {
  searchMode: "wildcard" | "regex" | "advanced";
  mode: "system" | "dark" | "light";
  accent: "default" | "midnight" | "forest" | "amber" | "violet" | "magenta";
  windowOpacity: number;
}

interface TextPreviewResult {
  content: string;
  truncated: boolean;
  totalBytes: number;
}

interface WorkspaceSearchResult {
  entries: WorkspaceEntry[];
  truncated: boolean;
}

contextBridge.exposeInMainWorld("workspaceApi", {
  getConfig: (): Promise<AppConfigShape> => ipcRenderer.invoke("config:get"),
  setConfig: (patch: unknown): Promise<AppConfigShape> => ipcRenderer.invoke("config:set", patch),
  loadTags: (workspaceRoot: string): Promise<TagsShape> => ipcRenderer.invoke("tags:load", workspaceRoot),
  saveTags: (workspaceRoot: string, tags: unknown): Promise<TagsShape> => ipcRenderer.invoke("tags:save", workspaceRoot, tags),
  aiStatus: (): Promise<AiStatusShape> => ipcRenderer.invoke("ai:status"),
  chatWithAi: (messages: ChatMessageShape[], reasoningLevel?: string): Promise<AiChatResultShape> =>
    ipcRenderer.invoke("ai:chat", messages, reasoningLevel),
  respondApproval: (id: string, allowed: boolean): Promise<void> =>
    ipcRenderer.invoke("ai:approval-response", id, allowed),
  onApprovalRequest: (listener: (request: ApprovalRequestShape) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, value: ApprovalRequestShape) => listener(value);
    ipcRenderer.on("ai:approval-request", handler);
    return () => { ipcRenderer.removeListener("ai:approval-request", handler); };
  },
  onToolEvent: (listener: (event: ToolEventShape) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, value: ToolEventShape) => listener(value);
    ipcRenderer.on("ai:tool-event", handler);
    return () => { ipcRenderer.removeListener("ai:tool-event", handler); };
  },
  /** AI 改动了磁盘：刷新当前目录 / 标签 */
  onWorkspaceChanged: (listener: (event: WorkspaceChangedShape) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, value: WorkspaceChangedShape) => listener(value);
    ipcRenderer.on("workspace:changed", handler);
    return () => { ipcRenderer.removeListener("workspace:changed", handler); };
  },
  onAiChanged: (listener: (status: AiStatusShape) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, value: AiStatusShape) => listener(value);
    ipcRenderer.on("ai:changed", handler);
    return () => { ipcRenderer.removeListener("ai:changed", handler); };
  },
  pickWorkspace: (): Promise<string | null> => ipcRenderer.invoke("workspace:pick"),
  readDirectory: (directoryPath: string): Promise<WorkspaceEntry[]> =>
    ipcRenderer.invoke("workspace:read-directory", directoryPath),
  searchWorkspace: (rootPath: string, query: string, mode: "wildcard" | "regex" | "advanced"): Promise<WorkspaceSearchResult> =>
    ipcRenderer.invoke("workspace:search", rootPath, query, mode),
  getThumbnail: (filePath: string): Promise<string | null> =>
    ipcRenderer.invoke("workspace:get-thumbnail", filePath),
  readTextFile: (filePath: string): Promise<TextPreviewResult> =>
    ipcRenderer.invoke("workspace:read-text-file", filePath),
  readSheet: (filePath: string): Promise<SheetPreviewShape> =>
    ipcRenderer.invoke("workspace:read-sheet", filePath),
  getMediaUrl: (filePath: string): Promise<string> =>
    ipcRenderer.invoke("workspace:get-media-url", filePath),
  mediaInfo: (filePath: string): Promise<MediaInfoShape | null> =>
    ipcRenderer.invoke("workspace:media-info", filePath),
  readDocxFile: (filePath: string): Promise<Uint8Array> =>
    ipcRenderer.invoke("workspace:read-docx", filePath),
  openDefault: (filePath: string): Promise<{ ok: boolean; message?: string }> =>
    ipcRenderer.invoke("workspace:open-default", filePath),
  openWith: (filePath: string): Promise<void> => ipcRenderer.invoke("workspace:open-with", filePath),
  reveal: (filePath: string): Promise<{ ok: boolean; message?: string }> =>
    ipcRenderer.invoke("workspace:reveal", filePath),
  trashPath: (filePath: string): Promise<void> => ipcRenderer.invoke("workspace:trash", filePath),
  trashPaths: (filePaths: string[]): Promise<void> => ipcRenderer.invoke("workspace:trash-many", filePaths),
  createEntry: (directoryPath: string, name: string, entryKind: "file" | "directory"): Promise<void> =>
    ipcRenderer.invoke("workspace:create-entry", directoryPath, name, entryKind),
  renameEntry: (entryPath: string, name: string): Promise<string> =>
    ipcRenderer.invoke("workspace:rename-entry", entryPath, name),
  transferEntries: (sourcePaths: string[], targetDirectory: string, operation: "copy" | "cut"): Promise<void> =>
    ipcRenderer.invoke("workspace:transfer-entries", sourcePaths, targetDirectory, operation),
  /** 从系统拖进来时取文件的绝对路径（Electron 已经移除 File.path） */
  getDroppedPaths: (files: File[]): string[] => files
    .map((file) => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return "";
      }
    })
    .filter((value) => Boolean(value)),
  minimize: (): Promise<void> => ipcRenderer.invoke("window:minimize"),
  toggleMaximize: (): Promise<boolean> => ipcRenderer.invoke("window:toggle-maximize"),
  isMaximized: (): Promise<boolean> => ipcRenderer.invoke("window:is-maximized"),
  onMaximizedChanged: (listener: (maximized: boolean) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, value: boolean) => listener(value);
    ipcRenderer.on("window:maximized-changed", handler);
    return () => { ipcRenderer.removeListener("window:maximized-changed", handler); };
  },
  startWindowDrag: (): Promise<boolean> => ipcRenderer.invoke("window:drag-start"),
  moveWindowBy: (dx: number, dy: number): Promise<void> => ipcRenderer.invoke("window:drag-move", dx, dy),
  endWindowDrag: (): Promise<void> => ipcRenderer.invoke("window:drag-end"),
  close: (): Promise<void> => ipcRenderer.invoke("window:close"),
  openSettings: (): Promise<void> => ipcRenderer.invoke("settings:open"),
  onSettingsChanged: (listener: (settings: AppSettingsShape) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, value: AppSettingsShape) => listener(value);
    ipcRenderer.on("settings:changed", handler);
    return () => { ipcRenderer.removeListener("settings:changed", handler); };
  },
});

interface WorkspaceEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number | null;
  modifiedAt: string;
  extension: string;
  fileId?: string;
}

interface MediaInfoShape {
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
  video?: { codec: string; codecName: string; width?: number; height?: number; fps?: number } | null;
  audio?: { codec: string; codecName: string; channels?: number; sampleRate?: number } | null;
}

interface AppConfigShape {
  workspaces: { name: string; path: string }[];
  activePath: string;
  settings: AppSettingsShape;
  ai: AiSettingsShape;
  tags: TagsShape;
  layout: { outer: Record<string, number>; preview: Record<string, number> };
}

interface TagsShape {
  definitions: { id: string; name: string; color: string }[];
  assignments: Record<string, string[]>;
}

interface AiSettingsShape {
  apiKey: string;
  baseUrl: string;
  model: string;
  maxToolSteps: number;
  reasoning: ReasoningShape;
}

interface ReasoningShape {
  enabled: boolean;
  levels: { level: string; value: string }[];
  selectedLevel: string;
}

interface AiStatusShape {
  configured: boolean;
  model: string;
  reasoning: ReasoningShape;
}

interface ChatMessageShape {
  role: "system" | "user" | "assistant";
  content: string;
  attachments?: string[];
}

interface AiChatResultShape {
  content: string;
  tokensPerSecond: number;
  completionTokens: number;
  elapsedMs: number;
}

interface ApprovalRequestShape {
  id: string;
  paths: string[];
  actionLabel: string;
  items?: { path: string; isDirectory: boolean; children?: number }[];
}

interface WorkspaceChangedShape {
  kind: "files" | "tags";
  paths: string[];
}

interface SheetPreviewShape {
  sheets: { name: string; rows: string[][] }[];
  truncated: boolean;
}

interface ToolEventShape {
  id: string;
  name: string;
  phase: "start" | "end";
  target: string;
  ok?: boolean;
  error?: string;
}
