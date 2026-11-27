import { Button, Input, Modal, useOverlayState } from "@heroui/react";
import type { WorkspaceEntry } from "../../shared/types";

export type ActionDialogRequest =
  | { kind: "rename-workspace"; path: string; name: string; value: string }
  | { kind: "rename-entry"; entry: WorkspaceEntry; value: string }
  | { kind: "create-entry"; entryKind: "file" | "directory"; value: string; directory?: string }
  | { kind: "delete-entry"; entry: WorkspaceEntry }
  | { kind: "delete-entries"; entries: WorkspaceEntry[] };

export function ActionDialog({
  request,
  value,
  error,
  isWorking,
  onValueChange,
  onClose,
  onConfirm,
}: {
  request: ActionDialogRequest | null;
  value: string;
  error: string;
  isWorking: boolean;
  onValueChange: (value: string) => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const state = useOverlayState({ isOpen: Boolean(request), onOpenChange: (isOpen) => { if (!isOpen) onClose(); } });

  if (!request) return null;

  const isDelete = request.kind === "delete-entry" || request.kind === "delete-entries";
  const title = request.kind === "rename-workspace"
    ? "重命名工作区"
    : request.kind === "rename-entry"
      ? "重命名"
      : request.kind === "create-entry"
        ? request.entryKind === "file" ? "新建文件" : "新建文件夹"
        : "移入回收站？";

  return (
    <Modal state={state}>
      <Modal.Backdrop variant="blur" isDismissable={!isWorking}>
        <Modal.Container placement="center" size="xs">
          <Modal.Dialog className="!p-5 border border-[var(--jf-border-strong)] bg-[var(--jf-overlay)] text-[var(--jf-fg)] shadow-[0_20px_60px_rgba(0,0,0,0.35)]">
            <Modal.Header>
              <Modal.Heading className="text-[14px] font-semibold !text-[var(--jf-fg-strong)]">{title}</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="!mt-2 !flex-none flex flex-col gap-2 text-[11px] !text-[var(--jf-fg-muted)]">
              {request.kind === "rename-workspace" ? (
                <>
                  <p className="m-0 leading-5 text-[var(--jf-fg-muted)]">更改侧边栏显示名称，不会移动或重命名磁盘文件夹。</p>
                  <Input
                    autoFocus
                    aria-label="工作区名称"
                    fullWidth
                    value={value}
                    onChange={(event) => onValueChange(event.target.value)}
                    variant="secondary"
                    placeholder="工作区名称"
                  />
                </>
              ) : request.kind === "rename-entry" ? (
                <Input
                  autoFocus
                  aria-label="新名称"
                  fullWidth
                  value={value}
                  onChange={(event) => onValueChange(event.target.value)}
                  variant="secondary"
                  placeholder={request.entry.name}
                />
              ) : request.kind === "create-entry" ? (
                <Input
                  autoFocus
                  aria-label={request.entryKind === "file" ? "文件名" : "文件夹名称"}
                  fullWidth
                  value={value}
                  onChange={(event) => onValueChange(event.target.value)}
                  variant="secondary"
                  placeholder={request.entryKind === "file" ? "例如：notes.txt" : "文件夹名称"}
                />
              ) : request.kind === "delete-entry" ? (
                <p className="m-0 leading-5 text-[var(--jf-fg-muted)]">“{request.entry.name}”将移到系统回收站，可从回收站恢复。</p>
              ) : (
                <p className="m-0 leading-5 text-[var(--jf-fg-muted)]">选中的 {request.entries.length} 个项目将移到系统回收站，可从回收站恢复。</p>
              )}
              {error && <p className="m-0 text-[var(--jf-danger)]">{error}</p>}
            </Modal.Body>
            <Modal.Footer className="!mt-4 gap-2">
              <Button variant="ghost" size="sm" className="!text-[var(--jf-fg-muted)] hover:!bg-[var(--jf-hover)]" isDisabled={isWorking} onPress={onClose}>取消</Button>
              <Button
                variant={isDelete ? "secondary" : "primary"}
                size="sm"
                className={isDelete ? "bg-[var(--jf-danger-solid)] text-white hover:opacity-90" : ""}
                isPending={isWorking}
                onPress={onConfirm}
              >
                {request.kind === "rename-workspace" || request.kind === "rename-entry" ? "保存" : request.kind === "create-entry" ? "创建" : "移入回收站"}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
