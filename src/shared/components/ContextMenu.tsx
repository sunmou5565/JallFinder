import { useEffect, useRef, type Key, type ReactNode } from "react";
import { Menu } from "@heroui/react";
import { ui } from "../../app/ui";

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
      style={{ left: position.x, top: position.y }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <Menu aria-label={label} className={ui.contextMenu} onAction={onAction}>
        {children}
      </Menu>
    </div>
  );
}
