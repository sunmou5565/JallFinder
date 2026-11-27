import type { CfbReader } from "./cfb";

/**
 * 旧版 Office（Word 97-2003 / Excel 97-2003 / PowerPoint 97-2003）正文提取。
 * 都是 OLE2 复合文档里的二进制格式，这里只做「读文字」这一件事：
 * Word 走 FIB 的片段表，Excel 走 BIFF8 记录，PowerPoint 走记录树的文本原子。
 */

const RT_TEXT_CHARS_ATOM = 0x0fa0;
const RT_TEXT_BYTES_ATOM = 0x0fa8;

/** CP1252 与 latin1 的差异区（0x80–0x9F） */
const CP1252_HIGH: Record<number, string> = {
  0x80: "€", 0x82: "‚", 0x83: "ƒ", 0x84: "„", 0x85: "…", 0x86: "†", 0x87: "‡",
  0x88: "ˆ", 0x89: "‰", 0x8a: "Š", 0x8b: "‹", 0x8c: "Œ", 0x8e: "Ž", 0x91: "‘",
  0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•", 0x96: "–", 0x97: "—", 0x98: "˜",
  0x99: "™", 0x9a: "š", 0x9b: "›", 0x9c: "œ", 0x9e: "ž", 0x9f: "Ÿ",
};

function decodeCp1252(buffer: Buffer): string {
  let out = "";
  for (const byte of buffer) out += CP1252_HIGH[byte] ?? String.fromCharCode(byte);
  return out;
}

/** Word 正文里的特殊控制符 → 可读文本 */
function tidyWordText(text: string): string {
  let value = text;
  // 域代码：\x13 指令 \x14 结果 \x15 —— 只留结果
  value = value.replace(/\x13[^\x14\x15]*\x14/g, "").replace(/\x13[^\x14\x15]*\x15/g, "");
  value = value
    .replace(/\x15/g, "")
    .replace(/[\x07\x0b\x0c\r]/g, "\n")
    .replace(/\x1e/g, "-")
    .replace(/[\x00-\x08\x0e-\x1f]/g, "")
    .replace(/\n{3,}/g, "\n\n");
  return value.trim();
}

interface FibPairs {
  fcClx: number;
  lcbClx: number;
  complex: boolean;
  tableName: string;
}

function readFib(word: Buffer): FibPairs | null {
  if (word.length < 0x40 || word.readUInt16LE(0) !== 0xa5ec) return null;
  const flags = word.readUInt16LE(0x0a);
  const complex = (flags & 0x0004) !== 0;
  const tableName = (flags & 0x0200) !== 0 ? "1Table" : "0Table";

  const cswOffset = 0x20;
  if (cswOffset + 2 > word.length) return null;
  const csw = word.readUInt16LE(cswOffset);
  const cslwOffset = cswOffset + 2 + csw * 2;
  if (cslwOffset + 2 > word.length) return null;
  const cslw = word.readUInt16LE(cslwOffset);
  const pairsCountOffset = cslwOffset + 2 + cslw * 4;
  if (pairsCountOffset + 2 > word.length) return null;
  const pairsOffset = pairsCountOffset + 2;
  // fibRgFcLcb97 里 fcClx / lcbClx 是第 34 对（0 基 33）
  const clxEntry = pairsOffset + 33 * 8;
  if (clxEntry + 8 > word.length) return null;
  return {
    fcClx: word.readUInt32LE(clxEntry),
    lcbClx: word.readUInt32LE(clxEntry + 4),
    complex,
    tableName,
  };
}

/** Clx → 片段表：把 CP 区间映射到 WordDocument 流里的字节偏移 */
function readWordPieces(clx: Buffer, word: Buffer): string {
  let offset = 0;
  while (offset < clx.length && clx[offset] === 0x01) {
    const size = clx.readUInt16LE(offset + 1);
    offset += 3 + size;
  }
  if (offset + 5 > clx.length || clx[offset] !== 0x02) return "";
  const plcSize = clx.readUInt32LE(offset + 1);
  const plc = clx.subarray(offset + 5, Math.min(clx.length, offset + 5 + plcSize));
  if (plc.length < 16) return "";
  const pieces = Math.floor((plc.length - 4) / 12);
  const countPositions = pieces + 1;
  const positions: number[] = [];
  for (let index = 0; index < countPositions; index += 1) positions.push(plc.readUInt32LE(index * 4));

  let text = "";
  for (let index = 0; index < pieces; index += 1) {
    const characters = positions[index + 1] - positions[index];
    if (characters <= 0) continue;
    const pcdOffset = countPositions * 4 + index * 8;
    if (pcdOffset + 8 > plc.length) break;
    const rawFc = plc.readUInt32LE(pcdOffset + 2);
    const compressed = (rawFc & 0x40000000) !== 0;
    const fc = rawFc & 0x3fffffff;
    if (compressed) {
      // 压缩存储：偏移按 2 字节对齐存放
      const start = fc / 2;
      text += decodeCp1252(word.subarray(start, start + characters));
    } else {
      text += word.subarray(fc, fc + characters * 2).toString("utf16le");
    }
  }
  return text;
}

