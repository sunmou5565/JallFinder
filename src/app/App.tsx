import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Button, Card, Input, Spinner } from "@heroui/react";
import {
  ArrowLeft,
  ChevronRight,
  Folder,
  FolderOpen,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Square,
  X,
} from "lucide-react";
import type { Key } from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import type { AppConfigPatch, AppSettings, PanelLayout, TagsState, TextPreviewResult, Workspace, WorkspaceChanged, WorkspaceEntry, WorkspaceSearchResult } from "../shared/types";
import { DEFAULT_SETTINGS, DEFAULT_TAGS, languageByExtension } from "../shared/constants";
import { isPathInside, isValidEntryName, leafName, parentPath, workspaceRelativeKey } from "../shared/paths";
import { formatByteSize } from "../shared/format";
import { fileKind, formatDuration, getMediaInfo, isMediaKind } from "../shared/media";
import { applyThemeToDocument, resolveAppearance } from "../shared/theme";
import { ActionDialog, type ActionDialogRequest } from "../features/dialogs/ActionDialog";
import { TagDialog } from "../features/tags/TagDialog";
import { AiChatPanel } from "../features/ai/AiChatPanel";
import { FileContextMenus } from "../features/file-browser/ContextMenus";
import { FileGrid } from "../features/file-browser/FileGrid";
import { useKeyboardShortcuts } from "../features/file-browser/useKeyboardShortcuts";
import type { ContextMenuTarget } from "../features/file-browser/contextMenuTypes";
import { EntryDetailsPanel } from "../features/file-browser/EntryDetailsPanel";
import { PreviewPanel } from "../features/preview/PreviewPanel";
import { MediaPreviewPanel } from "../features/preview/MediaPreviewPanel";
import { SpreadsheetPreview } from "../features/preview/SpreadsheetPreview";
import { getMediaPreviewKind } from "../features/preview/mediaTypes";
import { canAcceptDrop, hasExternalFiles, readDragPaths, resolveDropOperation } from "../features/file-browser/dragPaths";
import { SettingsPanel } from "../features/settings/SettingsPanel";
import { WorkspaceSidebar, type SidebarView } from "../features/workspaces/WorkspaceSidebar";
import { ContextMenu } from "../shared/components/ContextMenu";
import { ui } from "./ui";

type PendingTransfer = { paths: string[]; operation: "copy" | "cut" };
type SidePanelMode = "preview" | "details";

