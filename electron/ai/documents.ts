import path from "node:path";
import fs from "node:fs/promises";
import { openZip, type ZipArchive } from "./zip";
import { extractPdfText } from "./pdfText";

/**
 * 文档正文提取（Word / Excel / PowerPoint / PDF / RTF）。
 * 走自研解析：OOXML 用内置 ZIP 读取器 + XML 文本抽取，PDF 交给 pdfjs，
 * 不引入新的运行时依赖，也不调用外部程序。
 */

export type DocumentKind = "pdf" | "docx" | "xlsx" | "pptx" | "rtf";

const KIND_BY_EXTENSION: Record<string, DocumentKind> = {
  ".pdf": "pdf",
  ".docx": "docx",
  ".docm": "docx",
  ".xlsx": "xlsx",
  ".xlsm": "xlsx",
  ".pptx": "pptx",
  ".pptm": "pptx",
  ".rtf": "rtf",
};

/** 旧版二进制 Office 格式：只能给出明确提示，不做猜谜式解析 */
const LEGACY_HINTS: Record<string, string> = {
  ".doc": "旧版 Word（.doc）请另存为 .docx 后再读取",
  ".xls": "旧版 Excel（.xls）请另存为 .xlsx 后再读取",
  ".ppt": "旧版 PowerPoint（.ppt）请另存为 .pptx 后再读取",
};

export function documentKindOf(filePath: string): DocumentKind | null {
  return KIND_BY_EXTENSION[path.extname(filePath).toLowerCase()] ?? null;
}

export function isDocumentFile(filePath: string): boolean {
  const extension = path.extname(filePath).toLowerCase();
  return Boolean(KIND_BY_EXTENSION[extension] || LEGACY_HINTS[extension]);
}

export function legacyDocumentHint(filePath: string): string | null {
  return LEGACY_HINTS[path.extname(filePath).toLowerCase()] ?? null;
}

export interface DocumentText {
  path: string;
  kind: DocumentKind;
  text: string;
  chars: number;
  truncated: boolean;
  /** PDF 总页数 */
  pages?: number;
  /** PDF 实际读取页数 */
  pagesRead?: number;
  /** Excel 工作表名 */
  sheets?: string[];
  /** PowerPoint 幻灯片数 */
  slides?: number;
  note?: string;
}

const MAX_DOC_BYTES = 48 * 1024 * 1024;
const MAX_DOC_CHARS = 30000;
const MAX_PDF_PAGES = 40;
const MAX_SHEET_ROWS = 600;
const MAX_SHEET_COLUMNS = 40;
const MAX_SLIDES = 120;

const XML_ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) return safeFromCodePoint(Number.parseInt(body.slice(2), 16), whole);
    if (body.startsWith("#")) return safeFromCodePoint(Number.parseInt(body.slice(1), 10), whole);
    return XML_ENTITIES[body] ?? whole;
  });
}

function safeFromCodePoint(code: number, fallback: string) {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return fallback;
  try {
    return String.fromCodePoint(code);
  } catch {
    return fallback;
  }
}

/** 合并多余空白：行尾空格去掉，连续空行压成一行 */
function tidyText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function truncateText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}

