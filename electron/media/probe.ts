import path from "node:path";
import fs from "node:fs/promises";
import { parseIsoBmff } from "../ai/mediaProbe";

/** 能被自研 ISO BMFF 解析器读元数据的容器（R3D / BRAW / MXF 需要专用 SDK） */
export const PROBE_CONTAINERS = new Set(["mp4", "mov", "m4v", "m4a"]);

export interface ProbedMedia {
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
  supported: boolean;
  note?: string;
  container?: string;
  durationSeconds?: number | null;
  timecode?: string;
  tracks?: number;
  video?: { codec: string; codecName: string; width?: number; height?: number; fps?: number } | null;
  audio?: { codec: string; codecName: string; channels?: number; sampleRate?: number } | null;
}

/**
 * 读取媒体文件元数据：先读文件头（moov 前置的 faststart 文件），
 * 再回退到文件尾（moov 在尾部的常见情况）。失败不抛错，返回 supported: false。
 */
export async function probeMediaFile(target: string): Promise<ProbedMedia> {
  const stats = await fs.lstat(target, { bigint: true });
  if (stats.isDirectory()) throw new Error("这是一个目录，请指向媒体文件");
  const extension = path.extname(target).slice(1).toLowerCase();
  const base: ProbedMedia = {
    path: target,
    name: path.basename(target),
    size: Number(stats.size),
    modifiedAt: stats.mtime.toISOString(),
    supported: false,
  };
  if (!PROBE_CONTAINERS.has(extension)) {
    return { ...base, note: "目前只解析 MP4 / MOV / M4V / M4A 容器（R3D、BRAW 等需专用 SDK）" };
  }
  const totalSize = Number(stats.size);
  const handle = await fs.open(target, "r");
  try {
    const headSize = Math.min(totalSize, 16 * 1024 * 1024);
    const head = Buffer.alloc(headSize);
    await handle.read(head, 0, headSize, 0);
    let metadata = parseIsoBmff(head, extension);
    if (!metadata && totalSize > headSize) {
      const tailSize = Math.min(totalSize, 32 * 1024 * 1024);
      const tail = Buffer.alloc(tailSize);
      await handle.read(tail, 0, tailSize, totalSize - tailSize);
      metadata = parseIsoBmff(tail, extension);
    }
    if (!metadata) return { ...base, note: "未能解析 moov 结构（文件可能损坏或使用了特殊封装）" };
    return { ...base, supported: true, ...metadata };
  } finally {
    await handle.close();
  }
}