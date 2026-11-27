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
                {request.paths.map((item) => (
                  <p key={item} title={item} className="m-0 truncate font-mono text-[10px] leading-5 text-[var(--jf-fg-muted)]">
                    {item}
                  </p>
                ))}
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