/** WordprocessingML：w:p → 换行，w:tc → 制表符，w:t 内是正文 */
function textFromWordXml(xml: string): string {
  const token = /<(\/?)([\w:.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  let result = "";
  let buffer = "";
  let insideText = false;
  let discarding = false;
  // 表格单元格里不再用段落换行，靠制表符分列
  let cellDepth = 0;
  let match: RegExpExecArray | null;
  while ((match = token.exec(xml)) !== null) {
    const [, closing, rawName, , selfClosing, chunk] = match;
    if (chunk !== undefined) {
      if (insideText && !discarding) buffer += decodeXmlEntities(chunk);
      continue;
    }
    const name = (rawName ?? "").toLowerCase();
    if (name === "w:t" || name === "w:deltext" || name === "w:instrtext") {
      if (selfClosing === "/") continue;
      if (closing === "/") {
        if (!discarding) result += buffer;
        buffer = "";
        insideText = false;
        discarding = false;
      } else {
        insideText = true;
        discarding = name !== "w:t";
        buffer = "";
      }
      continue;
    }
    if (name === "w:p") {
      if (closing === "/" && cellDepth === 0) result += "\n";
      continue;
    }
    if (name === "w:tab" || name === "w:ptab") { result += "\t"; continue; }
    if (name === "w:br" || name === "w:cr") { result += "\n"; continue; }
    if (name === "w:tc") {
      if (closing === "/") {
        cellDepth = Math.max(0, cellDepth - 1);
        result += "\t";
      } else if (selfClosing !== "/") {
        cellDepth += 1;
      }
      continue;
    }
    if (name === "w:tr" && closing === "/") { result += "\n"; continue; }
  }
  if (insideText && !discarding) result += buffer;
  return tidyText(result);
}

function readXml(zip: ZipArchive, name: string): string | null {
  const data = zip.read(name);
  return data ? data.toString("utf8") : null;
}

async function extractDocx(zip: ZipArchive, maxChars: number) {
  const document = readXml(zip, "word/document.xml");
  if (!document) throw new Error("Word 文档缺少正文（word/document.xml）");
  const text = textFromWordXml(document);
  const result = truncateText(text, maxChars);
  return { text: result.text, truncated: result.truncated };
}

interface SharedStrings {
  items: string[];
}

function readSharedStrings(zip: ZipArchive): SharedStrings {
  const xml = readXml(zip, "xl/sharedStrings.xml");
  if (!xml) return { items: [] };
  const items: string[] = [];
  const blocks = xml.match(/<si\b[\s\S]*?<\/si>|<si\b[^>]*\/>/g) ?? [];
  for (const block of blocks) {
    const runs = block.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) ?? [];
    const value = runs.map((run) => decodeXmlEntities(run.replace(/<[^>]+>/g, ""))).join("");
    items.push(value);
  }
  return { items };
}

function columnIndex(reference: string): number {
  const letters = /^([A-Z]+)/.exec(reference)?.[1] ?? "";
  let value = 0;
  for (const letter of letters) value = value * 26 + (letter.charCodeAt(0) - 64);
  return value;
}

function textFromSheetXml(xml: string, shared: string[]): string {
  const rows: string[] = [];
  const rowPattern = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowPattern.exec(xml)) !== null) {
    if (rows.length >= MAX_SHEET_ROWS) break;
    const cells: string[] = [];
    const cellPattern = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellPattern.exec(rowMatch[1])) !== null) {
      if (cells.length >= MAX_SHEET_COLUMNS) break;
      const attributes = cellMatch[1] ?? "";
      const body = cellMatch[2] ?? "";
      const type = /\bt="([^"]*)"/.exec(attributes)?.[1] ?? "";
      const reference = /\br="([A-Z]+)\d+"/.exec(attributes)?.[1] ?? "";
      let value = "";
      if (type === "inlineStr") {
        value = (body.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) ?? [])
          .map((run) => decodeXmlEntities(run.replace(/<[^>]+>/g, "")))
          .join("");
      } else {
        const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
        if (type === "s") {
          value = shared[Number(raw)] ?? "";
        } else if (type === "b") {
          value = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : raw;
        } else {
          value = decodeXmlEntities(raw);
        }
      }
      value = value.replace(/\s+/g, " ").trim();
      if (!value) {
        // 保留列位置，避免错列
        const index = reference ? columnIndex(reference) - 1 : cells.length;
        while (cells.length < index && cells.length < MAX_SHEET_COLUMNS) cells.push("");
        continue;
      }
      const index = reference ? columnIndex(reference) - 1 : cells.length;
      const target = Math.min(Math.max(index, cells.length), MAX_SHEET_COLUMNS - 1);
      while (cells.length < target) cells.push("");
      cells[target] = value;
    }
    while (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
    if (cells.length > 0) rows.push(cells.join("\t"));
  }
  return rows.join("\n");
}

function resolveSheetTargets(zip: ZipArchive): { name: string; target: string }[] {
  const workbook = readXml(zip, "xl/workbook.xml");
  const rels = readXml(zip, "xl/_rels/workbook.xml.rels");
  const targets = new Map<string, string>();
  if (rels) {
    for (const match of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      const id = /\bId="([^"]+)"/.exec(match[0])?.[1];
      const target = /\bTarget="([^"]+)"/.exec(match[0])?.[1];
      if (id && target) targets.set(id, target);
    }
  }
  const sheets: { name: string; target: string }[] = [];
  if (workbook) {
    for (const match of workbook.matchAll(/<sheet\b[^>]*>/g)) {
      const name = /\bname="([^"]*)"/.exec(match[0])?.[1] ?? "";
      const id = /\br:id="([^"]+)"/.exec(match[0])?.[1] ?? "";
      const target = targets.get(id);
      if (!target) continue;
      const normalized = target.startsWith("/") ? target.slice(1) : path.posix.join("xl", target.replace(/^\.\//, ""));
      sheets.push({ name, target: normalized });
    }
  }
  if (sheets.length > 0) return sheets;
  return zip.names
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((target, index) => ({ name: `Sheet${index + 1}`, target }));
}

