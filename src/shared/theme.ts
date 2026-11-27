import type { AccentId, ThemeMode } from "./types";

export interface ModeOption {
  id: ThemeMode;
  label: string;
  /** 色卡示意 */
  swatch: string;
}

export interface AccentOption {
  id: AccentId;
  label: string;
  /** 亮色模式下的示意色 */
  swatchLight: string;
  /** 暗色模式下的示意色 */
  swatchDark: string;
}

export const MODE_OPTIONS: ModeOption[] = [
  { id: "system", label: "跟随系统", swatch: "linear-gradient(135deg, #2b3444, #e9edf4)" },
  { id: "dark", label: "深色", swatch: "#2b3444" },
  { id: "light", label: "亮色", swatch: "#e9edf4" },
];

export const ACCENT_OPTIONS: AccentOption[] = [
  { id: "default", label: "默认", swatchLight: "#3f5c92", swatchDark: "#93aed8" },
  { id: "midnight", label: "午夜蓝", swatchLight: "#2f4c8f", swatchDark: "#3a56b8" },
  { id: "forest", label: "森林", swatchLight: "#2f7a45", swatchDark: "#3f7a36" },
  { id: "amber", label: "暖阳", swatchLight: "#8f6519", swatchDark: "#8f6519" },
  { id: "violet", label: "紫罗兰", swatchLight: "#6b46ad", swatchDark: "#6b46ad" },
  { id: "magenta", label: "品红", swatchLight: "#a83271", swatchDark: "#a83271" },
];

export const MODE_IDS = MODE_OPTIONS.map((option) => option.id);
export const ACCENT_IDS = ACCENT_OPTIONS.map((option) => option.id);

export interface ResolvedTheme {
  /** 最终明暗 */
  mode: "dark" | "light";
  accent: AccentId;
}

/** 「跟随系统」解析成具体明暗；颜色主题原样保留 */
export function resolveTheme(mode: ThemeMode, systemPrefersDark: boolean): ResolvedTheme {
  if (mode === "system") return { mode: systemPrefersDark ? "dark" : "light", accent: "default" };
  return { mode, accent: "default" };
}

/** 组合解析：明暗 + 颜色主题 */
export function resolveAppearance(mode: ThemeMode, accent: AccentId, systemPrefersDark: boolean): ResolvedTheme {
  const resolvedMode: "dark" | "light" = mode === "system"
    ? (systemPrefersDark ? "dark" : "light")
    : mode;
  return { mode: resolvedMode, accent };
}

/** 把外观写到 documentElement（data-mode / data-accent + color-scheme + HeroUI 的 dark 类） */
export function applyThemeToDocument(resolved: ResolvedTheme) {
  document.documentElement.dataset.mode = resolved.mode;
  document.documentElement.dataset.accent = resolved.accent;
  document.documentElement.style.colorScheme = resolved.mode;
  document.documentElement.classList.toggle("dark", resolved.mode === "dark");
}

/** 旧版单一 theme 字段 → (mode, accent) */
export function migrateLegacyTheme(theme: string | undefined): { mode: ThemeMode; accent: AccentId } {
  switch (theme) {
    case "light": return { mode: "light", accent: "default" };
    case "dark": return { mode: "dark", accent: "default" };
    case "midnight":
    case "forest":
    case "amber":
    case "violet":
    case "magenta":
      return { mode: "dark", accent: theme as AccentId };
    default:
      return { mode: "system", accent: "default" };
  }
}