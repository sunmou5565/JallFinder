import type { DragEvent, MouseEvent, RefObject } from "react";
import { Button, Spinner } from "@heroui/react";
import { ClipboardPaste, Copy, Folder, Scissors, Trash2 } from "lucide-react";
import type { TagDefinition, WorkspaceEntry } from "../../shared/types";
import { ui } from "../../app/ui";
import { AssetCard } from "./AssetCard";
import { canAcceptDrop } from "./dragPaths";

/** 文件网格：多选工具条 + 卡片 + 空状态。状态与操作都由 App 注入，这里只负责渲染。 */
export function FileGrid({
  gridRef,
  entries,
  selectedPaths,
  clipboard,
  summary,
  isSearchActive,
  isSearching,
  isLoading,
  truncated,
  workspaceRoot,
  tagsForEntry,
  onSelectEntry,
  onContextMenu,
  onOpenEntry,
  onOpenDefault,
  onTagClick,
  onCopy,
  onCut,
  onDelete,
  onPaste,
  onBackgroundClick,
  onDragPaths,
  onDropInto,
}: {
  gridRef: RefObject<HTMLDivElement | null>;
  entries: WorkspaceEntry[];
  selectedPaths: string[];
  clipboard: { paths: string[]; operation: "copy" | "cut" } | null;
  summary: string;
  isSearchActive: boolean;
  isSearching: boolean;
  isLoading: boolean;
  truncated: boolean;
  workspaceRoot?: string;
  tagsForEntry: (entry: WorkspaceEntry) => TagDefinition[];
  onSelectEntry: (entry: WorkspaceEntry, modifiers?: Pick<MouseEvent<HTMLElement>, "ctrlKey" | "metaKey" | "shiftKey">) => void;
  onContextMenu: (entry: WorkspaceEntry, event: MouseEvent<HTMLElement>) => void;
  onOpenEntry: (entry: WorkspaceEntry) => void;
  onOpenDefault: (entry: WorkspaceEntry) => void;
  onTagClick: (tagName: string) => void;
  onCopy: () => void;
  onCut: () => void;
  onDelete: () => void;
  onPaste: () => void;
  onBackgroundClick: () => void;
  /** 拖动某张卡片时要带走哪些路径 */
  onDragPaths?: (entry: WorkspaceEntry) => string[];
  /** 拖到某张文件夹卡片上 */
  onDropInto?: (targetPath: string, event: DragEvent<HTMLElement>) => void;
}) {
  return (
    <div
      className={ui.browserGrid}
      ref={gridRef}
      data-browser-grid="true"
      onDragOver={(event) => {
        if (!canAcceptDrop(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = event.ctrlKey ? "copy" : "move";
      }}
      onDrop={(event) => {
        // 卡片上的处理函数已经 stopPropagation；走到这里说明是拖到空白处 → 放进当前目录
        if (!canAcceptDrop(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        onDropInto?.("", event);
      }}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("[data-entry-card], [data-selection-toolbar]")) return;
        onBackgroundClick();
      }}
    >
      {selectedPaths.length > 1 && (
        <div data-selection-toolbar="true" className="mb-3 flex min-h-10 items-center gap-2 rounded-lg border border-[var(--jf-border)] bg-[var(--jf-surface-1)] px-3 py-1.5 select-none">
          <span className="mr-auto text-[11px] text-[var(--jf-fg-muted)]">{summary}</span>
          <Button size="sm" variant="ghost" className="h-7 rounded-md px-2 text-[10px] text-[var(--jf-fg-muted)] hover:text-[var(--jf-fg)]" onPress={onCopy}><Copy size={13} />复制</Button>
          <Button size="sm" variant="ghost" className="h-7 rounded-md px-2 text-[10px] text-[var(--jf-fg-muted)] hover:text-[var(--jf-fg)]" onPress={onCut}><Scissors size={13} />剪切</Button>
          <Button size="sm" variant="ghost" className="h-7 rounded-md px-2 text-[10px] text-[var(--jf-danger)]" onPress={onDelete}><Trash2 size={13} />删除</Button>
          {clipboard && <Button size="sm" variant="secondary" className="h-7 rounded-md px-2 text-[10px]" onPress={onPaste}><ClipboardPaste size={13} />粘贴</Button>}
        </div>
      )}

      {isSearchActive && truncated && (
        <div className={ui.searchLimitNote}>匹配项较多，仅显示部分结果。可以缩小关键词范围。</div>
      )}

      {entries.length > 0 ? (
        <div className={ui.assetGrid}>
          {entries.map((entry) => (
            <AssetCard
              key={entry.path}
              entry={entry}
              selected={selectedPaths.includes(entry.path)}
              isCut={clipboard?.operation === "cut" && clipboard.paths.includes(entry.path)}
              tags={tagsForEntry(entry)}
              workspaceRoot={workspaceRoot}
              onSelect={(modifiers) => onSelectEntry(entry, modifiers)}
              onContextMenu={(event) => onContextMenu(entry, event)}
              onOpen={() => onOpenEntry(entry)}
              onOpenDefault={() => onOpenDefault(entry)}
              onTagClick={onTagClick}
              onDragPaths={onDragPaths ? () => onDragPaths(entry) : undefined}
              onDropInto={entry.isDirectory && onDropInto ? (event) => onDropInto(entry.path, event) : undefined}
            />
          ))}
        </div>
      ) : (
        <div className={ui.browserEmpty}>
          {isSearching || isLoading ? <Spinner size="sm" /> : <Folder size={24} />}
          <span>
            {isSearching
              ? "正在搜索整个工作区…"
              : isSearchActive
                ? "工作区中没有匹配的名称"
                : isLoading
                  ? "正在读取目录…"
                  : "这个文件夹还是空的"}
          </span>
        </div>
      )}
    </div>
  );
}