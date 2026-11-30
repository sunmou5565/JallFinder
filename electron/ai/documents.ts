import path from "node:path";
import fs from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { openZip, type ZipArchive } from "./zip";
import { isCompoundFile, openCompoundFile } from "./cfb";
import { extractPptText, extractWordText, extractXlsText } from "./legacyOffice";
import { extractPdfText } from "./pdfText";

/**
 * 文档正文提取。全部走自研解析，不引入运行时依赖、不调用外部程序：
 * - OOXML（docx / xlsx / pptx）：内置 ZIP 读取器 + XML 文本抽取
 * - 旧版 Office（doc / xls / ppt）：OLE2 复合文档（cfb.ts）+ 各格式记录解析
 * - OpenDocument（odt / ods / odp）与 EPUB：ZIP + XML/XHTML 转文本
 * - PDF：pdfjs
 * - RTF / HTML / gzip 压缩的工程文件（.prproj）
 */

export type DocumentKind =
  | "pdf"
  | "docx"
  | "doc"
  | "xlsx"
  | "xls"
  | "pptx"
  | "ppt"
  | "odt"
  | "ods"
  | "odp"
  | "rtf"
  | "epub"
  | "html"
  | "prproj";

const KIND_BY_EXTENSION: Record<string, DocumentKind> = {
  ".pdf": "pdf",
  ".docx": "docx",
  ".docm": "docx",
  ".doc": "doc",
  ".xlsx": "xlsx",
  ".xlsm": "xlsx",
  ".xls": "xls",
  ".pptx": "pptx",
  ".pptm": "pptx",
  ".ppt": "ppt",
  ".odt": "odt",
  ".ods": "ods",
  ".odp": "odp",
  ".rtf": "rtf",
  ".epub": "epub",
  ".html": "html",
  ".htm": "html",
  ".xhtml": "html",
  ".prproj": "prproj",
  ".gz": "prproj",
};

/** 明确给提示的格式：这些要么需要转换，要么根本不值得猜 */
const UNSUPPORTED_HINTS: Record<string, string> = {
  ".pages": "Apple Pages 文件请导出为 PDF 或 .docx 后再读取",
  ".numbers": "Apple Numbers 文件请导出为 PDF 或 .xlsx 后再读取",
  ".key": "Apple Keynote 文件请导出为 PDF 或 .pptx 后再读取",
  ".msg": "Outlook .msg 邮件暂不支持，可另存为 .eml 或 .txt",
  ".psd": "Photoshop .psd 暂不支持读取，可导出为 PNG 后再看图",
  ".ai": "Illustrator .ai 暂不支持读取，可导出为 PDF 后再读取",
  ".vsd": "Visio .vsd 暂不支持读取，可另存为 .vsdx 或 PDF",
};

export function documentKindOf(filePath: string): DocumentKind | null {
  return KIND_BY_EXTENSION[path.extname(filePath).toLowerCase()] ?? null;
}

export function isDocumentFile(filePath: string): boolean {
  const extension = path.extname(filePath).toLowerCase();
  return Boolean(KIND_BY_EXTENSION[extension] || UNSUPPORTED_HINTS[extension]);
}

export function legacyDocumentHint(filePath: string): string | null {
  return UNSUPPORTED_HINTS[path.extname(filePath).toLowerCase()] ?? null;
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
  /** PowerPoint 幻灯片数 / EPUB 章节数 */
  slides?: number;
  note?: string;
}

const MAX_DOC_BYTES = 48 * 1024 * 1024;
const MAX_DOC_CHARS = 30000;
const MAX_PDF_PAGES = 40;
const MAX_SHEET_ROWS = 600;
const MAX_SHEET_COLUMNS = 40;
const MAX_SLIDES = 120;
const MAX_EPUB_CHAPTERS = 40;
const MAX_GZIP_OUTPUT = 96 * 1024 * 1024;

const XML_ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: " " };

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

