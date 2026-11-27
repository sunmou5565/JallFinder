import path from "node:path";
import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * PDF 正文提取：走 pdfjs 的 legacy（Node 友好）构建。
 * 组件文件在打包时由 electron-builder 作为 extraResources 放到 resources/pdfjs，
 * 开发态直接用 node_modules 里的那份，因此这里做运行时分发。
 */

interface PdfTextItem {
  str?: string;
  hasEOL?: boolean;
  width?: number;
  transform?: number[];
}

interface PdfPage {
  getTextContent: () => Promise<{ items: PdfTextItem[] }>;
}

interface PdfDocument {
  numPages: number;
  getPage: (index: number) => Promise<PdfPage>;
  destroy?: () => Promise<void>;
}

interface PdfJsModule {
  getDocument: (options: Record<string, unknown>) => { promise: Promise<PdfDocument> };
}

// tsc 会把 import() 降级成 require()，用 Function 包一层保住原生动态 import（pdfjs 是 ESM）
const nativeImport = new Function("specifier", "return import(specifier);") as (specifier: string) => Promise<unknown>;

let pdfjsPromise: Promise<PdfJsModule> | null = null;

function pdfjsCandidates(): string[] {
  const list: string[] = [];
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resources) list.push(path.join(resources, "pdfjs", "pdf.mjs"));
  list.push(path.join(__dirname, "..", "..", "node_modules", "pdfjs-dist", "legacy", "build", "pdf.mjs"));
  list.push(path.join(process.cwd(), "node_modules", "pdfjs-dist", "legacy", "build", "pdf.mjs"));
  return list;
}

async function loadPdfjs(): Promise<PdfJsModule> {
  if (pdfjsPromise) return pdfjsPromise;
  pdfjsPromise = (async () => {
    for (const candidate of pdfjsCandidates()) {
      try {
        await fs.access(candidate);
      } catch {
        continue;
      }
      const loaded = await nativeImport(pathToFileURL(candidate).href) as { getDocument?: unknown };
      if (typeof loaded?.getDocument === "function") return loaded as unknown as PdfJsModule;
    }
    pdfjsPromise = null;
    throw new Error("PDF 解析组件不可用（缺少 pdfjs），请重新安装依赖或重新打包");
  })();
  return pdfjsPromise;
}

/** 按坐标把文本片段还原成行：y 变化换行，横向空隙补空格 */
function pageTextFromItems(items: PdfTextItem[]): string {
  let text = "";
  let lastY: number | null = null;
  let lastXEnd: number | null = null;
  for (const item of items) {
    const value = typeof item.str === "string" ? item.str : "";
    const x = item.transform?.[4];
    const y = item.transform?.[5];
    if (typeof y === "number" && lastY !== null && Math.abs(y - lastY) > 2) {
      text = `${text.trimEnd()}\n`;
    } else if (
      value &&
      typeof x === "number" &&
      lastXEnd !== null &&
      x > lastXEnd + 3 &&
      !text.endsWith(" ") &&
      !value.startsWith(" ")
    ) {
      text += " ";
    }
    text += value;
    if (typeof y === "number") lastY = y;
    if (typeof x === "number" && typeof item.width === "number") lastXEnd = x + item.width;
    if (item.hasEOL) text = `${text.trimEnd()}\n`;
  }
  return text;
}

export interface PdfTextResult {
  text: string;
  pages: number;
  /** 实际读取的页数（页数上限时小于 pages） */
  pagesRead: number;
  truncated: boolean;
}

export async function extractPdfText(
  buffer: Buffer,
  options: { maxPages: number; maxChars: number; firstPage?: number },
): Promise<PdfTextResult> {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const document = await pdfjs.getDocument({
    data,
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  }).promise;

  try {
    const pages = document.numPages;
    const start = Math.min(Math.max(1, Math.floor(options.firstPage ?? 1)), Math.max(1, pages));
    const end = Math.min(pages, start + Math.max(1, options.maxPages) - 1);
    const chunks: string[] = [];
    let length = 0;
    let truncated = end < pages;
    for (let index = start; index <= end; index += 1) {
      const page = await document.getPage(index);
      const content = await page.getTextContent();
      const text = pageTextFromItems(content.items).trimEnd();
      if (!text) continue;
      if (length + text.length > options.maxChars) {
        chunks.push(text.slice(0, Math.max(0, options.maxChars - length)));
        truncated = true;
        break;
      }
      chunks.push(text);
      length += text.length + 1;
    }
    return { text: chunks.join("\n\n"), pages, pagesRead: Math.max(0, end - start + 1), truncated };
  } finally {
    await document.destroy?.().catch(() => {});
  }
}