import { useRef } from "react";
import { Button, Modal, useOverlayState } from "@heroui/react";
import type { ApprovalRequest } from "../../vite-env";

/**
 * 删除审批：批量删除合并为一次确认。
 * 关闭弹窗（Esc / 点击遮罩）等同拒绝。
 */
export function ApprovalDialog({
  request,
  onDecide,
}: {
  request: ApprovalRequest;
  onDecide: (allowed: boolean) => void;
}) {
  const decided = useRef(false);
  const decide = (allowed: boolean) => {
    if (decided.current) return;
    decided.current = true;
    onDecide(allowed);
  };
  const state = useOverlayState({
    isOpen: true,
    onOpenChange: (open) => { if (!open) decide(false); },
  });

  // 目录旁边标出「空目录 / N 项」，避免误删非空目录
  const items: { path: string; isDirectory: boolean; children?: number }[] = request.items?.length
    ? request.items
    : request.paths.map((path) => ({ path, isDirectory: false }));

  return (
    <Modal state={state}>
      <Modal.Backdrop variant="blur" isDismissable>
        <Modal.Container placement="center" size="xs">
          <Modal.Dialog className="!p-5 border border-[var(--jf-border-strong)] bg-[var(--jf-overlay)] text-[var(--jf-fg)] shadow-[0_20px_60px_rgba(0,0,0,0.35)]">
            <Modal.Header>
              <Modal.Heading className="text-[14px] font-semibold !text-[var(--jf-fg-strong)]">
                允许 AI {request.actionLabel}这些项目？
              </Modal.Heading>
            </Modal.Header>
            <Modal.Body className="!mt-2 !flex-none flex flex-col gap-2 text-[11px] !text-[var(--jf-fg-muted)]">
              <p className="m-0 leading-5">
                共 {request.paths.length} 项。永久删除不可恢复；移入回收站可从系统回收站还原。
              </p>
              <div className="max-h-40 overflow-auto rounded-md border border-[var(--jf-border)] bg-[var(--jf-surface-1)] p-2">
                {items.map((item) => {
                  const isEmptyDirectory = item.isDirectory && item.children === 0;
                  const label = !item.isDirectory
                    ? ""
                    : isEmptyDirectory
                      ? "空目录"
                      : item.children === undefined || item.children < 0
                        ? "目录"
                        : `${item.children} 项`;
                  return (
                    <div key={item.path} className="flex items-center gap-2">
                      <p title={item.path} className="m-0 min-w-0 flex-1 truncate font-mono text-[10px] leading-5 text-[var(--jf-fg-muted)]">
                        {item.path}
                      </p>
                      {label && (
                        <span
                          className={
                            isEmptyDirectory
                              ? "shrink-0 rounded border border-[var(--jf-border)] px-1 py-px text-[9px] leading-3 text-[var(--jf-fg-faint)]"
                              : "shrink-0 rounded border border-transparent bg-[var(--jf-warn-bg)] px-1 py-px text-[9px] leading-3 text-[var(--jf-warn)]"
                          }
                          title={isEmptyDirectory ? "目录是空的，删除不会丢失任何文件" : `目录里还有 ${item.children} 个直接子项`}
                        >
                          {label}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </Modal.Body>
            <Modal.Footer className="!mt-4 gap-2">
              <Button variant="ghost" size="sm" className="!text-[var(--jf-fg-muted)] hover:!bg-[var(--jf-hover)]" onPress={() => decide(false)}>
                拒绝
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="bg-[var(--jf-danger-solid)] text-white hover:opacity-90"
                onPress={() => decide(true)}
              >
                允许执行
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}