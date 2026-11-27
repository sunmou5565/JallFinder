import type { MediaInfo } from "./types";

/** 影视工作流常见格式分类（用于图标、徽标、统计口径） */
export const VIDEO_EXTENSIONS = [
  "mp4", "mov", "m4v", "mkv", "avi", "webm", "mxf", "braw", "r3d", "ari",
  "mts", "m2ts", "mpg", "mpeg", "wmv", "ts", "dng",
] as const;

export const AUDIO_EXTENSIONS = ["mp3", "wav", "flac", "aac", "m4a", "ogg", "aif", "aiff", "caf", "opus"] as const;

export const IMAGE_EXTENSIONS = [
  "jpg", "jpeg", "png", "webp", "gif", "bmp", "avif", "tif", "tiff",
  "psd", "ai", "eps", "exr", "hdr", "dpx", "svg", "raw", "cr2", "nef", "arw",
] as const;

/** 工程 / 时间线 / LUT 一类「不是媒体但也属于项目文件」的格式 */
export const PROJECT_EXTENSIONS = [
  "aep", "aepx", "prproj", "drp", "fcpxml", "edl", "aaf", "otio",
  "blend", "c4d", "hip", "nk", "nc", "mogrt", "cube", "3dl", "xml",
] as const;

export const SUBTITLE_EXTENSIONS = ["srt", "ass", "ssa", "vtt"] as const;

/** AI 能直接看图的范围（多模态接口只认这几种格式） */
export const AI_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp"] as const;

const AI_IMAGE_SET = new Set<string>(AI_IMAGE_EXTENSIONS);

export function isAiImageExtension(extension: string) {
  return AI_IMAGE_SET.has(extension.toLowerCase());
}

/** 自研解析器能读元数据的容器（其它格式只能靠系统解码取首帧） */
export const PROBEABLE_EXTENSIONS = new Set(["mp4", "mov", "m4v", "m4a"]);

export type FileKind = "video" | "audio" | "image" | "project" | "subtitle" | "other";

const VIDEO_SET = new Set<string>(VIDEO_EXTENSIONS);
const AUDIO_SET = new Set<string>(AUDIO_EXTENSIONS);
const IMAGE_SET = new Set<string>(IMAGE_EXTENSIONS);
const PROJECT_SET = new Set<string>(PROJECT_EXTENSIONS);
const SUBTITLE_SET = new Set<string>(SUBTITLE_EXTENSIONS);

export function fileKind(extension: string): FileKind {
  const ext = extension.toLowerCase();
  if (VIDEO_SET.has(ext)) return "video";
  if (AUDIO_SET.has(ext)) return "audio";
  if (IMAGE_SET.has(ext)) return "image";
  if (PROJECT_SET.has(ext)) return "project";
  if (SUBTITLE_SET.has(ext)) return "subtitle";
  return "other";
}

export function isMediaKind(kind: FileKind) {
  return kind === "video" || kind === "audio";
}

/** 元数据请求去重缓存：同一路径只问主进程一次 */
const infoCache = new Map<string, Promise<MediaInfo | null>>();
const INFO_CACHE_LIMIT = 600;

export function getMediaInfo(filePath: string): Promise<MediaInfo | null> {
  const cached = infoCache.get(filePath);
  if (cached) return cached;
  const request = window.workspaceApi.mediaInfo(filePath).catch(() => null);
  if (infoCache.size >= INFO_CACHE_LIMIT) {
    const oldest = infoCache.keys().next().value;
    if (oldest !== undefined) infoCache.delete(oldest);
  }
  infoCache.set(filePath, request);
  return request;
}

/** 秒 → 1:23 或 1:02:03（影视习惯不显示毫秒） */
export function formatDuration(seconds?: number | null) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`;
}

/** 分辨率 → 行业叫法（4K / 1080p …），无法归类时给像素尺寸 */
export function resolutionLabel(width?: number, height?: number) {
  if (!width || !height) return "";
  const longEdge = Math.max(width, height);
  if (longEdge >= 7600) return "8K";
  if (longEdge >= 3800) return "4K";
  if (longEdge >= 2500) return "2.5K";
  if (longEdge >= 1900) return "1080p";
  if (longEdge >= 1200) return "720p";
  return `${width}×${height}`;
}

/** 卡片上的媒体徽标文案：「02:31 · 4K」 */
export function mediaBadgeText(info: MediaInfo | null, kind: FileKind) {
  if (!info) return "";
  const duration = formatDuration(info.durationSeconds ?? null);
  if (kind === "audio") return duration;
  const resolution = resolutionLabel(info.video?.width, info.video?.height);
  return [duration, resolution].filter(Boolean).join(" · ");
}