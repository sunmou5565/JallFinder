import type { WorkspaceEntry } from "../../shared/types";

export type MediaPreviewKind = "image" | "video" | "audio" | "pdf" | "docx" | "sheet";

const mediaPreviewKinds: Record<string, MediaPreviewKind> = {
  avif: "image", bmp: "image", gif: "image", jpeg: "image", jpg: "image", png: "image", webp: "image",
  m4v: "video", mov: "video", mp4: "video", webm: "video",
  aac: "audio", flac: "audio", m4a: "audio", mp3: "audio", ogg: "audio", wav: "audio",
  pdf: "pdf",
  docx: "docx",
  xlsx: "sheet", xlsm: "sheet",
};

export function getMediaPreviewKind(entry: WorkspaceEntry | null | undefined): MediaPreviewKind | null {
  if (!entry || entry.isDirectory) return null;
  return mediaPreviewKinds[entry.extension.toLowerCase()] ?? null;
}
