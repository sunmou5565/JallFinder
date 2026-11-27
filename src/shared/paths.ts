export function leafName(directoryPath: string) {
  return directoryPath.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || directoryPath;
}

export function parentPath(directoryPath: string) {
  const trimmed = directoryPath.replace(/[\\/]+$/, "");
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed}\\`;
  const divider = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (divider < 0) return directoryPath;
  if (divider === 2 && /^[A-Za-z]:[\\/]/.test(trimmed)) return trimmed.slice(0, 3);
  if (divider === 0) return trimmed.slice(0, 1);
  return trimmed.slice(0, divider);
}

export function isPathInside(rootPath: string, candidatePath: string) {
  if (!candidatePath) return false;
  const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLocaleLowerCase();
  const root = normalize(rootPath);
  const candidate = normalize(candidatePath);
  return candidate === root || candidate.startsWith(`${root}/`) || (root === "" && candidate.startsWith("/"));
}

export function relativeParentPath(rootPath: string, entryPath: string) {
  const root = rootPath.replace(/[\\/]+$/, "");
  const parent = parentPath(entryPath);
  const relative = parent.slice(root.length).replace(/^[\\/]+/, "").replace(/\\/g, "/");
  return relative || "工作区根目录";
}

export function isValidEntryName(name: string) {
  return name.trim().length > 0 && name !== "." && name !== ".." && !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !/[. ]$/.test(name);
}

/** 相对工作区根的键（统一用 / 分隔，便于跨平台存取） */
export function workspaceRelativeKey(rootPath: string, entryPath: string) {
  const root = rootPath.replace(/[\\/]+$/, "");
  const relative = entryPath.slice(root.length).replace(/^[\\/]+/, "");
  return relative.replace(/\\/g, "/");
}
