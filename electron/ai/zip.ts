import { inflateRawSync } from "node:zlib";

/**
 * 极简 ZIP 读取器（只支持读取，用于 DOCX / XLSX / PPTX 这类 OOXML 包）。
 * 数据来自中央目录，条目内容按需解压，避免把整包展开到内存里。
 */

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const ZIP64_EXTRA_ID = 0x0001;

export interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface ZipArchive {
  /** 全部条目名（按中央目录顺序） */
  names: string[];
  /** 条目元数据（目录列表用） */
  entries: ZipEntry[];
  has: (name: string) => boolean;
  /** 读取条目内容；不存在返回 null */
  read: (name: string) => Buffer | null;
}

function findEndOfCentralDirectory(buffer: Buffer) {
  const minimum = Math.max(0, buffer.length - 0xffff - 22);
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  return -1;
}

/** ZIP64 扩展字段里读取两段 8 字节大小 / 偏移 */
function readZip64Extras(extra: Buffer) {
  let offset = 0;
  while (offset + 4 <= extra.length) {
    const id = extra.readUInt16LE(offset);
    const size = extra.readUInt16LE(offset + 2);
    if (id === ZIP64_EXTRA_ID) {
      const values: number[] = [];
      let cursor = offset + 4;
      while (cursor + 8 <= offset + 4 + size) {
        const value = Number(extra.readBigUInt64LE(cursor));
        values.push(value);
        cursor += 8;
      }
      return values;
    }
    offset += 4 + size;
  }
  return [];
}

function readEntries(buffer: Buffer): ZipEntry[] {
  const eocd = findEndOfCentralDirectory(buffer);
  if (eocd < 0) throw new Error("不是有效的压缩包（找不到 ZIP 目录）");
  const total = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (centralOffset >= buffer.length) throw new Error("压缩包目录已损坏");

  const entries: ZipEntry[] = [];
  let cursor = centralOffset;
  for (let index = 0; index < total; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) break;
    const flags = buffer.readUInt16LE(cursor + 8);
    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    let compressedSize = buffer.readUInt32LE(cursor + 20);
    let uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    let localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    const rawName = buffer.subarray(cursor + 46, cursor + 46 + nameLength);
    const extra = buffer.subarray(cursor + 46 + nameLength, cursor + 46 + nameLength + extraLength);

    // 大小或偏移为 0xFFFFFFFF 时真实值在 ZIP64 扩展字段里
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      const values = readZip64Extras(extra);
      let valueIndex = 0;
      if (uncompressedSize === 0xffffffff) { uncompressedSize = values[valueIndex] ?? 0; valueIndex += 1; }
      if (compressedSize === 0xffffffff) { compressedSize = values[valueIndex] ?? 0; valueIndex += 1; }
      if (localHeaderOffset === 0xffffffff) localHeaderOffset = values[valueIndex] ?? 0;
    }

    // 通用标志位 11 = 文件名为 UTF-8；OOXML 条目名都是 ASCII
    const name = flags & 0x0800 ? rawName.toString("utf8") : rawName.toString("latin1");
    entries.push({ name, compressionMethod, compressedSize, uncompressedSize, localHeaderOffset });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function openZip(buffer: Buffer): ZipArchive {
  const entries = readEntries(buffer);
  const index = new Map(entries.map((entry) => [entry.name, entry]));
  return {
    names: entries.map((entry) => entry.name),
    entries,
    has: (name) => index.has(name),
    read: (name) => {
      const entry = index.get(name);
      if (!entry) return null;
      const local = entry.localHeaderOffset;
      if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== LOCAL_SIGNATURE) {
        throw new Error(`压缩包条目损坏：${name}`);
      }
      const nameLength = buffer.readUInt16LE(local + 26);
      const extraLength = buffer.readUInt16LE(local + 28);
      const start = local + 30 + nameLength + extraLength;
      const data = buffer.subarray(start, start + entry.compressedSize);
      if (entry.compressionMethod === 0) return Buffer.from(data);
      if (entry.compressionMethod === 8) {
        const inflated = inflateRawSync(data);
        return entry.uncompressedSize > 0 && inflated.length !== entry.uncompressedSize
          ? inflated.subarray(0, entry.uncompressedSize)
          : inflated;
      }
      throw new Error(`不支持的压缩方式（${entry.compressionMethod}）：${name}`);
    },
  };
}