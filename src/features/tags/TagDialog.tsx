import { useState } from "react";
import { Button, Input, Modal, useOverlayState } from "@heroui/react";
import { Check, Plus, Trash2 } from "lucide-react";
import type { TagDefinition, TagsState, WorkspaceEntry } from "../../shared/types";
import { TAG_COLORS } from "../../shared/constants";

/**
 * 单个文件/目录的标签管理：
 * - 点击标签行切换归属
 * - 点击左侧色点循环换色
 * - 新建标签（名称 + 颜色），创建后自动打到当前项目上
 */
export function TagDialog({
  entry,
  entryKey,
  legacyKey,
  tags,
  onChange,
  onClose,
}: {
  entry: WorkspaceEntry;
  /** 主键：优先文件 ID（id:dev:ino），重命名后仍有效 */
  entryKey: string;
  /** 旧版相对路径键，保存时一并清理 */
  legacyKey?: string;
  tags: TagsState;
  onChange: (next: TagsState) => void;
  onClose: () => void;
}) {
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<string>(TAG_COLORS[0]);
  const state = useOverlayState({ isOpen: true, onOpenChange: (open) => { if (!open) onClose(); } });

  const assignedIds = tags.assignments[entryKey] ?? (legacyKey ? tags.assignments[legacyKey] ?? [] : []);

  const setAssignments = (ids: string[]) => {
    const assignments = { ...tags.assignments };
    if (legacyKey) delete assignments[legacyKey];
    if (ids.length === 0) delete assignments[entryKey];
    else assignments[entryKey] = ids;
    onChange({ ...tags, assignments });
  };

  const toggleTag = (tagId: string) => {
    setAssignments(assignedIds.includes(tagId)
      ? assignedIds.filter((id) => id !== tagId)
      : [...assignedIds, tagId]);
  };

  const cycleColor = (tagId: string) => {
    const definitions = tags.definitions.map((tag) => {
      if (tag.id !== tagId) return tag;
      const index = (TAG_COLORS as readonly string[]).indexOf(tag.color);
      const next = TAG_COLORS[(index + 1) % TAG_COLORS.length];
      return { ...tag, color: next };
    });
    onChange({ ...tags, definitions });
  };

  const removeTag = (tagId: string) => {
    const definitions = tags.definitions.filter((tag) => tag.id !== tagId);
    const assignments: Record<string, string[]> = {};
    for (const [path, ids] of Object.entries(tags.assignments)) {
      const remaining = ids.filter((id) => id !== tagId);
      if (remaining.length > 0) assignments[path] = remaining;
    }
    onChange({ definitions, assignments });
  };

  const addTag = () => {
    const name = newName.trim();
    if (!name) return;
    const id = `tag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const definition: TagDefinition = { id, name: name.slice(0, 24), color: newColor };
    onChange({
      definitions: [...tags.definitions, definition],
      assignments: { ...tags.assignments, [entryKey]: [...assignedIds, id] },
    });
    setNewName("");
  };

  return (
    <Modal state={state}>
      <Modal.Backdrop variant="blur" isDismissable>
        <Modal.Container placement="center" size="xs">
          <Modal.Dialog className="!p-5 border border-[var(--jf-border-strong)] bg-[var(--jf-overlay)] text-[var(--jf-fg)] shadow-[0_20px_60px_rgba(0,0,0,0.35)]">
            <Modal.Header>
              <Modal.Heading className="text-[14px] font-semibold !text-[var(--jf-fg-strong)]">标签</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="!mt-2 !flex-none flex flex-col gap-3 text-[11px] !text-[var(--jf-fg-muted)]">
              <p className="m-0 truncate leading-5" title={entry.path}>
                {entry.name}
              </p>

              <div className="flex flex-col gap-1">
                {tags.definitions.length === 0 && (
                  <p className="m-0 text-[10px] text-[var(--jf-fg-faint)]">还没有标签，在下面新建一个。</p>
                )}
                {tags.definitions.map((tag) => {
                  const assigned = assignedIds.includes(tag.id);
                  return (
                    <div
                      key={tag.id}
                      className={`flex items-center gap-2 rounded-md border px-2 py-1.5 transition-colors ${
                        assigned
                          ? "border-[var(--jf-accent-border)] bg-[var(--jf-accent-soft)]"
                          : "border-[var(--jf-border)] bg-[var(--jf-surface-1)] hover:bg-[var(--jf-surface-2)]"
                      }`}
                    >
                      <button
                        type="button"
                        aria-label={`更换标签 ${tag.name} 的颜色`}
                        title="点击换色"
                        onClick={() => cycleColor(tag.id)}
                        className="size-3.5 shrink-0 rounded-full border border-[var(--jf-border-strong)]"
                        style={{ backgroundColor: tag.color }}
                      />
                      <button
                        type="button"
                        onClick={() => toggleTag(tag.id)}
                        className="min-w-0 flex-1 truncate text-left text-[11px] text-[var(--jf-fg)]"
                      >
                        {tag.name}
                      </button>
                      {assigned && <Check size={12} className="shrink-0 text-[var(--jf-accent)]" />}
                      <Button
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label={`删除标签 ${tag.name}`}
                        className="!size-6 !min-w-6 rounded-md text-[var(--jf-fg-faint)] hover:bg-[var(--jf-hover)] hover:text-[var(--jf-danger)]"
                        onPress={() => removeTag(tag.id)}
                      >
                        <Trash2 size={11} />
                      </Button>
                    </div>
                  );
                })}
              </div>

              <div className="border-t border-[var(--jf-border)] pt-3">
                <div className="flex items-center gap-1.5">
                  <Input
                    aria-label="新标签名称"
                    fullWidth
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                    onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addTag(); } }}
                    variant="secondary"
                    placeholder="新标签名称"
                    className="!text-[12px]"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-8 shrink-0 rounded-md px-2 text-[11px]"
                    isDisabled={!newName.trim()}
                    onPress={addTag}
                  >
                    <Plus size={12} /> 添加
                  </Button>
                </div>
                <div className="mt-2 flex items-center gap-1.5">
                  {TAG_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      aria-label={`选择颜色 ${color}`}
                      onClick={() => setNewColor(color)}
                      className={`size-4 rounded-full border transition-transform ${
                        newColor === color ? "border-[var(--jf-fg-strong)] scale-110" : "border-transparent"
                      }`}
                      style={{ backgroundColor: color }}
                    />
                  ))}
                </div>
              </div>
            </Modal.Body>
            <Modal.Footer className="!mt-4">
              <Button
                variant="ghost"
                size="sm"
                className="!text-[var(--jf-fg-muted)] hover:!bg-[var(--jf-hover)]"
                onPress={onClose}
              >
                完成
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}