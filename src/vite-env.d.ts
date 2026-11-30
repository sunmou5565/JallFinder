/// <reference types="vite/client" />

import type {
  AiSettings,
  AiStatus,
  AppConfig,
  AppConfigPatch,
  AppSettings,
  ChatMessage,
  TagsState,
  TextPreviewResult,
  WorkspaceEntry,
  WorkspaceSearchResult,
} from "./shared/types";

/** 主进程发起的破坏性操作审批请求 */
export interface ApprovalRequest {
  id: string;
  paths: string[];
  /** 操作类型描述，如「永久删除」「移入回收站」「覆盖写入」 */
  actionLabel: string;
  /** 每个目标的形态（目录还会带子项数量，用来标记空目录） */
  items?: { path: string; isDirectory: boolean; children?: number }[];
}

/** 工具调用过程事件（对话内展示） */
export interface ToolEvent {
  id: string;
  name: string;
  phase: "start" | "end";
  target: string;
  ok?: boolean;
  error?: string;
}

declare global {
  interface Window {
    workspaceApi: {
      getConfig: () => Promise<AppConfig>;
      setConfig: (patch: AppConfigPatch) => Promise<AppConfig>;
      loadTags: (workspaceRoot: string) => Promise<TagsState>;
      saveTags: (workspaceRoot: string, tags: TagsState) => Promise<TagsState>;
      aiStatus: () => Promise<AiStatus>;
      chatWithAi: (messages: ChatMessage[], reasoningLevel?: string) => Promise<import("./shared/types").AiChatResult>;
      respondApproval: (id: string, allowed: boolean) => Promise<void>;
      onApprovalRequest: (listener: (request: ApprovalRequest) => void) => () => void;
      onToolEvent: (listener: (event: ToolEvent) => void) => () => void;
      onWorkspaceChanged: (listener: (event: import("./shared/types").WorkspaceChanged) => void) => () => void;
      onAiChanged: (listener: (status: AiStatus) => void) => () => void;
      pickWorkspace: () => Promise<string | null>;
      readDirectory: (directoryPath: string) => Promise<WorkspaceEntry[]>;
      searchWorkspace: (rootPath: string, query: string, mode: import("./shared/types").SearchMode) => Promise<WorkspaceSearchResult>;
      getThumbnail: (filePath: string) => Promise<string | null>;
      readTextFile: (filePath: string) => Promise<TextPreviewResult>;
      readSheet: (filePath: string) => Promise<import("./shared/types").SheetPreview>;
      getMediaUrl: (filePath: string) => Promise<string>;
      mediaInfo: (filePath: string) => Promise<import("./shared/types").MediaInfo | null>;
      readDocxFile: (filePath: string) => Promise<Uint8Array>;
      openDefault: (filePath: string) => Promise<{ ok: boolean; message?: string }>;
      openWith: (filePath: string) => Promise<void>;
      reveal: (filePath: string) => Promise<{ ok: boolean; message?: string }>;
      trashPath: (filePath: string) => Promise<void>;
      trashPaths: (filePaths: string[]) => Promise<void>;
      createEntry: (directoryPath: string, name: string, entryKind: "file" | "directory") => Promise<void>;
      renameEntry: (entryPath: string, name: string) => Promise<string>;
      transferEntries: (sourcePaths: string[], targetDirectory: string, operation: "copy" | "cut") => Promise<void>;
      getDroppedPaths: (files: File[]) => string[];
      minimize: () => Promise<void>;
      toggleMaximize: () => Promise<boolean>;
      isMaximized: () => Promise<boolean>;
      onMaximizedChanged: (listener: (maximized: boolean) => void) => () => void;
      startWindowDrag: () => Promise<boolean>;
      moveWindowBy: (dx: number, dy: number) => Promise<void>;
      endWindowDrag: () => Promise<void>;
      close: () => Promise<void>;
      openSettings: () => Promise<void>;
      onSettingsChanged: (listener: (settings: AppSettings) => void) => () => void;
    };
    settingsApi: {
      close: () => Promise<void>;
      getConfig: () => Promise<AppConfig>;
      updateConfig: (patch: AppConfigPatch) => Promise<AppConfig>;
      notifyChanged: (settings: AppSettings) => void;
    };
  }
}

export {};
