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
  // 先按鼠标位置渲染（隐藏），量到尺寸后再夹进可视区。
  // HeroUI 的菜单项比外层晚一拍才撑开，所以用 ResizeObserver 持续校正，而不是只量一次。
  const [placement, setPlacement] = useState({ x: position.x, y: position.y, ready: false });

  useLayoutEffect(() => {
    const node = menuRef.current;
    if (!node) return;

    const clamp = () => {
      // offsetWidth/Height 不受入场动画的 scale 影响
      const width = node.offsetWidth || 176;
      const height = node.offsetHeight || 0;
      const maxX = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
      const maxY = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
      const nextX = Math.min(Math.max(VIEWPORT_MARGIN, position.x), maxX);
      const nextY = Math.min(Math.max(VIEWPORT_MARGIN, position.y), maxY);
      setPlacement((current) => (
        current.ready && current.x === nextX && current.y === nextY
          ? current
          : { x: nextX, y: nextY, ready: true }
      ));
    };

    clamp();
    const observer = new ResizeObserver(clamp);
    observer.observe(node);
    return () => observer.disconnect();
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