/** 解析 "3" / "3-5" 这样的页码范围 */
export function parsePageRange(spec: unknown): { first: number; count: number | null } | null {
  if (typeof spec !== "string") return null;
  const trimmed = spec.trim();
  if (!trimmed) return null;
  const single = /^(\d+)$/.exec(trimmed);
  if (single) return { first: Math.max(1, Number(single[1])), count: 1 };
  const range = /^(\d+)\s*[-–~]\s*(\d+)$/.exec(trimmed);
  if (range) {
    const start = Math.max(1, Number(range[1]));
    const end = Math.max(start, Number(range[2]));
    return { first: start, count: end - start + 1 };
  }
  return null;
}

// ---------------------------------------------------------------- OOXML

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

function sheetRows(xml: string, shared: string[], maxRows = MAX_SHEET_ROWS, maxColumns = MAX_SHEET_COLUMNS): string[][] {
  const rows: string[][] = [];
  const rowPattern = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowPattern.exec(xml)) !== null) {
    if (rows.length >= maxRows) break;
    const cells: string[] = [];
    const cellPattern = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellPattern.exec(rowMatch[1])) !== null) {
      if (cells.length >= maxColumns) break;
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
        while (cells.length < index && cells.length < maxColumns) cells.push("");
        continue;
      }
      const index = reference ? columnIndex(reference) - 1 : cells.length;
      const target = Math.min(Math.max(index, cells.length), maxColumns - 1);
      while (cells.length < target) cells.push("");
      cells[target] = value;
    }
    while (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

function textFromSheetXml(xml: string, shared: string[]): string {
  return sheetRows(xml, shared).map((row) => row.join("\t")).join("\n");
}

/** 结构化读取表格（预览面板用）：每个工作表返回二维字符串数组 */
export interface SheetTable {
  name: string;
  rows: string[][];
}

export async function readSpreadsheet(
  target: string,
  options: { maxRows?: number; maxColumns?: number } = {},
): Promise<{ sheets: SheetTable[]; truncated: boolean }> {
  if (documentKindOf(target) !== "xlsx") throw new Error("只支持预览 .xlsx / .xlsm 表格");
  const stats = await fs.stat(target);
  if (stats.size > MAX_DOC_BYTES) {
    throw new Error(`表格过大（${Math.round(stats.size / 1024 / 1024)} MB），暂不支持预览`);
  }
  const maxRows = Math.max(1, Math.min(2000, options.maxRows ?? 500));
  const maxColumns = Math.max(1, Math.min(80, options.maxColumns ?? 40));
  const zip = openZip(await fs.readFile(target));
  const shared = readSharedStrings(zip).items;
  const sheets: SheetTable[] = [];
  let truncated = false;
  let cellBudget = 40000;

  for (const sheet of resolveSheetTargets(zip)) {
    const xml = readXml(zip, sheet.target);
    if (!xml) continue;
    const rows = sheetRows(xml, shared, maxRows + 1, maxColumns);
    truncated = truncated || rows.length > maxRows || rows.some((row) => row.length > maxColumns);
    const clipped = rows.slice(0, maxRows).map((row) => {
      const cells = row.slice(0, maxColumns);
      while (cells.length < Math.min(3, maxColumns)) cells.push("");
      return cells;
    });
    const width = clipped.reduce((max, row) => Math.max(max, row.length), 0);
    cellBudget -= clipped.length * width;
    sheets.push({
      name: sheet.name || sheet.target,
      rows: clipped.map((row) => (row.length < width ? [...row, ...Array(width - row.length).fill("")] : row)),
    });
    if (cellBudget <= 0) {
      truncated = true;
      break;
    }
  }
  return { sheets, truncated };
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

function readXml(zip: ZipArchive, name: string): string | null {
  const data = zip.read(name);
  return data ? data.toString("utf8") : null;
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

// ---------------------------------------------------------------- 通用标记文本

/**
 * ODF / HTML / EPUB 的 XHTML 都能用同一套规则压成纯文本：
 * 段落换行、单元格制表符、行内空标签转空格。
 */
export function textFromMarkup(source: string): string {
  let value = source
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "");
  value = value
    // 只认闭合标签，避免段落开闭各插一次换行
    .replace(/<\/(?:text:p|text:h|text:list-item)\s*>/gi, "\n")
    .replace(/<\/table:table-row\s*>/gi, "\n")
    .replace(/<\/table:table-cell\s*>/gi, "\t")
    .replace(/<text:tab\b[^>]*\/>/gi, "\t")
    .replace(/<text:line-break\b[^>]*\/>/gi, "\n")
    .replace(/<text:s\b[^>]*\/>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|blockquote|pre)\s*>/gi, "\n")
    .replace(/<\/?(?:td|th)\b[^>]*>/gi, "\t")
    .replace(/<[^>]+>/g, "")
    // 单元格里的段落换行让位给制表符
    .replace(/[ \t]*\n+[ \t]*\t/g, "\t");
  return tidyText(decodeXmlEntities(value));
}

// ---------------------------------------------------------------- 各格式

async function extractDocx(zip: ZipArchive, maxChars: number) {
  const document = readXml(zip, "word/document.xml");
  if (!document) throw new Error("Word 文档缺少正文（word/document.xml）");
  const result = truncateText(textFromWordXml(document), maxChars);
  return { text: result.text, truncated: result.truncated };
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

async function extractPptx(zip: ZipArchive, maxChars: number) {
  const names = zip.names.filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  const slides = names.sort((a, b) => slideIndex(a) - slideIndex(b)).slice(0, MAX_SLIDES);
  const blocks: string[] = [];
  let total = 0;
  let truncated = names.length > MAX_SLIDES;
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

const ODF_CONTENT: Record<string, string> = { odt: "content.xml", ods: "content.xml", odp: "content.xml" };

async function extractOdf(zip: ZipArchive, kind: DocumentKind, maxChars: number) {
  const xml = readXml(zip, ODF_CONTENT[kind] ?? "content.xml");
  if (!xml) throw new Error("OpenDocument 缺少 content.xml");
  const result = truncateText(textFromMarkup(xml), maxChars);
  return { text: result.text, truncated: result.truncated };
}

function resolveRelative(base: string, href: string): string {
  const directory = path.posix.dirname(base);
  const joined = path.posix.normalize(path.posix.join(directory, href));
  return joined.replace(/^\.\//, "");
}

async function extractEpub(zip: ZipArchive, maxChars: number) {
  const container = readXml(zip, "META-INF/container.xml");
  const opfPath = /<rootfile\b[^>]*full-path="([^"]+)"/i.exec(container ?? "")?.[1] ?? "";
  const opf = opfPath ? readXml(zip, opfPath) : null;

  const documents: string[] = [];
  if (opf) {
    const manifest = new Map<string, string>();
    for (const match of opf.matchAll(/<item\b[^>]*>/gi)) {
      const id = /\bid="([^"]+)"/.exec(match[0])?.[1];
      const href = /\bhref="([^"]+)"/.exec(match[0])?.[1];
      if (id && href) manifest.set(id, resolveRelative(opfPath, href));
    }
    for (const match of opf.matchAll(/<itemref\b[^>]*>/gi)) {
      const idref = /\bidref="([^"]+)"/.exec(match[0])?.[1];
      const target = idref ? manifest.get(idref) : undefined;
      if (target) documents.push(target);
    }
  }
  if (documents.length === 0) {
    documents.push(...zip.names.filter((name) => /\.(x?html?|htm)$/i.test(name)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })));
  }

  const chosen = documents.slice(0, MAX_EPUB_CHAPTERS);
  const blocks: string[] = [];
  let total = 0;
  let truncated = documents.length > chosen.length;
  for (const [index, name] of chosen.entries()) {
    if (total >= maxChars) { truncated = true; break; }
    const markup = readXml(zip, name);
    if (!markup) continue;
    const body = textFromMarkup(markup);
    if (!body) continue;
    const chunk = `【第 ${index + 1} 节】${body}`;
    blocks.push(chunk);
    total += chunk.length + 2;
  }
  const combined = truncateText(blocks.join("\n\n"), maxChars);
  return {
    text: combined.text,
    truncated: truncated || combined.truncated,
    slides: chosen.length,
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

/** gzip 压缩的 XML 工程文件（Premiere .prproj 等）：解压后挑出有信息量的字段 */
function textFromGzipProject(buffer: Buffer, maxChars: number): { text: string; truncated: boolean } {
  const inflated = gunzipSync(buffer, { maxOutputLength: MAX_GZIP_OUTPUT });
  // 解出来是 tar / 压缩过的二进制时别硬当文本读
  if (inflated.subarray(0, 512).includes(0)) {
    throw new Error("gzip 里不是文本内容（可能是 tar 归档或压缩过的二进制），暂不支持解析");
  }
  const raw = inflated.toString("utf8");
  if (!raw.trimStart().startsWith("<")) {
    const result = truncateText(raw, maxChars);
    return result;
  }
  const preferred: string[] = [];
  const all: string[] = [];
  const pattern = /<([A-Za-z_][\w.:-]*)\b[^>]*>([^<]{1,300})<\/\1>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    const value = decodeXmlEntities(match[2]).replace(/\s+/g, " ").trim();
    if (!value) continue;
    const line = `${match[1]}: ${value}`;
    all.push(line);
    if (/file|path|name|title|media|sequence|clip|item|label|comment/i.test(match[1])) preferred.push(line);
    if (all.length > 6000) break;
  }
  const chosen = preferred.length >= 5 ? preferred : all;
  const result = truncateText(chosen.join("\n"), maxChars);
  return result;
}