/** 兜底：FIB 结构不认识时，直接从流里捞可读的 UTF-16 片段 */
function heuristicWordText(word: Buffer): string {
  const runs: string[] = [];
  let current = "";
  const isReadable = (code: number) =>
    (code >= 0x20 && code <= 0x7e) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0xff00 && code <= 0xffef) ||
    code === 0x000a || code === 0x000d || code === 0x0009;

  for (let index = 0; index + 1 < word.length; index += 2) {
    const code = word.readUInt16LE(index);
    if (isReadable(code)) {
      current += String.fromCharCode(code);
    } else {
      if (current.replace(/\s/g, "").length >= 6) runs.push(current);
      current = "";
    }
  }
  if (current.replace(/\s/g, "").length >= 6) runs.push(current);
  return runs.join("\n");
}

export function extractWordText(cfb: CfbReader): { text: string; note?: string } {
  const word = cfb.read("WordDocument");
  if (!word) throw new Error("Word 文档缺少 WordDocument 流");

  const fib = readFib(word);
  if (fib && fib.lcbClx > 0) {
    const table = cfb.read(fib.tableName) ?? cfb.read(fib.tableName === "1Table" ? "0Table" : "1Table");
    if (table && fib.fcClx + fib.lcbClx <= table.length) {
      const text = tidyWordText(readWordPieces(table.subarray(fib.fcClx, fib.fcClx + fib.lcbClx), word));
      if (text) return { text };
    }
  }

  const fallback = tidyWordText(heuristicWordText(word));
  if (fallback) return { text: fallback, note: "未能解析 Word 片段表，按文本流粗提取" };
  throw new Error("没有从 Word 文档里提取到文字");
}

/** BIFF8 的 RK 数值编码 */
function decodeRk(rk: number): number {
  const isInteger = (rk & 0x02) !== 0;
  let value: number;
  if (isInteger) {
    value = (rk | 0) >> 2;
  } else {
    const buffer = Buffer.alloc(8);
    buffer.writeUInt32LE((rk & 0xfffffffc) >>> 0, 4);
    value = buffer.readDoubleLE(0);
  }
  return (rk & 0x01) !== 0 ? value / 100 : value;
}

interface XlsCell {
  row: number;
  column: number;
  value: string;
}

function decodeXlUnicode(data: Buffer, offset: number): { value: string; next: number } {
  if (offset + 3 > data.length) return { value: "", next: data.length };
  const characters = data.readUInt16LE(offset);
  const flags = data[offset + 2];
  let cursor = offset + 3;
  let runs = 0;
  let extSize = 0;
  if ((flags & 0x08) !== 0) {
    runs = data.readUInt16LE(cursor);
    cursor += 2;
  }
  if ((flags & 0x04) !== 0) {
    extSize = data.readUInt32LE(cursor);
    cursor += 4;
  }
  const wide = (flags & 0x01) !== 0;
  const bytes = characters * (wide ? 2 : 1);
  const slice = data.subarray(cursor, cursor + bytes);
  const value = wide ? slice.toString("utf16le") : decodeCp1252(slice);
  cursor += bytes + runs * 4 + extSize;
  return { value, next: Math.min(cursor, data.length) };
}

interface SstCursor {
  fragments: Buffer[];
  fragmentIndex: number;
  offset: number;
}

function cursorByte(cursor: SstCursor): number {
  for (;;) {
    const fragment = cursor.fragments[cursor.fragmentIndex];
    if (!fragment) return 0;
    if (cursor.offset < fragment.length) return fragment[cursor.offset++];
    if (cursor.fragmentIndex >= cursor.fragments.length - 1) return 0;
    cursor.fragmentIndex += 1;
    cursor.offset = 0;
  }
}

function cursorUInt16(cursor: SstCursor): number {
  return cursorByte(cursor) | (cursorByte(cursor) << 8);
}

function cursorUInt32(cursor: SstCursor): number {
  return (cursorUInt16(cursor) | (cursorUInt16(cursor) << 16)) >>> 0;
}

