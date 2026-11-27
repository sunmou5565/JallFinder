import path from "node:path";
import fs from "node:fs/promises";

/** 图片 → OpenAI 兼容的多模态内容部件（data URL） */

export interface ImagePart {
  type: "image_url";
  image_url: { url: string; detail?: "auto" | "low" | "high" };
}

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]);

export function isImageFile(filePath: string): boolean {
  return IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

/** 用文件头判断真实格式：扩展名改了也能认出来，对不上就报错而不是发一堆坏数据 */
export function sniffImageMime(buffer: Buffer): string | null {
  if (buffer.length >= 8 && buffer.readUInt32BE(0) === 0x89504e47) return "image/png";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 6 && buffer.subarray(0, 3).toString("latin1") === "GIF") return "image/gif";
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString("latin1") === "RIFF" && buffer.subarray(8, 12).toString("latin1") === "WEBP") {
    return "image/webp";
  }
  if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) return "image/bmp";
  return null;
}

export async function readImagePart(target: string): Promise<ImagePart> {
  const stats = await fs.stat(target);
  if (!stats.isFile()) throw new Error("不是图片文件");
  if (stats.size > MAX_IMAGE_BYTES) {
    throw new Error(`图片过大（${(stats.size / 1024 / 1024).toFixed(1)} MB），上限 ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
  }
  const buffer = await fs.readFile(target);
  const mime = sniffImageMime(buffer);
  if (!mime) throw new Error("无法识别的图片格式（支持 PNG / JPEG / WebP / GIF / BMP）");
  return {
    type: "image_url",
    image_url: { url: `data:${mime};base64,${buffer.toString("base64")}`, detail: "auto" },
  };
}

/** 一批图片的读取结果：失败的单张只记录原因，不影响其它图片 */
export interface ImageBatch {
  parts: ImagePart[];
  notes: string[];
}

export async function readImageParts(targets: string[]): Promise<ImageBatch> {
  const parts: ImagePart[] = [];
  const notes: string[] = [];
  for (const target of targets) {
    try {
      parts.push(await readImagePart(target));
    } catch (cause) {
      notes.push(`${path.basename(target)}：${cause instanceof Error ? cause.message : "读取失败"}`);
    }
  }
  return { parts, notes };
}

export { MAX_IMAGE_BYTES };