export default function App() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [settings, setSettings] = useState<AppSettings>({ ...DEFAULT_SETTINGS });
  const [outerLayout, setOuterLayout] = useState<PanelLayout>({ sidebar: 22, content: 78 });
  const [previewLayout, setPreviewLayout] = useState<PanelLayout>({ files: 70, preview: 30 });
  const [activePath, setActivePath] = useState("");
  const [isConfigLoaded, setIsConfigLoaded] = useState(false);
  const [entries, setEntries] = useState<WorkspaceEntry[]>([]);
  const [filter, setFilter] = useState("");
  const [searchResult, setSearchResult] = useState<WorkspaceSearchResult | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [isSearchSyntaxError, setIsSearchSyntaxError] = useState(false);
  const [searchVersion, setSearchVersion] = useState(0);
  const [treeVersion, setTreeVersion] = useState(0);
  const [selectedPath, setSelectedPath] = useState("");
  // 键盘焦点项：文件夹也会参与（选中文件夹不预览，但仍可用方向键/ F2 / Enter 操作）
  const [focusedPath, setFocusedPath] = useState("");
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [sidePanelMode, setSidePanelMode] = useState<SidePanelMode>("preview");
  const [sidebarView, setSidebarView] = useState<SidebarView>("workspaces");
  const [tagsByWorkspace, setTagsByWorkspace] = useState<Record<string, TagsState>>({});
  const [tagTarget, setTagTarget] = useState<WorkspaceEntry | null>(null);
  const [isPreviewClosing, setIsPreviewClosing] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // 短暂的状态提示（复制路径之类的轻量反馈）
  const [notice, setNotice] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [textPreview, setTextPreview] = useState<TextPreviewResult | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [contextMenu, setContextMenu] = useState<ContextMenuTarget | null>(null);
  const [fileClipboard, setFileClipboard] = useState<PendingTransfer | null>(null);
  const [systemPrefersDark, setSystemPrefersDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  const [actionDialog, setActionDialog] = useState<ActionDialogRequest | null>(null);
  const [dialogError, setDialogError] = useState("");
  const [isActionPending, setIsActionPending] = useState(false);
  // 窗口是否处于「铺满工作区」状态（无边框窗口不会原生最大化，状态由主进程判定后广播）
  const [isMaximized, setIsMaximized] = useState(false);
  // 手动拖拽还原进行中：这期间标题栏保持非拖拽区，避免和系统拖拽打架
  const [isDraggingWindow, setIsDraggingWindow] = useState(false);
  const directoryCache = useRef(new Map<string, WorkspaceEntry[]>());
  const selectionAnchorPath = useRef("");
  const previewCloseTimer = useRef<number | null>(null);
  const previewPanelRef = usePanelRef();
  const gridScrollRef = useRef<HTMLDivElement | null>(null);
  const activePathRef = useRef("");
  // 每个目录记住滚动位置：返回上级 / 来回切换时不丢浏览进度
  const scrollMemory = useRef(new Map<string, number>());
  const pendingScrollRestore = useRef<string | null>(null);
  

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemPrefersDark(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const appearance = resolveAppearance(settings.mode, settings.accent, systemPrefersDark);
  const isDarkTheme = appearance.mode === "dark";

  useEffect(() => {
    applyThemeToDocument(appearance);
  }, [appearance.mode, appearance.accent]);

  // 独立设置窗口的变更通过主进程广播回来，主窗实时跟随
  useEffect(() => window.workspaceApi.onSettingsChanged(setSettings), []);

  // 窗口最大化状态：启动时同步一次，之后由主进程广播（按钮 / 拖拽 / 双击都会触发）
  useEffect(() => {
    void window.workspaceApi.isMaximized().then(setIsMaximized).catch(() => {});
    return window.workspaceApi.onMaximizedChanged(setIsMaximized);
  }, []);

  // 铺满状态下标题栏不再是系统拖拽区，改由这里接管：移动超过 4px 才真正开始拖，避免单击就还原。
  // 位移用屏幕坐标（client 坐标会随窗口移动而失真）。
  const beginTitlebarDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !isMaximized) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let baseX = 0;
    let baseY = 0;
    let dragging = false;

    const onMove = (moveEvent: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 4) return;
        dragging = true;
        baseX = moveEvent.screenX;
        baseY = moveEvent.screenY;
        setIsDraggingWindow(true);
        void window.workspaceApi.startWindowDrag();
        return;
      }
      void window.workspaceApi.moveWindowBy(moveEvent.screenX - baseX, moveEvent.screenY - baseY);
    };

    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      if (!dragging) return;
      setIsDraggingWindow(false);
      void window.workspaceApi.endWindowDrag();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  // 启动：从主进程 YAML 配置（./config/jallfinder.yaml）恢复状态
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const config = await window.workspaceApi.getConfig();
        if (cancelled) return;
        setWorkspaces(config.workspaces);
        setSettings(config.settings);
        setOuterLayout(config.layout.outer);
        setPreviewLayout(config.layout.preview);
        setActivePath(config.activePath);
        setIsConfigLoaded(true);
      } catch (cause) {
        // 读不到配置时保持默认值可用，但**不要**把默认值写回去（否则会覆盖真实配置）
        if (!cancelled) {
          setError(`读取配置失败，本次改动不会被自动保存：${cause instanceof Error ? cause.message : "未知原因"}`);
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // 写配置去重：内容没变就不落盘，避免无意义的文件写入（也避免触发外部监听）
  const savedConfig = useRef<Record<string, string>>({});
  const persistConfig = (key: string, patch: AppConfigPatch) => {
    const serialized = JSON.stringify(patch);
    if (savedConfig.current[key] === serialized) return;
    savedConfig.current[key] = serialized;
    void window.workspaceApi.setConfig(patch).catch(() => {
      // 写盘失败（文件被占用等）不打断交互；清掉去重标记，下次变更再试
      delete savedConfig.current[key];
    });
  };

  useEffect(() => {
    if (isConfigLoaded) persistConfig("workspaces", { workspaces });
  }, [workspaces, isConfigLoaded]);

  useEffect(() => {
    if (isConfigLoaded) persistConfig("settings", { settings });
  }, [settings, isConfigLoaded]);

  useEffect(() => {
    if (isConfigLoaded) persistConfig("activePath", { activePath });
  }, [activePath, isConfigLoaded]);

  // 标签按工作区存放在 <工作区根>/.af/tags.yaml
  useEffect(() => {
    if (!isConfigLoaded) return;
    let cancelled = false;
    void Promise.all(workspaces.map(async (workspace) => {
      const tags = await window.workspaceApi.loadTags(workspace.path).catch(() => DEFAULT_TAGS);
      return [workspace.path, tags] as const;
    })).then((pairs) => {
      if (cancelled) return;
      setTagsByWorkspace((current) => {
        const next = { ...current };
        for (const [root, tags] of pairs) next[root] = tags;
        return next;
      });
    });
    return () => { cancelled = true; };
  }, [workspaces, isConfigLoaded]);

  const readDirectory = useCallback(async (directoryPath: string, refresh = false) => {
    const cached = directoryCache.current.get(directoryPath);
    if (cached && !refresh) return cached;
    const result = await window.workspaceApi.readDirectory(directoryPath);
    directoryCache.current.set(directoryPath, result);
    return result;
  }, []);

  const navigateTo = useCallback(
    async (directoryPath: string) => {
      if (previewCloseTimer.current !== null) {
        window.clearTimeout(previewCloseTimer.current);
        previewCloseTimer.current = null;
      }
      setContextMenu(null);
      setIsPreviewClosing(false);
      if (activePathRef.current && gridScrollRef.current) {
        scrollMemory.current.set(activePathRef.current, gridScrollRef.current.scrollTop);
      }
      pendingScrollRestore.current = directoryPath;
      setActivePath(directoryPath);
      setSelectedPath("");
      setFocusedPath("");
      setSelectedPaths([]);
      selectionAnchorPath.current = "";
      setSidePanelMode("preview");
      setIsLoading(true);
      setError("");
      try {
        setEntries(await readDirectory(directoryPath, true));
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "读取目录失败";
        setEntries([]);
        setError(message);
      } finally {
        setIsLoading(false);
      }
    },
    [readDirectory],
  );

  useEffect(() => {
    document.title = activePath ? `${leafName(activePath)} — JallFinder` : "JallFinder";
  }, [activePath]);

  useEffect(() => {
    activePathRef.current = activePath;
  }, [activePath]);

  // 目录内容就绪后（不是切目录的瞬间），把该目录上次的滚动位置还原回去
  useEffect(() => {
    if (isLoading) return;
    const target = pendingScrollRestore.current;
    if (!target || target !== activePath) return;
    pendingScrollRestore.current = null;
    const container = gridScrollRef.current;
    if (!container) return;
    const top = scrollMemory.current.get(target) ?? 0;
    const frame = window.requestAnimationFrame(() => {
      if (gridScrollRef.current === container) container.scrollTop = top;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [entries, activePath, isLoading]);

  useEffect(() => {
    if (!isConfigLoaded) return;
    const lastPathBelongsToWorkspace = workspaces.some((workspace) => isPathInside(workspace.path, activePath));
    if (activePath && lastPathBelongsToWorkspace) void navigateTo(activePath);
    else if (activePath) {
      setActivePath("");
      setEntries([]);
      setSelectedPath("");
      setFocusedPath("");
      setSelectedPaths([]);
    }
    // Restore the last directory only when its workspace is still in the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConfigLoaded]);

  const addWorkspace = async () => {
    setIsAdding(true);
    setError("");
    try {
      const selected = await window.workspaceApi.pickWorkspace();
      if (!selected) return;
      setWorkspaces((current) =>
        current.some((workspace) => workspace.path.toLowerCase() === selected.toLowerCase())
          ? current
          : [...current, { name: leafName(selected), path: selected }],
      );
      await navigateTo(selected);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法添加工作区");
    } finally {
      setIsAdding(false);
    }
  };

  const loadTreeEntries = useCallback(async (directoryPath: string) => {
    try {
      return await readDirectory(directoryPath);
    } catch {
      return [];
    }
  }, [readDirectory]);

  const activeWorkspace = workspaces
    .filter((workspace) => isPathInside(workspace.path, activePath))
    .sort((a, b) => b.path.length - a.path.length)[0];

  // 面包屑：工作区根 → 每一级子目录，均可点击跳转
  const breadcrumbs = useMemo(() => {
    if (!activeWorkspace || !activePath) return [];
    const root = activeWorkspace.path.replace(/[\\/]+$/, "");
    const separator = activePath.includes("\\") ? "\\" : "/";
    const relative = activePath.slice(root.length).replace(/^[\\/]+/, "");
    const parts = relative ? relative.split(/[\\/]+/).filter(Boolean) : [];
    const items: Array<{ label: string; path: string; isCurrent: boolean }> = [
      { label: activeWorkspace.name, path: root, isCurrent: parts.length === 0 },
    ];
    let accumulated = root;
    parts.forEach((part, index) => {
      accumulated = `${accumulated}${separator}${part}`;
      items.push({ label: part, path: accumulated, isCurrent: index === parts.length - 1 });
    });
    // 层级过深时折叠中间段，保留根 + 末两级
    if (items.length > 4) {
      return [items[0], { label: "…", path: "", isCurrent: false }, ...items.slice(-2)];
    }
    return items;
  }, [activeWorkspace, activePath]);
  const normalizedQuery = filter.trim();
  const isSearchActive = normalizedQuery.length > 0 && Boolean(activeWorkspace);

  useEffect(() => {
    if (!isSearchActive || !activeWorkspace) {
      setSearchResult(null);
      setIsSearching(false);
      setIsSearchSyntaxError(false);
      return;
    }

    let cancelled = false;
    setSearchResult(null);
    setIsSearching(true);
    setIsSearchSyntaxError(false);
    setError("");
    const timer = window.setTimeout(() => {
      void window.workspaceApi.searchWorkspace(activeWorkspace.path, normalizedQuery, settings.searchMode)
        .then((result) => {
          if (!cancelled) setSearchResult(result);
        })
        .catch((cause: unknown) => {
          if (!cancelled) {
            setSearchResult({ entries: [], truncated: false });
            const message = cause instanceof Error ? cause.message : "搜索工作区失败";
            if (settings.searchMode === "advanced" && message.includes("高级搜索")) {
              // 语法不完整或有误：只把输入框边框标红，不弹全局错误条
              setIsSearchSyntaxError(true);
            } else {
              setError(message);
            }
          }
        })
        .finally(() => {
          if (!cancelled) setIsSearching(false);
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeWorkspace?.path, isSearchActive, normalizedQuery, searchVersion, settings.searchMode]);

  const visibleEntries = useMemo(
    () => isSearchActive ? searchResult?.entries ?? [] : entries,
    [entries, isSearchActive, searchResult],
  );

  const selectedEntry = visibleEntries.find((entry) => entry.path === selectedPath) ?? null;
  const panelEntry = selectedEntry && (!selectedEntry.isDirectory || sidePanelMode === "details") ? selectedEntry : null;
  const hasSidePanel = Boolean(panelEntry);
  const mediaPreviewKind = getMediaPreviewKind(panelEntry);
  // 未知扩展名（.gitattributes / LICENSE / Makefile…）也先当文本试读：主进程按内容嗅探，
  // 真二进制会返回明确错误，这里不再靠扩展名白名单一刀切。
  const isTextCandidate = Boolean(panelEntry && !panelEntry.isDirectory && !mediaPreviewKind);
  const selectedLanguage = isTextCandidate && panelEntry
    ? languageByExtension[panelEntry.extension.toLowerCase()] ?? "plaintext"
    : null;
  useEffect(() => {
    if (!panelEntry || !selectedLanguage) {
      setTextPreview(null);
      setPreviewError("");
      setIsPreviewLoading(false);
      return;
    }

    let cancelled = false;
    setTextPreview(null);
    setPreviewError("");
    setIsPreviewLoading(true);
    void window.workspaceApi.readTextFile(panelEntry.path)
      .then((result) => {
        if (!cancelled) setTextPreview(result);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setPreviewError(cause instanceof Error ? cause.message : "读取文件失败");
      })
      .finally(() => {
        if (!cancelled) setIsPreviewLoading(false);
      });
    return () => { cancelled = true; };
  }, [panelEntry?.path, selectedLanguage]);

  useEffect(() => {
    const panel = previewPanelRef.current;
    if (!panel) return;
    if (hasSidePanel) {
      if (panel.isCollapsed()) panel.resize(`${previewLayout.preview}%`);
    } else if (!panel.isCollapsed()) {
      panel.collapse();
    }
  }, [hasSidePanel, previewLayout.preview, previewPanelRef]);

  const handleRefresh = () => {
    if (isSearchActive) setSearchVersion((version) => version + 1);
    else if (activePath) void navigateTo(activePath);
  };

  const removeWorkspace = (workspacePath: string) => {
    const remainingWorkspaces = workspaces.filter(
      (workspace) => !(isPathInside(workspacePath, workspace.path) && isPathInside(workspace.path, workspacePath)),
    );
    setWorkspaces(remainingWorkspaces);
    directoryCache.current.clear();
    setContextMenu(null);

    const activePathIsStillCovered = remainingWorkspaces.some((workspace) => isPathInside(workspace.path, activePath));
    if (isPathInside(workspacePath, activePath) && !activePathIsStillCovered) {
      setActivePath("");
      setEntries([]);
      setSelectedPath("");
      setFocusedPath("");
      setFilter("");
      setError("");
    }
  };

  const openContextMenu = (target: ContextMenuTarget["kind"], event: MouseEvent<HTMLElement>, entry?: WorkspaceEntry, workspacePath?: string) => {
    event.preventDefault();
    event.stopPropagation();
    const menuHeight = target === "entry" ? 320 : target === "background" ? 150 : 300;
    const position = {
      x: Math.max(4, Math.min(event.clientX, window.innerWidth - 184)),
      y: Math.max(4, Math.min(event.clientY, window.innerHeight - menuHeight)),
    };
    if (target === "workspace" && workspacePath) setContextMenu({ kind: target, path: workspacePath, ...position });
    else if (target === "entry" && entry) setContextMenu({ kind: target, entry, ...position });
    else setContextMenu({ kind: "background", ...position });
  };

  const handleContentContextMenu = (event: MouseEvent<HTMLElement>) => {
    const target = event.target;
    if (!activePath) return;
    if (target instanceof Element && target.closest("[data-entry-card], [data-preview-panel], input, button, [role='button']")) return;
    openContextMenu("background", event);
  };

  const cancelPreviewClose = () => {
    if (previewCloseTimer.current !== null) {
      window.clearTimeout(previewCloseTimer.current);
      previewCloseTimer.current = null;
    }
    setIsPreviewClosing(false);
  };

  const showEntryDetails = (entry: WorkspaceEntry) => {
    cancelPreviewClose();
    setSidePanelMode("details");
    setSelectedPath(entry.path);
  };

  const closePreview = (nextSelectionPath = "") => {
    if (!selectedPath) return;
    if (!hasSidePanel) {
      setSelectedPath(nextSelectionPath);
      setSidePanelMode("preview");
      return;
    }
    if (previewCloseTimer.current !== null) return;
    setIsPreviewClosing(true);
    previewCloseTimer.current = window.setTimeout(() => {
      setSelectedPath(nextSelectionPath);
      setSidePanelMode("preview");
      setIsPreviewClosing(false);
      previewCloseTimer.current = null;
    }, 220);
  };

  const selectEntry = (entry: WorkspaceEntry) => {
    if (entry.isDirectory) return;
    cancelPreviewClose();
    setSidePanelMode("preview");
    setSelectedPath(entry.path);
  };

  const selectCard = (
    entry: WorkspaceEntry,
    modifiers?: Pick<MouseEvent<HTMLElement>, "ctrlKey" | "metaKey" | "shiftKey">,
  ) => {
    const isAdditive = Boolean(modifiers?.ctrlKey || modifiers?.metaKey);
    if (modifiers?.shiftKey && selectionAnchorPath.current) {
      const anchorIndex = visibleEntries.findIndex((item) => item.path === selectionAnchorPath.current);
      const targetIndex = visibleEntries.findIndex((item) => item.path === entry.path);
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const start = Math.min(anchorIndex, targetIndex);
        const end = Math.max(anchorIndex, targetIndex);
        const range = visibleEntries.slice(start, end + 1).map((item) => item.path);
        setSelectedPaths((current) => isAdditive ? [...new Set([...current, ...range])] : range);
      } else {
        setSelectedPaths([entry.path]);
      }
    } else if (isAdditive) {
      setSelectedPaths((current) => current.includes(entry.path)
        ? current.filter((item) => item !== entry.path)
        : [...current, entry.path]);
      selectionAnchorPath.current = entry.path;
    } else {
      setSelectedPaths([entry.path]);
      selectionAnchorPath.current = entry.path;
    }
    setFocusedPath(entry.path);
    selectEntry(entry);
  };

  const selectedVisibleEntries = visibleEntries.filter((entry) => selectedPaths.includes(entry.path));

  // 多选时显示合计体积（文件夹不计入）
  const selectedTotalBytes = useMemo(
    () => selectedVisibleEntries.reduce((total, entry) => total + (entry.isDirectory || !entry.size ? 0 : entry.size), 0),
    [selectedVisibleEntries],
  );

  // 选中项里的音视频总时长（影视项目常用口径：「这堆素材一共多长」）
  const [selectionDuration, setSelectionDuration] = useState(0);
  const selectionKey = selectedPaths.join("|");
  useEffect(() => {
    let cancelled = false;
    const mediaEntries = selectedVisibleEntries.filter((entry) => !entry.isDirectory && isMediaKind(fileKind(entry.extension)));
    if (mediaEntries.length === 0) {
      setSelectionDuration(0);
      return;
    }
    void Promise.all(mediaEntries.map((entry) => getMediaInfo(entry.path))).then((infos) => {
      if (cancelled) return;
      setSelectionDuration(infos.reduce((total, info) => total + (info?.durationSeconds ?? 0), 0));
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionKey]);

  const selectionDurationLabel = formatDuration(selectionDuration);
  const selectedSummary = selectedPaths.length > 1
    ? [
        `已选 ${selectedPaths.length} 项`,
        selectedTotalBytes > 0 ? formatByteSize(selectedTotalBytes) : "",
        selectionDurationLabel ? `时长 ${selectionDurationLabel}` : "",
      ].filter(Boolean).join(" · ")
    : `已选 ${selectedPaths.length} 项`;

  // 键盘操作的「主目标」：最后点选 / 预览的那一项（文件夹也算）
  const primaryEntry = useMemo(() => {
    const key = focusedPath || selectedPath;
    return key ? visibleEntries.find((entry) => entry.path === key) : undefined;
  }, [visibleEntries, focusedPath, selectedPath]);

  // ↑↓←→ 在网格里移动焦点，顺手把卡片滚进可视区
  const moveSelection = (delta: number) => {
    if (!visibleEntries.length) return;
    const anchor = focusedPath || selectedPath;
    const currentIndex = visibleEntries.findIndex((entry) => entry.path === anchor);
    const nextIndex = currentIndex < 0
      ? (delta > 0 ? 0 : visibleEntries.length - 1)
      : Math.min(visibleEntries.length - 1, Math.max(0, currentIndex + delta));
    const next = visibleEntries[nextIndex];
    if (!next || next.path === anchor) return;
    selectCard(next);
    window.requestAnimationFrame(() => {
      document.querySelector('[data-entry-card][data-selected="true"]')?.scrollIntoView({ block: "nearest" });
    });
  };

  const focusSearch = () => {
    const input = document.querySelector<HTMLInputElement>('input[aria-label="递归搜索当前工作区"]');
    input?.focus();
    input?.select();
  };

  useEffect(() => () => {
    if (previewCloseTimer.current !== null) window.clearTimeout(previewCloseTimer.current);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
  }, []);

  const refreshCurrentView = () => {
    directoryCache.current.delete(activePath);
    setTreeVersion((version) => version + 1);
    if (isSearchActive) setSearchVersion((version) => version + 1);
    else if (activePath) void navigateTo(activePath);
  };

  // 找到条目所属工作区（嵌套时取最长匹配）
  const findWorkspaceRoot = (target: string) => workspaces
    .filter((workspace) => isPathInside(workspace.path, target))
    .sort((a, b) => b.path.length - a.path.length)[0]?.path ?? "";

  const tagsForEntry = (entry: WorkspaceEntry) => {
    const root = findWorkspaceRoot(entry.path);
    const state = root ? tagsByWorkspace[root] : undefined;
    if (!root || !state) return [];
    const relativeKey = workspaceRelativeKey(root, entry.path);
    const idKey = entry.fileId ? `id:${entry.fileId}` : "";
    // 优先文件 ID（重命名后仍命中），回退旧版的相对路径键
    const ids = (idKey ? state.assignments[idKey] : undefined) ?? state.assignments[relativeKey] ?? [];
    return state.definitions.filter((tag) => ids.includes(tag.id));
  };

  // AI 改动磁盘后自动刷新：文件变化刷当前目录，标签变化重载对应工作区
  const aiRefreshTimer = useRef<number | null>(null);
  const aiChangedHandler = useRef<(event: WorkspaceChanged) => void>(() => {});
  aiChangedHandler.current = (event) => {
    if (event.kind === "tags") {
      const roots = [...new Set(event.paths.map((target) => findWorkspaceRoot(target)).filter(Boolean))];
      for (const root of roots) {
        void window.workspaceApi.loadTags(root)
          .then((tags) => setTagsByWorkspace((current) => ({ ...current, [root]: tags })))
          .catch(() => {});
      }
      return;
    }
    const relevant = event.paths.some((target) => activePath && (isPathInside(activePath, target) || isPathInside(target, activePath)));
    if (!relevant) {
      // 改动不在当前目录：至少让侧栏目录树重读一次
      setTreeVersion((version) => version + 1);
      return;
    }
    if (aiRefreshTimer.current !== null) window.clearTimeout(aiRefreshTimer.current);
    aiRefreshTimer.current = window.setTimeout(() => {
      aiRefreshTimer.current = null;
      refreshCurrentView();
    }, 250);
  };
  useEffect(() => window.workspaceApi.onWorkspaceChanged((event) => aiChangedHandler.current(event)), []);
  useEffect(() => () => {
    if (aiRefreshTimer.current !== null) window.clearTimeout(aiRefreshTimer.current);
  }, []);

  const updateWorkspaceTags = (root: string, next: TagsState) => {
    setTagsByWorkspace((current) => ({ ...current, [root]: next }));
    void window.workspaceApi.saveTags(root, next).catch(() => {});
  };

  const tagTargetRoot = tagTarget ? findWorkspaceRoot(tagTarget.path) : "";
  const tagTargetRelativeKey = tagTarget && tagTargetRoot ? workspaceRelativeKey(tagTargetRoot, tagTarget.path) : "";
  const tagTargetKey = tagTarget && tagTargetRoot
    ? (tagTarget.fileId ? `id:${tagTarget.fileId}` : tagTargetRelativeKey)
    : "";

  // 从侧栏树点开文件：跳到所在目录并选中它
  const openFileFromTree = async (fileEntry: WorkspaceEntry) => {
    const parent = parentPath(fileEntry.path);
    if (parent !== activePath) await navigateTo(parent);
    cancelPreviewClose();
    setSidePanelMode("preview");
    setSelectedPath(fileEntry.path);
    setFocusedPath(fileEntry.path);
    setSelectedPaths([fileEntry.path]);
    selectionAnchorPath.current = fileEntry.path;
  };

  const startDialog = (request: ActionDialogRequest) => {
    setDialogError("");
    setContextMenu(null);
    setActionDialog(request);
  };

  const openWithDefault = (filePath: string) => {
    setError("");
    void window.workspaceApi.openDefault(filePath)
      .then((result) => {
        // 没有关联应用时主进程已在资源管理器定位，这里只提示
        if (!result.ok && result.message) setError(result.message);
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : "无法使用默认应用打开");
      });
  };

  const openWithDialog = (filePath: string) => {
    setError("");
    void window.workspaceApi.openWith(filePath).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : "无法打开「打开方式」");
    });
  };

  const noticeTimer = useRef<number | null>(null);
  const flashNotice = (message: string) => {
    setNotice(message);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 2200);
  };

  /** 复制文本到系统剪贴板；navigator.clipboard 不可用时退回 execCommand */
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        area.remove();
        return ok;
      } catch {
        return false;
      }
    }
  };

  const copyEntryValue = (text: string, label: string) => {
    void copyText(text).then((ok) => flashNotice(ok ? `已复制${label}` : "复制失败"));
  };

  const revealEntry = (filePath: string) => {
    void window.workspaceApi.reveal(filePath).then((result) => {
      if (!result.ok && result.message) setError(result.message);
    }).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : "无法在资源管理器中定位");
    });
  };

  // 点卡片上的标签胶囊 = 按该标签筛选（自动切到高级搜索）
  const filterByTag = (tagName: string) => {
    const quoted = tagName.includes("'") ? `"${tagName.replace(/"/g, '\\"')}"` : `'${tagName}'`;
    if (settings.searchMode !== "advanced") {
      setSettings((current) => ({ ...current, searchMode: "advanced" }));
    }
    setFilter(`tag==${quoted}`);
    setSearchResult(null);
    setSelectedPath("");
    setFocusedPath("");
    setSelectedPaths([]);
    selectionAnchorPath.current = "";
    flashNotice(`按标签筛选：${tagName}`);
  };

  const handleContextAction = (key: Key) => {
    const action = String(key);
    const target = contextMenu;
    setContextMenu(null);
    if (!target) return;

    if (target.kind === "workspace") {
      const workspace = workspaces.find((item) => isPathInside(item.path, target.path) && isPathInside(target.path, item.path));
      if (action === "rename" && workspace) {
        startDialog({ kind: "rename-workspace", path: workspace.path, name: workspace.name, value: workspace.name });
      } else if (action === "remove") {
        removeWorkspace(target.path);
      } else if (action === "open-folder") {
        void navigateTo(target.path);
      } else if (action === "new-file") {
        startDialog({ kind: "create-entry", entryKind: "file", value: "", directory: target.path });
      } else if (action === "new-folder") {
        startDialog({ kind: "create-entry", entryKind: "directory", value: "", directory: target.path });
      } else if (action === "paste-into") {
        void pasteIntoDirectory(target.path);
      }
      return;
    }

    if (target.kind === "entry") {
      if (action === "details") showEntryDetails(target.entry);
      else if (action === "tags") setTagTarget(target.entry);
      else if (action === "open-default") openWithDefault(target.entry.path);
      else if (action === "reveal") revealEntry(target.entry.path);
      else if (action === "copy-path") copyEntryValue(target.entry.path, "路径");
      else if (action === "copy-name") copyEntryValue(target.entry.name, "名称");
      else if (action === "delete") {
        const selected = selectedPaths.includes(target.entry.path) ? selectedVisibleEntries : [target.entry];
        startDialog(selected.length > 1 ? { kind: "delete-entries", entries: selected } : { kind: "delete-entry", entry: selected[0] });
      } else if (action === "rename") {
        startDialog({ kind: "rename-entry", entry: target.entry, value: target.entry.name });
      } else if (action === "copy" || action === "cut") {
        const paths = selectedPaths.includes(target.entry.path) ? selectedPaths : [target.entry.path];
        setFileClipboard({ paths, operation: action });
      } else if (action === "paste-into" && target.entry.isDirectory) {
        void pasteIntoDirectory(target.entry.path);
      } else if (action === "open-folder" && target.entry.isDirectory) {
        void navigateTo(target.entry.path);
      }
      return;
    }

    if (action === "new-file") startDialog({ kind: "create-entry", entryKind: "file", value: "" });
    else if (action === "new-folder") startDialog({ kind: "create-entry", entryKind: "directory", value: "" });
    else if (action === "paste") void pasteClipboardEntry();
    else if (action === "copy-folder-path" && activePath) copyEntryValue(activePath, "当前路径");
    else if (action === "reveal-folder" && activePath) revealEntry(activePath);
  };

  const pasteClipboardEntry = async () => {
    if (!fileClipboard || !activePath) return;
    setError("");
    try {
      await window.workspaceApi.transferEntries(fileClipboard.paths, activePath, fileClipboard.operation);
      if (fileClipboard.operation === "cut") {
        setFileClipboard(null);
        setSelectedPaths([]);
      }
      refreshCurrentView();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "粘贴失败");
    }
  };

  // 粘贴到指定目录（右键菜单 / 树节点）
  const pasteIntoDirectory = async (targetDirectory: string) => {
    if (!fileClipboard) return;
    setError("");
    try {
      await window.workspaceApi.transferEntries(fileClipboard.paths, targetDirectory, fileClipboard.operation);
      if (fileClipboard.operation === "cut") {
        setFileClipboard(null);
        setSelectedPaths([]);
      }
      refreshCurrentView();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "粘贴失败");
    }
  };

  const copyCheckedEntries = (operation: "copy" | "cut") => {
    if (selectedPaths.length) setFileClipboard({ paths: selectedPaths, operation });
  };

  const deleteCheckedEntries = () => {
    if (!selectedVisibleEntries.length) return;
    startDialog({ kind: "delete-entries", entries: selectedVisibleEntries });
  };

  const handleDialogConfirm = async () => {
    if (!actionDialog) return;
    setDialogError("");
    setIsActionPending(true);
    try {
      if (actionDialog.kind === "rename-workspace") {
        const name = actionDialog.value.trim();
        if (!name) throw new Error("工作区名称不能为空");
        setWorkspaces((current) => current.map((workspace) => workspace.path === actionDialog.path ? { ...workspace, name } : workspace));
      } else if (actionDialog.kind === "create-entry") {
        const name = actionDialog.value.trim();
        if (!isValidEntryName(name)) throw new Error("名称为空或包含当前系统不支持的字符");
        await window.workspaceApi.createEntry(actionDialog.directory ?? activePath, name, actionDialog.entryKind);
        refreshCurrentView();
      } else if (actionDialog.kind === "rename-entry") {
        const name = actionDialog.value.trim();
        if (!isValidEntryName(name)) throw new Error("名称为空或包含当前系统不支持的字符");
        const oldPath = actionDialog.entry.path;
        const newPath = await window.workspaceApi.renameEntry(oldPath, name);
        directoryCache.current.delete(parentPath(oldPath));
        setSelectedPaths((current) => current.map((item) => item === oldPath ? newPath : item));
        if (selectedPath === oldPath) setSelectedPath(newPath);
        setFocusedPath((current) => (current === oldPath ? newPath : current));
        if (selectionAnchorPath.current === oldPath) selectionAnchorPath.current = newPath;
        setFileClipboard((current) => current ? { ...current, paths: current.paths.map((item) => item === oldPath ? newPath : item) } : current);
        refreshCurrentView();
      } else if (actionDialog.kind === "delete-entry") {
        await window.workspaceApi.trashPath(actionDialog.entry.path);
        setSelectedPath("");
        setFocusedPath((current) => (current === actionDialog.entry.path ? "" : current));
        setSelectedPaths((current) => current.filter((item) => item !== actionDialog.entry.path));
        refreshCurrentView();
      } else {
        await window.workspaceApi.trashPaths(actionDialog.entries.map((entry) => entry.path));
        const removedPaths = new Set(actionDialog.entries.map((entry) => entry.path));
        setSelectedPaths((current) => current.filter((item) => !removedPaths.has(item)));
        if (removedPaths.has(selectedPath)) setSelectedPath("");
        setFocusedPath((current) => (removedPaths.has(current) ? "" : current));
        refreshCurrentView();
      }
      setActionDialog(null);
    } catch (cause) {
      setDialogError(cause instanceof Error ? cause.message : "操作失败");
    } finally {
      setIsActionPending(false);
    }
  };

  useKeyboardShortcuts({
    hasOverlay: Boolean(actionDialog || tagTarget || contextMenu),
    canGoUp: Boolean(activePath && activeWorkspace && activePath !== activeWorkspace.path),
    canPaste: Boolean(fileClipboard && activePath),
    onCloseOverlay: () => {
      setContextMenu(null);
      setActionDialog(null);
      setDialogError("");
      setTagTarget(null);
    },
    onClearSelection: () => {
      setSelectedPaths([]);
      setSelectedPath("");
      setFocusedPath("");
      selectionAnchorPath.current = "";
      closePreview();
    },
    onSelectAll: () => {
      const paths = visibleEntries.map((entry) => entry.path);
      if (!paths.length) return;
      setSelectedPaths(paths);
      setFocusedPath(paths[0]);
      setSelectedPath(paths[0]);
      selectionAnchorPath.current = paths[0];
    },
    onRename: () => {
      if (primaryEntry) startDialog({ kind: "rename-entry", entry: primaryEntry, value: primaryEntry.name });
    },
    onDelete: () => {
      const targets = selectedVisibleEntries.length ? selectedVisibleEntries : primaryEntry ? [primaryEntry] : [];
      if (!targets.length) return;
      startDialog(targets.length > 1 ? { kind: "delete-entries", entries: targets } : { kind: "delete-entry", entry: targets[0] });
    },
    onOpen: () => {
      if (!primaryEntry) return;
      if (primaryEntry.isDirectory) {
        if (isSearchActive) setFilter("");
        void navigateTo(primaryEntry.path);
      } else {
        openWithDefault(primaryEntry.path);
      }
    },
    onGoUp: () => {
      if (activePath) void navigateTo(parentPath(activePath));
    },
    onCopy: () => copyCheckedEntries("copy"),
    onCut: () => copyCheckedEntries("cut"),
    onPaste: () => void pasteClipboardEntry(),
    onRefresh: refreshCurrentView,
    onFocusSearch: focusSearch,
    onNewFolder: () => startDialog({ kind: "create-entry", entryKind: "directory", value: "" }),
    onMove: moveSelection,
  });

  // ---------- 拖放：系统拖入 / 内部拖到文件夹与面包屑 ----------
  const [isExternalDropActive, setIsExternalDropActive] = useState(false);
  const [dropModifier, setDropModifier] = useState<"copy" | "move">("copy");
  const [dropCrumbPath, setDropCrumbPath] = useState("");
  /** dragenter/dragleave 是成对但常不平衡的，用引用计数 + 显式清空来保证提示一定收得掉 */
  const externalDragDepth = useRef(0);
  const lastDragActivity = useRef(0);
  const resetExternalDrag = () => {
    externalDragDepth.current = 0;
    setIsExternalDropActive(false);
  };

  // 兜底看门狗：万一 drop / dragleave 都没送到，1.5 秒没有新的 dragover 就把提示收掉
  useEffect(() => {
    if (!isExternalDropActive) return;
    const timer = window.setInterval(() => {
      if (Date.now() - lastDragActivity.current > 1500) resetExternalDrag();
    }, 500);
    return () => window.clearInterval(timer);
  }, [isExternalDropActive]);

  const handleDropInto = async (targetDirectory: string, event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    // 这里的 stopPropagation 会挡掉 window 上的 drop 监听，所以必须自己把提示收掉
    resetExternalDrag();
    if (!targetDirectory) return;
    const internalPaths = readDragPaths(event.dataTransfer);
    const isInternal = internalPaths.length > 0;
    const sourcePaths = isInternal
      ? internalPaths
      : hasExternalFiles(event.dataTransfer)
        ? window.workspaceApi.getDroppedPaths(Array.from(event.dataTransfer.files))
        : [];
    if (sourcePaths.length === 0) {
      if (!isInternal && hasExternalFiles(event.dataTransfer)) {
        setError("没有取到拖入文件的路径，请改用 Ctrl+C / Ctrl+V 复制粘贴");
      }
      return;
    }
    const operation = resolveDropOperation({ internal: isInternal, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey });
    // 拖回原来的目录等于没动，别去走一遍搬运
    const normalizedTarget = targetDirectory.replace(/[\\/]+$/, "").toLowerCase();
    const targets = operation === "cut"
      ? sourcePaths.filter((item) => parentPath(item).toLowerCase() !== normalizedTarget)
      : sourcePaths;
    if (targets.length === 0) return;
    setError("");
    try {
      await window.workspaceApi.transferEntries(targets, targetDirectory, operation);
      flashNotice(`${operation === "copy" ? "已复制" : "已移动"} ${targets.length} 项`);
      setSelectedPaths([]);
      refreshCurrentView();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "拖放失败";
      setError(message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, ""));
    }
  };

  // 从系统拖文件进窗口：显示提示胶囊，并阻止 Chromium 默认的「打开这个文件」
  useEffect(() => {
    const isFileDrag = (event: DragEvent) => Boolean(event.dataTransfer) && Array.from(event.dataTransfer!.types).includes("Files");
    const onEnter = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      externalDragDepth.current += 1;
      lastDragActivity.current = Date.now();
      setDropModifier(event.shiftKey ? "move" : "copy");
      setIsExternalDropActive(true);
    };
    const onLeave = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      externalDragDepth.current = Math.max(0, externalDragDepth.current - 1);
      if (externalDragDepth.current === 0) setIsExternalDropActive(false);
    };
    const onOver = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      lastDragActivity.current = Date.now();
      if (event.dataTransfer) event.dataTransfer.dropEffect = event.shiftKey ? "move" : "copy";
      setDropModifier(event.shiftKey ? "move" : "copy");
      // 兜底：dragleave 丢过一次时把提示补回来（同值 setState 不会触发重渲染）
      setIsExternalDropActive(true);
    };
    // drop / dragend 都可能是这次拖拽的终点（拖到窗口外松手只有 dragend）
    const onFinish = () => {
      externalDragDepth.current = 0;
      setIsExternalDropActive(false);
    };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("dragover", onOver);
    window.addEventListener("drop", onFinish);
    window.addEventListener("dragend", onFinish);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("drop", onFinish);
      window.removeEventListener("dragend", onFinish);
    };
  }, []);

  const fileGrid = (
    <FileGrid
      gridRef={gridScrollRef}
      entries={visibleEntries}
      selectedPaths={selectedPaths}
      clipboard={fileClipboard}
      summary={selectedSummary}
      isSearchActive={isSearchActive}
      isSearching={isSearching}
      isLoading={isLoading}
      truncated={Boolean(searchResult?.truncated)}
      workspaceRoot={isSearchActive ? activeWorkspace?.path : undefined}
      tagsForEntry={tagsForEntry}
      onSelectEntry={selectCard}
      onContextMenu={(entry, event) => openContextMenu("entry", event, entry)}
      onOpenEntry={(entry) => {
        if (isSearchActive) setFilter("");
        void navigateTo(entry.path);
      }}
      onOpenDefault={(entry) => openWithDefault(entry.path)}
      onTagClick={filterByTag}
      onCopy={() => copyCheckedEntries("copy")}
      onCut={() => copyCheckedEntries("cut")}
      onDelete={deleteCheckedEntries}
      onPaste={() => void pasteClipboardEntry()}
      onBackgroundClick={closePreview}
      onDragPaths={(entry) => (selectedPaths.includes(entry.path) ? selectedPaths : [entry.path])}
      onDropInto={(targetPath, event) => void handleDropInto(targetPath || activePath, event)}
    />
  );

  return (
    <main className={`${ui.frame} ${isDarkTheme ? "dark theme-dark" : "theme-light"}`}>
      <header
        className={`${ui.titlebar} ${isMaximized || isDraggingWindow ? "" : "app-drag-region"}`}
        onDoubleClick={() => void window.workspaceApi.toggleMaximize()}
        onPointerDown={beginTitlebarDrag}
      >
        <div className={ui.titlebarTitle}>JallFinder</div>
        <div className={ui.windowActions}>
          <Button isIconOnly size="sm" variant="ghost" className={ui.windowButton} aria-label="最小化" onPress={() => void window.workspaceApi.minimize()}>
            <Minus size={15} />
          </Button>
          <Button isIconOnly size="sm" variant="ghost" className={ui.windowButton} aria-label={isMaximized ? "还原窗口" : "最大化"} onPress={() => void window.workspaceApi.toggleMaximize()}>
            <Square size={12} />
          </Button>
          <Button isIconOnly size="sm" variant="ghost" aria-label="关闭" className={`${ui.windowButton} ${ui.closeWindowButton}`} onPress={() => void window.workspaceApi.close()}>
            <X size={15} />
          </Button>
        </div>
      </header>

      <Group
        id="main-layout"
        key={isConfigLoaded ? "ready" : "boot"}
        orientation="horizontal"
        className={ui.layout}
        defaultLayout={outerLayout}
        onLayoutChanged={(layout, meta) => {
          if (meta.isUserInteraction) void window.workspaceApi.setConfig({ layout: { outer: layout } });
        }}
      >
        <Panel id="sidebar" defaultSize="22%" minSize={210} maxSize="38%" className="h-full min-h-0 overflow-hidden">
        <WorkspaceSidebar
          view={sidebarView}
          onViewChange={setSidebarView}
          workspaces={workspaces}
          activePath={activePath}
          selectedPath={selectedPath}
          selectedEntries={selectedVisibleEntries}
          treeVersion={treeVersion}
          isAdding={isAdding}
          onAddWorkspace={() => void addWorkspace()}
          onNavigate={navigateTo}
          onOpenFile={(fileEntry) => void openFileFromTree(fileEntry)}
          onEntryContextMenu={(treeEntry, event) => openContextMenu("entry", event, treeEntry)}
          onWorkspaceContextMenu={(path, event) => openContextMenu("workspace", event, undefined, path)}
          loadTree={loadTreeEntries}
        />
        </Panel>

        <Separator id="sidebar-resize" className={ui.resizeSeparator} />

        <Panel id="content" defaultSize="78%" minSize={660} className="h-full min-h-0 min-w-0 overflow-hidden">
        <section className={ui.content} onContextMenu={handleContentContextMenu}>
          <div className={ui.toolbar}>
            <div className={ui.toolbarPath}>
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                className={ui.toolbarButton}
                aria-label="返回上级目录"
                isDisabled={!activePath || !activeWorkspace || activePath === activeWorkspace.path}
                onPress={() => void navigateTo(parentPath(activePath))}
              >
                <ArrowLeft size={16} />
              </Button>
              <nav className={ui.pathDisplay} aria-label="目录路径">
                {breadcrumbs.length === 0 ? (
                  <span className={ui.pathRoot}>未选择工作区</span>
                ) : (
                  breadcrumbs.map((crumb, index) => (
                    <Fragment key={`${crumb.path}-${index}`}>
                      {index > 0 && <ChevronRight size={13} className="shrink-0 text-[var(--jf-fg-faint)]" />}
                      <span
                        className={`flex min-w-0 items-center rounded-md ${dropCrumbPath === crumb.path ? "ring-2 ring-[var(--jf-accent-strong)]" : ""}`}
                        onDragOver={(event) => {
                          if (!crumb.path || !canAcceptDrop(event.dataTransfer)) return;
                          event.preventDefault();
                          event.stopPropagation();
                          event.dataTransfer.dropEffect = event.ctrlKey ? "copy" : "move";
                          if (dropCrumbPath !== crumb.path) setDropCrumbPath(crumb.path);
                        }}
                        onDragLeave={() => setDropCrumbPath((current) => (current === crumb.path ? "" : current))}
                        onDrop={(event) => {
                          setDropCrumbPath("");
                          if (!crumb.path) return;
                          void handleDropInto(crumb.path, event);
                        }}
                      >
                        {crumb.isCurrent || !crumb.path ? (
                          <span className={crumb.path ? ui.pathCurrent : ui.pathEllipsis} title={crumb.path || undefined}>
                            {crumb.label}
                          </span>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            className={ui.pathCrumb}
                            aria-label={`跳转到 ${crumb.label}`}
                            onPress={() => void navigateTo(crumb.path)}
                          >
                            <span className="truncate" title={crumb.path}>{crumb.label}</span>
                          </Button>
                        )}
                      </span>
                    </Fragment>
                  ))
                )}
              </nav>
            </div>
            <div className={ui.toolbarActions}>
              <div className={isSearchSyntaxError ? `${ui.searchField} !border-[var(--jf-danger)]` : ui.searchField}>
                <Search size={16} />
                <Input
                  aria-label="递归搜索当前工作区"
                  placeholder={settings.searchMode === "advanced" ? "如 type=='png' && size>1MB" : settings.searchMode === "regex" ? "输入正则表达式" : "搜索文件名（*、?）"}
                  value={filter}
                  onChange={(event) => {
                    setFilter(event.target.value);
                    setSearchResult(null);
                    setSelectedPath("");
                    setFocusedPath("");
                    setSelectedPaths([]);
                    selectionAnchorPath.current = "";
                  }}
                  variant="secondary"
                  className={ui.searchInput}
                  onKeyDown={(event) => {
                    const input = event.target as HTMLElement | null;
                    if (event.key === "Escape") {
                      event.preventDefault();
                      if (filter) {
                        setFilter("");
                        setSearchResult(null);
                        setSelectedPath("");
                        setFocusedPath("");
                        setSelectedPaths([]);
                        selectionAnchorPath.current = "";
                      } else {
                        input?.blur();
                      }
                      return;
                    }
                    if (event.key === "Enter" || event.key === "ArrowDown") {
                      event.preventDefault();
                      input?.blur();
                      if (event.key === "ArrowDown") moveSelection(1);
                    }
                  }}
                />
              </div>
              <SettingsPanel
                onOpen={() => {
                  setContextMenu(null);
                  void window.workspaceApi.openSettings();
                }}
              />
              <Button isIconOnly size="sm" variant="ghost" className={ui.toolbarButton} aria-label="刷新目录" isDisabled={!activePath || isLoading || isSearching} onPress={handleRefresh}>
                {isLoading || isSearching ? <Spinner size="sm" /> : <RefreshCw size={15} />}
              </Button>
            </div>
          </div>

          <div className={ui.contentHeading}>
            <div>
              <h2 className={ui.contentTitle}>{isSearchActive ? "搜索结果" : activePath ? leafName(activePath) : "浏览本地文件"}</h2>
              <p className={ui.contentSubtitle}>
                {isSearchActive
                  ? `在「${activeWorkspace?.name}」中递归搜索“${normalizedQuery}”`
                  : activePath || "添加工作区后，文件会显示在这里"}
              </p>
            </div>
            {activePath && !isSearchActive && (
              <div className={ui.folderSummary}>
                <span className={ui.summaryDot} />
                <span>{visibleEntries.length} 个项目</span>
              </div>
            )}
            {isSearchActive && (
              <div className={ui.folderSummary}>
                <span className={ui.summaryDot} />
                <span>{isSearching ? "搜索中…" : `${visibleEntries.length} 个结果`}</span>
              </div>
            )}
          </div>

          {error && (
            <Card className={ui.errorCard} variant="secondary">
              <Card.Content className="px-[13px] py-[10px]">{error}</Card.Content>
            </Card>
          )}

          {activePath ? (
            <Group
              id="preview-layout"
              orientation="horizontal"
              className={ui.browserContent}
              defaultLayout={{ files: 100, preview: 0 }}
              onLayoutChanged={(layout, meta) => {
                if (meta.isUserInteraction) {
                  setPreviewLayout(layout);
                  void window.workspaceApi.setConfig({ layout: { preview: layout } });
                }
              }}
            >
              <Panel id="files" defaultSize="100%" minSize={280} className="h-full min-h-0 min-w-0 overflow-hidden">
                <div className="relative h-full min-h-0">
                  {fileGrid}
                  {isExternalDropActive && (
                    <div className="pointer-events-none absolute top-2.5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--jf-accent-border)] bg-[var(--jf-overlay)] px-3 py-1.5 text-[11px] whitespace-nowrap text-[var(--jf-fg)] shadow-[0_8px_24px_rgba(0,0,0,0.28)]">
                      <span className="size-1.5 shrink-0 rounded-full bg-[var(--jf-accent)]" />
                      <span>
                        松开{dropModifier === "move" ? "移动" : "复制"}到「{activePath ? leafName(activePath) : "当前目录"}」
                      </span>
                      <span className="text-[10px] text-[var(--jf-fg-faint)]">
                        {dropModifier === "move" ? "松开 Shift 改复制" : "按住 Shift 改移动"}
                      </span>
                    </div>
                  )}
                </div>
              </Panel>
              <Separator
                id="preview-resize"
                disabled={!hasSidePanel}
                className={hasSidePanel ? ui.resizeSeparator : ui.hiddenResizeSeparator}
              />
              <Panel
                id="preview"
                panelRef={previewPanelRef}
                collapsible
                collapsedSize="0%"
                defaultSize={`${previewLayout.preview}%`}
                minSize={300}
                maxSize="55%"
                className="h-full min-h-0 min-w-0 overflow-hidden"
              >
                {panelEntry && (sidePanelMode === "details" ? (
                  <EntryDetailsPanel entry={panelEntry} isClosing={isPreviewClosing} onClose={closePreview} />
                ) : mediaPreviewKind === "sheet" ? (
                  <SpreadsheetPreview entry={panelEntry} isClosing={isPreviewClosing} onClose={closePreview} />
                ) : mediaPreviewKind ? (
                  <MediaPreviewPanel
                    entry={panelEntry}
                    kind={mediaPreviewKind}
                    isClosing={isPreviewClosing}
                    isDarkTheme={isDarkTheme}
                    onClose={closePreview}
                  />
                ) : (
                  <PreviewPanel
                    entry={panelEntry}
                    language={selectedLanguage}
                    textPreview={textPreview}
                    isClosing={isPreviewClosing}
                    isLoading={isPreviewLoading}
                    error={previewError}
                    isDarkTheme={isDarkTheme}
                    onClose={closePreview}
                  />
                ))}
              </Panel>
            </Group>
          ) : (
            <div className={ui.welcomeRegion}>
              <Card className={ui.welcomeCard} variant="transparent">
                <Card.Content className={ui.welcomeContent}>
                  <div className={ui.welcomeIcon}><FolderOpen size={27} strokeWidth={1.6} /></div>
                  <h2 className={ui.welcomeTitle}>还没有工作区</h2>
                  <p className={ui.welcomeDescription}>添加一个文件夹，然后在这里浏览其中的图片、视频和其他文件。</p>
                  <Button className={ui.welcomeButton} variant="primary" onPress={() => void addWorkspace()} isPending={isAdding}>
                    <Plus size={16} /> 添加工作区
                  </Button>
                </Card.Content>
              </Card>
              <div className={ui.welcomeFootnote}><span className={ui.storageIndicator} /> 文件仅在本机读取，不会上传</div>
            </div>
          )}

          <footer className={ui.statusbar}>
            <div className={ui.statusGroup}>
              <span className={ui.statusMark}><span className={ui.statusMarkDot} /></span>
              <span>{activeWorkspace?.name ?? "本地文件"}</span>
              <span className={ui.statusSeparator}>/</span>
              <span>{activePath ? `${visibleEntries.length} 项` : "就绪"}</span>
            </div>
            <div className={ui.statusGroup}>
              {selectedPaths.length > 0 ? <span>{selectedSummary}</span> : selectedPath && <span>已预览 1 项</span>}
              {notice && <span className="text-[var(--jf-accent)]">{notice}</span>}
            </div>
          </footer>
        </section>
        </Panel>
      </Group>
      <FileContextMenus
        contextMenu={contextMenu}
        fileClipboard={fileClipboard}
        activePath={activePath}
        onClose={() => setContextMenu(null)}
        onAction={handleContextAction}
      />
      {tagTarget && tagTargetRoot && (
        <TagDialog
          entry={tagTarget}
          entryKey={tagTargetKey}
          legacyKey={tagTargetKey === tagTargetRelativeKey ? undefined : tagTargetRelativeKey}
          tags={tagsByWorkspace[tagTargetRoot] ?? DEFAULT_TAGS}
          onChange={(next) => updateWorkspaceTags(tagTargetRoot, next)}
          onClose={() => setTagTarget(null)}
        />
      )}
      <ActionDialog
        request={actionDialog}
        value={actionDialog && actionDialog.kind !== "delete-entry" && actionDialog.kind !== "delete-entries" ? actionDialog.value : ""}
        error={dialogError}
        isWorking={isActionPending}
        onValueChange={(value) => setActionDialog((current) => current && current.kind !== "delete-entry" && current.kind !== "delete-entries" ? { ...current, value } : current)}
        onClose={() => { setActionDialog(null); setDialogError(""); }}
        onConfirm={() => void handleDialogConfirm()}
      />
    </main>
  );
}