/** 读字符串正文；跨 CONTINUE 记录时，新记录首字节是新的宽窄标记 */
function cursorChars(cursor: SstCursor, count: number, wide: boolean): string {
  let out = "";
  let remaining = count;
  while (remaining > 0) {
    const fragment = cursor.fragments[cursor.fragmentIndex];
    if (!fragment) break;
    if (cursor.offset >= fragment.length) {
      if (cursor.fragmentIndex >= cursor.fragments.length - 1) break;
      cursor.fragmentIndex += 1;
      cursor.offset = 0;
      const nextFragment = cursor.fragments[cursor.fragmentIndex];
      if (nextFragment.length === 0) break;
      wide = (nextFragment[0] & 0x01) !== 0;
      cursor.offset = 1;
      continue;
    }
    const bytesPerChar = wide ? 2 : 1;
    const available = Math.floor((fragment.length - cursor.offset) / bytesPerChar);
    if (available <= 0) {
      cursor.offset = fragment.length;
      continue;
    }
    const take = Math.min(remaining, available);
    const slice = fragment.subarray(cursor.offset, cursor.offset + take * bytesPerChar);
    out += wide ? slice.toString("utf16le") : decodeCp1252(slice);
    cursor.offset += take * bytesPerChar;
    remaining -= take;
  }
  return out;
}

function parseSst(fragments: Buffer[]): string[] {
  const cursor: SstCursor = { fragments, fragmentIndex: 0, offset: 0 };
  cursorUInt32(cursor); // 总引用数
  const unique = cursorUInt32(cursor);
  const strings: string[] = [];
  for (let index = 0; index < unique; index += 1) {
    if (cursor.fragmentIndex >= fragments.length) break;
    const characters = cursorUInt16(cursor);
    const flags = cursorByte(cursor);
    let runs = 0;
    let extSize = 0;
    if ((flags & 0x08) !== 0) runs = cursorUInt16(cursor);
    if ((flags & 0x04) !== 0) extSize = cursorUInt32(cursor);
    const wide = (flags & 0x01) !== 0;
    const value = cursorChars(cursor, characters, wide);
    // 富文本格式与扩展信息跟在字符后面
    for (let skip = 0; skip < runs * 4 + extSize; skip += 1) cursorByte(cursor);
    strings.push(value);
  }
  return strings;
}

export function extractXlsText(cfb: CfbReader): { text: string; sheets: string[] } {
  const workbook = cfb.read("Workbook") ?? cfb.read("Book");
  if (!workbook) throw new Error("Excel 文档缺少 Workbook 流");

  const sheetNames: string[] = [];
  const sheets: XlsCell[][] = [];
  let currentSheet = -1;
  let sharedStrings: string[] = [];
  let pendingSst: Buffer[] | null = null;

  let offset = 0;
  while (offset + 4 <= workbook.length) {
    const type = workbook.readUInt16LE(offset);
    const size = workbook.readUInt16LE(offset + 2);
    const data = workbook.subarray(offset + 4, Math.min(workbook.length, offset + 4 + size));
    offset += 4 + size;

    if (type === 0x003c) {
      // CONTINUE：只对紧跟着的 SST 有意义
      if (pendingSst) pendingSst.push(data);
      continue;
    }
    if (pendingSst) {
      sharedStrings = parseSst(pendingSst);
      pendingSst = null;
    }

    switch (type) {
      case 0x0809: {
        const subType = data.length >= 4 ? data.readUInt16LE(2) : 0;
        if (subType === 0x0010) {
          currentSheet += 1;
          if (!sheets[currentSheet]) sheets[currentSheet] = [];
        }
        break;
      }
      case 0x0085: {
        if (data.length >= 8) {
          const characters = data[6];
          const flags = data[7];
          const wide = (flags & 0x01) !== 0;
          const bytes = characters * (wide ? 2 : 1);
          const slice = data.subarray(8, 8 + bytes);
          sheetNames.push(wide ? slice.toString("utf16le") : decodeCp1252(slice));
        }
        break;
      }
      case 0x00fc:
        pendingSst = [data];
        break;
      case 0x00fd: {
        if (data.length < 10) break;
        const row = data.readUInt16LE(0);
        const column = data.readUInt16LE(2);
        const index = data.readUInt32LE(6);
        pushCell(row, column, sharedStrings[index] ?? "");
        break;
      }
      case 0x0204: {
        if (data.length < 8) break;
        const row = data.readUInt16LE(0);
        const column = data.readUInt16LE(2);
        pushCell(row, column, decodeXlUnicode(data, 6).value);
        break;
      }
      case 0x0203: {
        if (data.length < 14) break;
        pushCell(data.readUInt16LE(0), data.readUInt16LE(2), String(data.readDoubleLE(6)));
        break;
      }
      case 0x027e: {
        if (data.length < 10) break;
        pushCell(data.readUInt16LE(0), data.readUInt16LE(2), String(decodeRk(data.readUInt32LE(6))));
        break;
      }
      case 0x00bd: {
        if (data.length < 6) break;
        const row = data.readUInt16LE(0);
        const firstColumn = data.readUInt16LE(2);
        const count = Math.floor((data.length - 6) / 6);
        for (let index = 0; index < count; index += 1) {
          const rk = data.readUInt32LE(4 + index * 6 + 2);
          pushCell(row, firstColumn + index, String(decodeRk(rk)));
        }
        break;
      }
      case 0x0205: {
        if (data.length < 8) break;
        const value = data[6];
        const isError = data[7] === 1;
        pushCell(data.readUInt16LE(0), data.readUInt16LE(2), isError ? "#ERR" : value ? "TRUE" : "FALSE");
        break;
      }
      default:
        break;
    }
  }
  if (pendingSst) sharedStrings = parseSst(pendingSst);

  function pushCell(row: number, column: number, value: string) {
    if (currentSheet < 0) {
      currentSheet = 0;
      sheets[0] = [];
    }
    if (!sheets[currentSheet]) sheets[currentSheet] = [];
    const trimmed = value.replace(/\s+/g, " ").trim();
    if (!trimmed) return;
    sheets[currentSheet].push({ row, column, value: trimmed });
  }

  const blocks: string[] = [];
  for (let index = 0; index < sheets.length; index += 1) {
    const cells = sheets[index] ?? [];
    if (cells.length === 0) continue;
    const rows = new Map<number, Map<number, string>>();
    for (const cell of cells) {
      const row = rows.get(cell.row) ?? new Map<number, string>();
      row.set(cell.column, cell.value);
      rows.set(cell.row, row);
    }
    const lines: string[] = [];
    for (const rowIndex of [...rows.keys()].sort((a, b) => a - b)) {
      const row = rows.get(rowIndex)!;
      const columns = [...row.keys()].sort((a, b) => a - b);
      const cells2: string[] = [];
      for (const column of columns) cells2.push(row.get(column) ?? "");
      lines.push(cells2.join("\t"));
    }
    const name = sheetNames[index] ?? `Sheet${index + 1}`;
    blocks.push(`【工作表：${name}】\n${lines.join("\n")}`);
  }

  return { text: blocks.join("\n\n"), sheets: sheets.map((_, index) => sheetNames[index] ?? `Sheet${index + 1}`) };
}

