/**
 * 最小可用的 CFB（Compound File Binary / OLE2）读取器。
 * Word 97 / Excel 97 / PowerPoint 97 等旧版 Office 文件都是这种容器，
 * 内部按「流」存放正文（WordDocument / Workbook / PowerPoint Document…）。
 */

const SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const END_OF_CHAIN = 0xfffffffe;
const FREE_SECTOR = 0xffffffff;
const NO_STREAM = 0xffffffff;

interface DirectoryEntry {
  name: string;
  type: number;
  startSector: number;
  size: number;
}

export interface CfbReader {
  names: string[];
  has: (name: string) => boolean;
  read: (name: string) => Buffer | null;
}

export function isCompoundFile(buffer: Buffer): boolean {
  return buffer.length >= 512 && buffer.subarray(0, 8).equals(SIGNATURE);
}

export function openCompoundFile(buffer: Buffer): CfbReader {
  if (!isCompoundFile(buffer)) throw new Error("不是 OLE2 复合文档");

  const sectorShift = buffer.readUInt16LE(0x1e);
  if (sectorShift !== 9 && sectorShift !== 12) throw new Error("复合文档扇区大小无效");
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << buffer.readUInt16LE(0x20);
  const fatCount = buffer.readUInt32LE(0x2c);
  const firstDirectorySector = buffer.readUInt32LE(0x30);
  const miniStreamCutoff = buffer.readUInt32LE(0x38);
  const firstMiniFatSector = buffer.readUInt32LE(0x3c);
  const miniFatCount = buffer.readUInt32LE(0x40);
  const firstDifatSector = buffer.readUInt32LE(0x44);
  const difatCount = buffer.readUInt32LE(0x48);

  const sectorOffset = (sectorId: number) => (sectorId + 1) * sectorSize;
  const sliceSector = (sectorId: number) => {
    const start = sectorOffset(sectorId);
    if (start >= buffer.length) return Buffer.alloc(0);
    return buffer.subarray(start, Math.min(start + sectorSize, buffer.length));
  };

  // DIFAT：头部 109 项 + 后续 DIFAT 扇区链
  const fatSectorIds: number[] = [];
  for (let index = 0; index < 109 && fatSectorIds.length < fatCount; index += 1) {
    const value = buffer.readUInt32LE(0x4c + index * 4);
    if (value !== FREE_SECTOR && value !== END_OF_CHAIN) fatSectorIds.push(value);
  }
  let difatSector = firstDifatSector;
  let difatGuard = 0;
  while (
    difatSector !== END_OF_CHAIN &&
    difatSector !== FREE_SECTOR &&
    difatSector !== NO_STREAM &&
    difatGuard < difatCount + 4 &&
    fatSectorIds.length < fatCount
  ) {
    const sector = sliceSector(difatSector);
    const perSector = sectorSize / 4 - 1;
    for (let index = 0; index < perSector && fatSectorIds.length < fatCount; index += 1) {
      const value = sector.readUInt32LE(index * 4);
      if (value !== FREE_SECTOR) fatSectorIds.push(value);
    }
    difatSector = sector.readUInt32LE(perSector * 4);
    difatGuard += 1;
  }

  const fat: number[] = [];
  for (const sectorId of fatSectorIds) {
    const sector = sliceSector(sectorId);
    for (let offset = 0; offset + 4 <= sector.length; offset += 4) fat.push(sector.readUInt32LE(offset));
  }
  if (fat.length === 0) throw new Error("复合文档缺少 FAT");

  /** 沿 FAT 链收集扇区内容 */
  const readChain = (startSector: number, length: number) => {
    const chunks: Buffer[] = [];
    let sector = startSector;
    let guard = 0;
    let remaining = length;
    while (sector < fat.length && guard < fat.length + 8 && remaining > 0) {
      const data = sliceSector(sector);
      if (data.length === 0) break;
      chunks.push(data.subarray(0, Math.min(data.length, remaining)));
      remaining -= data.length;
      const next = fat[sector];
      if (next === undefined || next === END_OF_CHAIN || next === FREE_SECTOR) break;
      sector = next;
      guard += 1;
    }
    return Buffer.concat(chunks).subarray(0, length);
  };

  // 目录流
  const directoryData = readChain(firstDirectorySector, Number.MAX_SAFE_INTEGER);
  const entries: DirectoryEntry[] = [];
  for (let offset = 0; offset + 128 <= directoryData.length; offset += 128) {
    const nameLength = directoryData.readUInt16LE(offset + 0x40);
    const type = directoryData[offset + 0x42];
    if (type === 0) continue;
    const rawName = directoryData.subarray(offset, offset + Math.max(0, Math.min(64, nameLength - 2)));
    const name = rawName.toString("utf16le").replace(/\0+$/, "");
    entries.push({
      name,
      type,
      startSector: directoryData.readUInt32LE(offset + 0x74),
      size: Number(directoryData.readBigUInt64LE(offset + 0x78) & 0xffffffffn),
    });
  }
  const root = entries.find((entry) => entry.type === 5);

  // 迷你流（小于 cutoff 的流放在这里）与迷你 FAT
  const miniStream = root && root.size > 0 ? readChain(root.startSector, root.size) : Buffer.alloc(0);
  const miniFat: number[] = [];
  if (miniFatCount > 0) {
    const miniFatData = readChain(firstMiniFatSector, miniFatCount * sectorSize);
    for (let offset = 0; offset + 4 <= miniFatData.length; offset += 4) miniFat.push(miniFatData.readUInt32LE(offset));
  }

  const readMiniChain = (startSector: number, length: number) => {
    const chunks: Buffer[] = [];
    let sector = startSector;
    let guard = 0;
    let remaining = length;
    while (guard < miniFat.length + 8 && remaining > 0) {
      const start = sector * miniSectorSize;
      if (start >= miniStream.length) break;
      const data = miniStream.subarray(start, Math.min(start + miniSectorSize, miniStream.length));
      chunks.push(data.subarray(0, Math.min(data.length, remaining)));
      remaining -= data.length;
      const next = miniFat[sector];
      if (next === undefined || next === END_OF_CHAIN || next === FREE_SECTOR) break;
      sector = next;
      guard += 1;
    }
    return Buffer.concat(chunks).subarray(0, length);
  };

  const byName = new Map(entries.filter((entry) => entry.type === 2).map((entry) => [entry.name.toLowerCase(), entry]));

  return {
    names: entries.filter((entry) => entry.type === 2).map((entry) => entry.name),
    has: (name) => byName.has(name.toLowerCase()),
    read: (name) => {
      const entry = byName.get(name.toLowerCase());
      if (!entry) return null;
      if (entry.size === 0) return Buffer.alloc(0);
      return entry.size < miniStreamCutoff ? readMiniChain(entry.startSector, entry.size) : readChain(entry.startSector, entry.size);
    },
  };
}