async function extractXlsx(zip: ZipArchive, maxChars: number) {
  const shared = readSharedStrings(zip).items;
  const sheets = resolveSheetTargets(zip);
  const blocks: string[] = [];
  let total = 0;
  let truncated = false;
  for (const sheet of sheets) {
    if (total >= maxChars) { truncated = true; break; }
    const xml = readXml(zip, sheet.target);
    if (!xml) continue;
    const body = textFromSheetXml(xml, shared);
    if (!body) continue;
    const chunk = `【工作表：${sheet.name || sheet.target}】\n${body}`;
    blocks.push(chunk);
    total += chunk.length + 2;
  }
  const combined = truncateText(blocks.join("\n\n"), maxChars);
  return {
    text: combined.text,
    truncated: truncated || combined.truncated,
    sheets: sheets.map((sheet) => sheet.name || sheet.target),
  };
}

function slideIndex(name: string): number {
  return Number(/slide(\d+)\.xml$/.exec(name)?.[1] ?? 0);
}

function textFromSlideXml(xml: string): string {
  // 段落是自然的换行单位；表格里的段落同样按行取
  const paragraphs = xml.match(/<a:p\b[\s\S]*?<\/a:p>/g) ?? [];
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const runs = paragraph.match(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g) ?? [];
    const value = runs.map((run) => decodeXmlEntities(run.replace(/<[^>]+>/g, ""))).join("");
    if (value.trim()) lines.push(value.trim());
  }
  return tidyText(lines.join("\n"));
}

async function extractPptx(zip: ZipArchive, maxChars: number) {
  const slides = zip.names
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => slideIndex(a) - slideIndex(b))
    .slice(0, MAX_SLIDES);
  const blocks: string[] = [];
  let total = 0;
  let truncated = zip.names.filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length > MAX_SLIDES;
  for (const [index, name] of slides.entries()) {
    if (total >= maxChars) { truncated = true; break; }
    const xml = readXml(zip, name);
    if (!xml) continue;
    const body = textFromSlideXml(xml);
    if (!body) continue;
    const chunk = `【幻灯片 ${index + 1}】\n${body}`;
    blocks.push(chunk);
    total += chunk.length + 2;
  }
  const combined = truncateText(blocks.join("\n\n"), maxChars);
  return {
    text: combined.text,
    truncated: truncated || combined.truncated,
    slides: slides.length,
  };
}