/** PowerPoint：按记录树递归，收集文本原子（TextCharsAtom / TextBytesAtom） */
const MAX_PPT_DEPTH = 12;

function walkPptRecords(buffer: Buffer, start: number, end: number, depth: number, out: string[]) {
  let offset = start;
  while (offset + 8 <= end) {
    const instance = buffer.readUInt16LE(offset);
    const type = buffer.readUInt16LE(offset + 2);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (size > end - body) break;
    if (type === RT_TEXT_CHARS_ATOM) {
      out.push(buffer.subarray(body, body + size).toString("utf16le"));
    } else if (type === RT_TEXT_BYTES_ATOM) {
      out.push(decodeCp1252(buffer.subarray(body, body + size)));
    } else if ((instance & 0x000f) === 0x0f && depth < MAX_PPT_DEPTH) {
      walkPptRecords(buffer, body, body + size, depth + 1, out);
    }
    offset = body + size;
  }
}

/** 兜底：直接扫整个流里的文本原子 */
function scanPptAtoms(buffer: Buffer): string[] {
  const out: string[] = [];
  for (let offset = 0; offset + 8 <= buffer.length; offset += 1) {
    const type = buffer.readUInt16LE(offset + 2);
    if (type !== RT_TEXT_CHARS_ATOM && type !== RT_TEXT_BYTES_ATOM) continue;
    const size = buffer.readUInt32LE(offset + 4);
    if (size === 0 || size > 65535 || offset + 8 + size > buffer.length) continue;
    const body = buffer.subarray(offset + 8, offset + 8 + size);
    out.push(type === RT_TEXT_CHARS_ATOM ? body.toString("utf16le") : decodeCp1252(body));
    offset += 8 + size;
  }
  return out;
}

export function extractPptText(cfb: CfbReader): { text: string; note?: string } {
  const stream = cfb.read("PowerPoint Document");
  if (!stream) throw new Error("PowerPoint 文档缺少 PowerPoint Document 流");

  const parts: string[] = [];
  walkPptRecords(stream, 0, stream.length, 0, parts);
  let note: string | undefined;
  if (parts.join("").replace(/\s/g, "").length === 0) {
    parts.push(...scanPptAtoms(stream));
    note = "记录树没读到文字，改为扫描文本原子";
  }
  const text = parts
    .join("\n")
    .replace(/\x0b/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\x00-\x08\x0e-\x1f]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) throw new Error("没有从 PowerPoint 文档里提取到文字");
  return { text, ...(note ? { note } : {}) };
}