function isGzip(buffer: Buffer): boolean {
  return buffer.length > 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
}

// ---------------------------------------------------------------- 入口

export interface ExtractOptions {
  maxChars?: number;
  /** PDF 页码范围，如 "3" 或 "3-5" */
  pages?: string;
}

export async function extractDocumentText(target: string, options: ExtractOptions = {}): Promise<DocumentText> {
  const kind = documentKindOf(target);
  if (!kind) {
    throw new Error(legacyDocumentHint(target) ?? `不支持的文档格式：${path.extname(target) || "(无扩展名)"}`);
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
    const range = parsePageRange(options.pages);
    const firstPage = range ? range.first : 1;
    const maxPages = range?.count ?? MAX_PDF_PAGES;
    const result = await extractPdfText(buffer, { maxPages, maxChars, firstPage });
    text = result.text;
    truncated = result.truncated;
    pages = result.pages;
    pagesRead = result.pagesRead;
    if (range) note = `按页码范围读取：第 ${firstPage} 页起 ${result.pagesRead} 页（共 ${pages} 页）`;
    else if (pagesRead < pages) note = `仅读取前 ${pagesRead} 页（共 ${pages} 页）`;
  } else if (kind === "rtf") {
    const result = truncateText(textFromRtf(buffer), maxChars);
    text = result.text;
    truncated = result.truncated;
  } else if (kind === "html") {
    const result = truncateText(textFromMarkup(buffer.toString("utf8")), maxChars);
    text = result.text;
    truncated = result.truncated;
  } else if (kind === "prproj") {
    if (!isGzip(buffer)) throw new Error("工程文件不是 gzip 压缩的 XML，暂不支持解析");
    const result = textFromGzipProject(buffer, maxChars);
    text = result.text;
    truncated = result.truncated;
    note = "工程文件按「字段: 值」列出（素材路径、序列名等）";
  } else if (kind === "doc" || kind === "xls" || kind === "ppt") {
    if (!isCompoundFile(buffer)) throw new Error("不是有效的 OLE2 复合文档（可能是改过扩展名的其它格式）");
    const cfb = openCompoundFile(buffer);
    if (kind === "doc") {
      const result = extractWordText(cfb);
      text = result.text;
      note = result.note;
    } else if (kind === "xls") {
      const result = extractXlsText(cfb);
      text = result.text;
      sheets = result.sheets;
    } else {
      const result = extractPptText(cfb);
      text = result.text;
      note = result.note;
    }
    const limited = truncateText(text, maxChars);
    text = limited.text;
    truncated = limited.truncated;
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
    } else if (kind === "pptx") {
      const result = await extractPptx(zip, maxChars);
      text = result.text;
      truncated = result.truncated;
      slides = result.slides;
    } else if (kind === "epub") {
      const result = await extractEpub(zip, maxChars);
      text = result.text;
      truncated = result.truncated;
      slides = result.slides;
    } else {
      const result = await extractOdf(zip, kind, maxChars);
      text = result.text;
      truncated = result.truncated;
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