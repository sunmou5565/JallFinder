/**
 * 拖放用的共享工具：内部拖动用自定义 MIME 带上绝对路径，
 * 从系统拖进来则读 DataTransfer.files，再由 preload 换成路径。
 */

export const DRAG_MIME = "application/x-jallfinder-paths";

/** 把路径写进 drag payload；text/plain 作为兜底（拖到别的应用里也有一点意义） */
export function setDragPaths(dataTransfer: DataTransfer, paths: string[]) {
  dataTransfer.setData(DRAG_MIME, JSON.stringify(paths));
  dataTransfer.setData("text/plain", paths.join("\n"));
  dataTransfer.effectAllowed = "copyMove";
}

export function readDragPaths(dataTransfer: DataTransfer): string[] {
  let raw = "";
  try {
    raw = dataTransfer.getData(DRAG_MIME);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
  } catch {
    return [];
  }
}

/** 这一拖是否带着系统文件（从资源管理器拖进来） */
export function hasExternalFiles(dataTransfer: DataTransfer): boolean {
  try {
    return Array.from(dataTransfer.types).includes("Files");
  } catch {
    return false;
  }
}

export function canAcceptDrop(dataTransfer: DataTransfer): boolean {
  return hasExternalFiles(dataTransfer) || Array.from(dataTransfer.types).includes(DRAG_MIME);
}

/** 拖放时统一决定是复制还是移动 */
export function resolveDropOperation(options: { internal: boolean; ctrlKey: boolean; shiftKey: boolean }): "copy" | "cut" {
  if (options.internal) return options.ctrlKey ? "copy" : "cut";
  return options.shiftKey ? "cut" : "copy";
}