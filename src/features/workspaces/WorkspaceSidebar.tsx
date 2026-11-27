import type { MouseEvent } from "react";
import { Button, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { HardDrive, Plus } from "lucide-react";
import type { Workspace, WorkspaceEntry } from "../../shared/types";
import { AiChatPanel } from "../ai/AiChatPanel";
import { WorkspaceTreeItem } from "./WorkspaceTreeItem";
import { ui } from "../../app/ui";

export type SidebarView = "workspaces" | "ai";

/** 左面板：顶部「工作区 / AI」视图切换 + 对应的内容区 */
export function WorkspaceSidebar({
  view,
  onViewChange,
  workspaces,
  activePath,
  selectedPath,
  selectedEntries,
  treeVersion,
  isAdding,
  onAddWorkspace,
  onNavigate,
  onOpenFile,
  onEntryContextMenu,
  onWorkspaceContextMenu,
  loadTree,
}: {
  view: SidebarView;
  onViewChange: (view: SidebarView) => void;
  workspaces: Workspace[];
  activePath: string;
  selectedPath: string;
  /** 文件网格当前选中的条目（AI 面板附图用） */
  selectedEntries: WorkspaceEntry[];
  treeVersion: number;
  isAdding: boolean;
  onAddWorkspace: () => void;
  onNavigate: (path: string) => Promise<void>;
  onOpenFile: (entry: WorkspaceEntry) => void;
  onEntryContextMenu: (entry: WorkspaceEntry, event: MouseEvent<HTMLElement>) => void;
  onWorkspaceContextMenu: (path: string, event: MouseEvent<HTMLElement>) => void;
  loadTree: (path: string) => Promise<WorkspaceEntry[]>;
}) {
  return (
    <aside className={ui.sidebar}>
      <div className="mb-[17px] flex items-center justify-between gap-2 px-[9px]">
        <ToggleButtonGroup
          aria-label="侧栏视图"
          selectionMode="single"
          selectedKeys={new Set([view])}
          onSelectionChange={(keys) => {
            const next = [...keys][0];
            if (next === "workspaces" || next === "ai") onViewChange(next);
          }}
          size="sm"
          className="h-7 gap-0.5 rounded-[9px] border border-[var(--jf-border)] bg-[var(--jf-surface-1)] p-0.5"
        >
          <ToggleButton
            id="workspaces"
            className="h-6 rounded-[7px] px-2.5 text-[11px] font-medium text-[var(--jf-fg-muted)] transition-colors hover:text-[var(--jf-fg)] data-[selected=true]:bg-[var(--jf-surface-3)] data-[selected=true]:text-[var(--jf-fg-strong)]"
          >
            工作区
          </ToggleButton>
          <ToggleButton
            id="ai"
            className="h-6 rounded-[7px] px-2.5 text-[11px] font-medium text-[var(--jf-fg-muted)] transition-colors hover:text-[var(--jf-fg)] data-[selected=true]:bg-[var(--jf-surface-3)] data-[selected=true]:text-[var(--jf-fg-strong)]"
          >
            AI
          </ToggleButton>
        </ToggleButtonGroup>
        {view === "workspaces" && (
          <Button
            isIconOnly
            size="sm"
            variant="secondary"
            className={ui.addWorkspaceButton}
            aria-label="添加工作区"
            isPending={isAdding}
            onPress={onAddWorkspace}
          >
            <Plus size={16} />
          </Button>
        )}
      </div>

      {view === "ai" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <AiChatPanel selectedEntries={selectedEntries} />
        </div>
      ) : (
        <>
          <div className={ui.sectionLabel}>
            <span>已添加</span>
            <span className={ui.workspaceCount}>{workspaces.length.toString().padStart(2, "0")}</span>
          </div>

          <nav className={ui.workspaceNav} aria-label="工作区目录树">
            {workspaces.map((workspace) => (
              <WorkspaceTreeItem
                key={workspace.path}
                entry={{ name: workspace.name, path: workspace.path, isDirectory: true, size: null, modifiedAt: "", extension: "" }}
                activePath={activePath}
                selectedPath={selectedPath}
                onSelect={onNavigate}
                onOpenFile={onOpenFile}
                onEntryContextMenu={onEntryContextMenu}
                onWorkspaceContextMenu={onWorkspaceContextMenu}
                loadTree={loadTree}
                version={treeVersion}
                isWorkspace
              />
            ))}

            {workspaces.length === 0 && (
              <div className={ui.sidebarEmpty}>
                <div className={ui.sidebarEmptyIcon}><HardDrive size={18} /></div>
                <p className={ui.sidebarEmptyTitle}>还没有工作区</p>
                <span className={ui.sidebarEmptyDescription}>添加一个文件夹开始整理素材</span>
                <Button className={ui.sidebarEmptyButton} size="sm" variant="tertiary" onPress={onAddWorkspace}>
                  <Plus size={14} /> 添加工作区
                </Button>
              </div>
            )}
          </nav>

          <div className={ui.sidebarBottom}>
            <div className={ui.storageNote}>
              <div className={ui.storageIndicator} />
              <span>本地文件</span>
              <span className={ui.storageStatus}>已连接</span>
            </div>
          </div>
        </>
      )}
    </aside>
  );
}