/**
 * 应用自己维护的元数据目录：界面与 AI 工具里都不显示，
 * 否则工作区根目录会莫名多出一个 .jallfinder（标签数据）。
 */

const HIDDEN_DIRECTORY_NAMES = new Set([".jallfinder", ".af"]);

/** 是否属于「内部目录」（大小写不敏感，兼容 Windows） */
export function isHiddenEntryName(name: string): boolean {
  return HIDDEN_DIRECTORY_NAMES.has(name.toLowerCase());
}

/** 从目录项里滤掉内部目录 */
export function isHiddenDirent(dirent: { name: string; isDirectory(): boolean }): boolean {
  return dirent.isDirectory() && isHiddenEntryName(dirent.name);
}