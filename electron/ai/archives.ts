import path from "node:path";
import fs from "node:fs/promises";
import { openZip } from "./zip";

/**
 * 压缩包目录清单。只认 ZIP 家族（zip / jar / war / 7z 容器里的 zip 都不是 zip），
 * RAR / 7z 只给明确提示，不做半吊子解析。
 */

const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const DEFAULT_LIMIT = 300;

export interface ArchiveEntry {
  name: string;
  size: number;
  compressed: number;
  directory: boolean;
}

export interface ArchiveListing {
  path: string;
  format: string;
  total: number;
  truncated: boolean;
  entries: ArchiveEntry[];
  note?: string;
}

const SEVEN_ZIP_MAGIC = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);

export function archiveFormatOf(buffer: Buffer): "zip" | "rar" | "7z" | "gzip" | "unknown" {
  if (buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50) return "zip";
  if (buffer.length >= 4 && buffer.toString("latin1", 0, 2) === "PK") return "zip";
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString("latin1") === "Rar!") return "rar";
  if (buffer.length >= 6 && buffer.subarray(0, 6).equals(SEVEN_ZIP_MAGIC)) return "7z";
  if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) return "gzip";
  return "unknown";
}

export async function listArchive(target: string, options: { limit?: number } = {}): Promise<ArchiveListing> {
  const stats = await fs.stat(target);
  if (!stats.isFile()) throw new Error("不是文件");
  if (stats.size > MAX_ARCHIVE_BYTES) {
    throw new Error(`压缩包过大（${Math.round(stats.size / 1024 / 1024)} MB），超过 ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB 上限`);
  }
  const buffer = await fs.readFile(target);
  const format = archiveFormatOf(buffer);
  if (format === "rar" || format === "7z") {
    throw new Error(`${format.toUpperCase()} 压缩包暂不支持直接读取，请先解压或用系统工具查看`);
  }
  if (format === "gzip") {
    throw new Error("这是 gzip 单文件压缩，不是 ZIP 压缩包；请直接读取解压后的文件");
  }
  if (format !== "zip") throw new Error("不是有效的 ZIP 压缩包");

  const zip = openZip(buffer);
  const limit = Math.max(1, Math.min(2000, options.limit ?? DEFAULT_LIMIT));
  const files = zip.entries.filter((entry) => !entry.name.endsWith("/"));
  const directories = zip.entries.length - files.length;
  const selected = files
    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }))
    .slice(0, limit);
  const totalBytes = files.reduce((sum, entry) => sum + entry.uncompressedSize, 0);

  return {
    path: target,
    format: "zip",
    total: files.length,
    truncated: files.length > selected.length,
    entries: selected.map((entry) => ({
      name: entry.name,
      size: entry.uncompressedSize,
      compressed: entry.compressedSize,
      directory: false,
    })),
    note: `共 ${files.length} 个文件、${directories} 个目录，解压后约 ${(totalBytes / 1024 / 1024).toFixed(1)} MB${files.length > selected.length ? `（仅列出前 ${selected.length} 个）` : ""}`,
  };
}

export { MAX_ARCHIVE_BYTES };