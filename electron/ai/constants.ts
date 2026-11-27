// AI 工具的共享常量：工具名、标签调色板、各类上限

export const DELETE_TOOL_NAME = "delete_entries";
export const TRASH_TOOL_NAME = "trash_entries";
export const WRITE_TOOL_NAME = "write_file";

/** 标签可选颜色（与界面 8 色调色板一致） */
export const TAG_PALETTE: Record<string, string> = {
  蓝紫: "#8da9e8",
  绿: "#7bc8a4",
  橙: "#e8b787",
  红: "#c94c58",
  紫: "#c3a1f5",
  青: "#7fc8d4",
  黄: "#d8c17d",
  灰: "#9aa5b8",
};

export const PALETTE_HELP = `颜色可用名称（${Object.keys(TAG_PALETTE).join("、")}）或 #rrggbb`;

export const MAX_HASH_BYTES = 4 * 1024 * 1024 * 1024;
export const MAX_HASH_FILES = 50;