/** RTF：去掉控制字，只保留可见文本（中文一般走 \\uN 转义） */
function textFromRtf(buffer: Buffer): string {
  const decoder = (() => {
    try {
      return new TextDecoder("gbk");
    } catch {
      return new TextDecoder("utf-8");
    }
  })();
  let result = "";
  let pendingBytes: number[] = [];
  const flushBytes = () => {
    if (pendingBytes.length === 0) return;
    result += decoder.decode(Buffer.from(pendingBytes));
    pendingBytes = [];
  };
  let depth = 0;
  let skipDepth = -1;
  for (let index = 0; index < buffer.length; index += 1) {
    const char = buffer[index];
    if (char === 0x7b) {
      depth += 1;
      // {\*  开头的是目标组，整组丢弃
      if (skipDepth < 0 && buffer[index + 1] === 0x5c && buffer[index + 2] === 0x2a) skipDepth = depth;
      continue;
    }
    if (char === 0x7d) {
      if (skipDepth === depth) skipDepth = -1;
      depth -= 1;
      continue;
    }
    if (skipDepth >= 0) continue;
    if (char !== 0x5c) {
      if (char === 0x0d || char === 0x0a) { flushBytes(); continue; }
      flushBytes();
      result += String.fromCharCode(char);
      continue;
    }
    // 控制字
    let cursor = index + 1;
    if (buffer[cursor] === 0x27) {
      const hex = buffer.subarray(cursor + 1, cursor + 3).toString("latin1");
      const byte = Number.parseInt(hex, 16);
      if (Number.isFinite(byte)) pendingBytes.push(byte);
      index = cursor + 2;
      continue;
    }
    let word = "";
    while (cursor < buffer.length && /[a-zA-Z]/.test(String.fromCharCode(buffer[cursor]))) {
      word += String.fromCharCode(buffer[cursor]);
      cursor += 1;
    }
    let digits = "";
    if (buffer[cursor] === 0x2d) { digits += "-"; cursor += 1; }
    while (cursor < buffer.length && buffer[cursor] >= 0x30 && buffer[cursor] <= 0x39) {
      digits += String.fromCharCode(buffer[cursor]);
      cursor += 1;
    }
    if (buffer[cursor] === 0x20) cursor += 1;
    index = cursor - 1;
    flushBytes();
    if (word === "par" || word === "line" || word === "sect" || word === "row") { result += "\n"; continue; }
    if (word === "tab" || word === "cell") { result += "\t"; continue; }
    if (word === "u" && digits) {
      const code = Number(digits);
      result += String.fromCharCode(code < 0 ? code + 65536 : code);
      // \uN 后面紧跟的 ? 是占位符，跳过
      if (buffer[index + 1] === 0x3f) index += 1;
      continue;
    }
    // 其它控制字（字体、颜色、样式）直接忽略
  }
  flushBytes();
  return tidyText(result);
}

export interface ExtractOptions {
  maxChars?: number;
}

export async function extractDocumentText(target: string, options: ExtractOptions = {}): Promise<DocumentText> {
  const kind = documentKindOf(target);
  if (!kind) {
    const hint = legacyDocumentHint(target);
    throw new Error(hint ?? `不支持的文档格式：${path.extname(target) || "(无扩展名)"}`);
  }
  const stats = await fs.stat(target);
  if (!stats.isFile()) throw new Error("这是一个目录");
  if (stats.size > MAX_DOC_BYTES) {
    throw new Error(`文档过大（${Math.round(stats.size / 1024 / 1024)} MB），超过 ${MAX_DOC_BYTES / 1024 / 1024} MB 上限`);
  }
  const maxChars = Math.max(1000, options.maxChars ?? MAX_DOC_CHARS);
  const buffer = await fs.readFile(target);

  let text = "";
  let truncated = false;
  let pages: number | undefined;
  let pagesRead: number | undefined;
  let sheets: string[] | undefined;
  let slides: number | undefined;
  let note: string | undefined;

  if (kind === "pdf") {
    const result = await extractPdfText(buffer, { maxPages: MAX_PDF_PAGES, maxChars });
    text = result.text;
    truncated = result.truncated;
    pages = result.pages;
    pagesRead = result.pagesRead;
    if (pagesRead < pages) note = `仅读取前 ${pagesRead} 页（共 ${pages} 页）`;
  } else if (kind === "rtf") {
    const result = truncateText(textFromRtf(buffer), maxChars);
    text = result.text;
    truncated = result.truncated;
  } else {
    let zip: ZipArchive;
    try {
      zip = openZip(buffer);
    } catch (cause) {
      throw new Error(`无法解析 ${path.extname(target) || "文档"}：${cause instanceof Error ? cause.message : "包结构损坏"}`);
    }
    if (kind === "docx") {
      const result = await extractDocx(zip, maxChars);
      text = result.text;
      truncated = result.truncated;
    } else if (kind === "xlsx") {
      const result = await extractXlsx(zip, maxChars);
      text = result.text;
      truncated = result.truncated;
      sheets = result.sheets;
    } else {
      const result = await extractPptx(zip, maxChars);
      text = result.text;
      truncated = result.truncated;
      slides = result.slides;
    }
  }

  if (!text.trim()) {
    note = [note, "没有提取到文字（可能是扫描件或纯图片版式）"].filter(Boolean).join("；");
  }

  return {
    path: target,
    kind,
    text,
    chars: text.length,
    truncated,
    ...(pages !== undefined ? { pages } : {}),
    ...(pagesRead !== undefined ? { pagesRead } : {}),
    ...(sheets !== undefined ? { sheets } : {}),
    ...(slides !== undefined ? { slides } : {}),
    ...(note ? { note } : {}),
  };
}

export { MAX_DOC_BYTES, MAX_DOC_CHARS };