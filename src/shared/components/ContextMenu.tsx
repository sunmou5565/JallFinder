import { useEffect, useLayoutEffect, useRef, useState, type Key, type ReactNode } from "react";
import { Menu } from "@heroui/react";
import { ui } from "../../app/ui";

const VIEWPORT_MARGIN = 8;

export function ContextMenu({
  position,
  label,
  children,
  onClose,
  onAction,
}: {
  position: { x: number; y: number };
  label: string;
  children: ReactNode;
  onClose: () => void;
  onAction: (key: Key) => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  // 先按鼠标位置渲染一次（隐藏），量到实际尺寸后再夹到可视区内，避免菜单被窗口底边裁掉
  const [placement, setPlacement] = useState({ x: position.x, y: position.y, ready: false });

  useLayoutEffect(() => {
    const node = menuRef.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const maxX = Math.max(VIEWPORT_MARGIN, window.innerWidth - rect.width - VIEWPORT_MARGIN);
    const maxY = Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.height - VIEWPORT_MARGIN);
    setPlacement({
      x: Math.min(Math.max(VIEWPORT_MARGIN, position.x), maxX),
      y: Math.min(Math.max(VIEWPORT_MARGIN, position.y), maxY),
      ready: true,
    });
  }, [position.x, position.y]);

  useEffect(() => {
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      className={`${ui.contextMenuSurface} animate-context-menu-enter`}
      style={{
        left: placement.x,
        top: placement.y,
        visibility: placement.ready ? "visible" : "hidden",
        maxHeight: "calc(100vh - 16px)",
        overflowY: "auto",
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <Menu aria-label={label} className={ui.contextMenu} onAction={onAction}>
        {children}
      </Menu>
    </div>
  );
}