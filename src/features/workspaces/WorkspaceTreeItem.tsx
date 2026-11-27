import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { Accordion, Spinner } from "@heroui/react";
import { ChevronRight } from "lucide-react";
import type { WorkspaceEntry } from "../../shared/types";
import { ui } from "../../app/ui";
import { EntryGlyph } from "../file-browser/AssetCard";

export function WorkspaceTreeItem({
  entry,
  loadTree,
  activePath,
  selectedPath,
  onSelect,
  onOpenFile,
  onEntryContextMenu,
  onWorkspaceContextMenu,
  isWorkspace = false,
  version = 0,
}: {
  entry: WorkspaceEntry;
  loadTree: (path: string) => Promise<WorkspaceEntry[]>;
  activePath: string;
  selectedPath?: string;
  onSelect: (path: string) => Promise<void>;
  onOpenFile?: (entry: WorkspaceEntry) => void;
  onEntryContextMenu?: (entry: WorkspaceEntry, event: MouseEvent<HTMLElement>) => void;
  onWorkspaceContextMenu?: (path: string, event: MouseEvent<HTMLElement>) => void;
  isWorkspace?: boolean;
  version?: number;
}) {
  const [children, setChildren] = useState<WorkspaceEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const chevronRef = useRef<HTMLSpanElement>(null);
  const expandedRef = useRef(false);
  const loadedVersion = useRef(-1);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setChildren(await loadTree(entry.path));
      loadedVersion.current = version;
    } finally {
      setLoading(false);
    }
  }, [entry.path, loadTree, version]);

  const applyExpanded = useCallback((next: boolean) => {
    expandedRef.current = next;
    setExpanded(next);
    if (next && (loadedVersion.current !== version)) void reload();
  }, [reload, version]);

  const handleExpandedChange = (next: boolean) => applyExpanded(next);

  // 目录变更（新建 / 删除 / 粘贴）后，已展开的节点重新拉取
  useEffect(() => {
    if (expanded && loadedVersion.current !== version) void reload();
  }, [version, expanded, reload]);

  // 用原生 capture 监听拦截 chevron 的按下：只切换展开，不触发 Trigger 的导航
  useEffect(() => {
    const element = chevronRef.current;
    if (!element) return;
    const onPointerDown = (event: PointerEvent) => {
      event.preventDefault();
      event.stopPropagation();
      applyExpanded(!expandedRef.current);
    };
    element.addEventListener("pointerdown", onPointerDown, true);
    return () => element.removeEventListener("pointerdown", onPointerDown, true);
  }, [applyExpanded]);

  const folders = children?.filter((child) => child.isDirectory) ?? [];
  const files = children?.filter((child) => !child.isDirectory) ?? [];
  const isEmpty = children !== null && children.length === 0;

  return (
    <Accordion
      allowsMultipleExpanded
      hideSeparator
      className={ui.accordionRoot}
      expandedKeys={expanded ? [entry.path] : []}
      onExpandedChange={(keys) => handleExpandedChange(keys.has(entry.path))}
    >
      <Accordion.Item id={entry.path}>
        <Accordion.Heading>
          <Accordion.Trigger
            className={isWorkspace ? ui.workspaceTrigger : `${ui.treeTrigger} ${activePath === entry.path ? ui.activeTreeTrigger : ""}`}
            onPress={() => void onSelect(entry.path)}
            onContextMenu={(event) => {
              if (isWorkspace) onWorkspaceContextMenu?.(entry.path, event);
              else onEntryContextMenu?.(entry, event);
            }}
          >
            <span ref={chevronRef} className={ui.treeChevron} aria-hidden="true" data-tree-chevron="true">
              <ChevronRight size={13} className={`transition-transform duration-150 ${expanded ? "rotate-90" : ""}`} />
            </span>
            {isWorkspace ? (
              <>
                <div className={ui.workspaceRootIcon}><EntryGlyph entry={entry} size={16} /></div>
                <span className={ui.workspaceRootCopy}>
                  <span className={ui.workspaceRootName} title={entry.name}>{entry.name}</span>
                  <span className={ui.workspaceRootPath} title={entry.path}>{entry.path}</span>
                </span>
              </>
            ) : (
              <>
                <EntryGlyph entry={entry} size={15} />
                <span className={ui.treeLabel} title={entry.name}>{entry.name}</span>
              </>
            )}
          </Accordion.Trigger>
        </Accordion.Heading>
        <Accordion.Panel>
          <Accordion.Body className={isWorkspace ? ui.workspaceTreeBody : ui.treeBody}>
            {loading && children === null ? (
              <div className={ui.treeLoading}><Spinner size="sm" /></div>
            ) : isEmpty ? (
              <div className={ui.treeEmpty}>空文件夹</div>
            ) : (
              <div className="flex flex-col gap-px">
                {folders.map((child) => (
                  <WorkspaceTreeItem
                    key={child.path}
                    entry={child}
                    activePath={activePath}
                    selectedPath={selectedPath}
                    onSelect={onSelect}
                    onOpenFile={onOpenFile}
                    onEntryContextMenu={onEntryContextMenu}
                    loadTree={loadTree}
                    version={version}
                  />
                ))}
                {files.map((child) => (
                  <div
                    key={child.path}
                    className={`${ui.treeFileRow} ${selectedPath === child.path ? ui.activeTreeTrigger : ""}`}
                    title={child.path}
                    data-tree-file="true"
                    role="button"
                    tabIndex={0}
                    onClick={() => onOpenFile?.(child)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onOpenFile?.(child);
                      }
                    }}
                    onContextMenu={(event) => onEntryContextMenu?.(child, event)}
                  >
                    <span className={ui.treeChevronSpacer} />
                    <EntryGlyph entry={child} size={15} />
                    <span className={ui.treeLabel}>{child.name}</span>
                  </div>
                ))}
              </div>
            )}
          </Accordion.Body>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}