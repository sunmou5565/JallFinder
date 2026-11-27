import { useEffect, useRef } from "react";

export type BrowserShortcutHandlers = {
  /** 有弹窗 / 右键菜单 / 标签面板时，除 Esc 外的快捷键全部让位 */
  hasOverlay: boolean;
  canGoUp: boolean;
  canPaste: boolean;
  onCloseOverlay: () => void;
  onClearSelection: () => void;
  onSelectAll: () => void;
  onRename: () => void;
  onDelete: () => void;
  onOpen: () => void;
  onGoUp: () => void;
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
  onRefresh: () => void;
  onFocusSearch: () => void;
  onNewFolder: () => void;
  onMove: (delta: number) => void;
};

function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

/**
 * 文件浏览器的全局快捷键。刻意只绑「窗口里没有输入焦点时」生效，
 * 避免和搜索框、重命名输入框、AI 输入框抢键。
 */
export function useKeyboardShortcuts(handlers: BrowserShortcutHandlers) {
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const current = latest.current;

      if (event.key === "Escape") {
        if (current.hasOverlay) {
          event.preventDefault();
          current.onCloseOverlay();
          return;
        }
        if (isTypingTarget(event.target)) return;
        current.onClearSelection();
        return;
      }

      if (isTypingTarget(event.target)) return;
      if (event.altKey) return;

      const withModifier = event.ctrlKey || event.metaKey;

      if (withModifier) {
        switch (event.key.toLowerCase()) {
          case "a":
            if (current.hasOverlay) return;
            event.preventDefault();
            current.onSelectAll();
            return;
          case "c":
            if (current.hasOverlay) return;
            event.preventDefault();
            current.onCopy();
            return;
          case "x":
            if (current.hasOverlay) return;
            event.preventDefault();
            current.onCut();
            return;
          case "v":
            if (current.hasOverlay || !current.canPaste) return;
            event.preventDefault();
            current.onPaste();
            return;
          case "f":
            event.preventDefault();
            current.onFocusSearch();
            return;
          case "r":
            event.preventDefault();
            current.onRefresh();
            return;
          case "n":
            if (!event.shiftKey) return;
            event.preventDefault();
            current.onNewFolder();
            return;
          default:
            return;
        }
      }

      if (current.hasOverlay) return;

      switch (event.key) {
        case "F2":
          event.preventDefault();
          current.onRename();
          return;
        case "F5":
          event.preventDefault();
          current.onRefresh();
          return;
        case "Enter":
          event.preventDefault();
          current.onOpen();
          return;
        case "Delete":
          event.preventDefault();
          current.onDelete();
          return;
        case "Backspace":
          if (!current.canGoUp) return;
          event.preventDefault();
          current.onGoUp();
          return;
        case "ArrowUp":
        case "ArrowLeft":
          event.preventDefault();
          current.onMove(-1);
          return;
        case "ArrowDown":
        case "ArrowRight":
          event.preventDefault();
          current.onMove(1);
          return;
        default:
          return;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}