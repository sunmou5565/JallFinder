// 文档正文提取回归测试：node test/documentText.test.cjs
// 依赖编译产物 dist-electron（npm run build:electron）
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const { extractDocumentText, documentKindOf, isDocumentFile } = require("../dist-electron/ai/documents.js");
const { openZip } = require("../dist-electron/ai/zip.js");

let failures = 0;
function check(label, condition, detail) {
  if (condition) {
    console.log(`  ok   ${label}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
}

/** 生成最小 ZIP（deflate），用来造 OOXML 测试文件 */
function writeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const deflated = zlib.deflateRawSync(raw);
    const nameBytes = Buffer.from(name, "utf8");
    const crc = zlib.crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, deflated);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(deflated.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);

    offset += local.length + nameBytes.length + deflated.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, end]);
}

/** 手写一个单页 PDF（Helvetica，ASCII 文本），验证 pdfjs 通路 */
function buildPdf(text) {
  const content = `BT /F1 18 Tf 72 760 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const value of offsets) body += `${String(value).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

const DOCX_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>第一段 &amp; 标题</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">第二段</w:t></w:r><w:r><w:tab/><w:t>制表</w:t></w:r></w:p>
<w:p><w:del><w:r><w:delText>删除的文字</w:delText></w:r></w:del><w:r><w:t>保留</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>`;

const XLSX_ENTRIES = {
  "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
  "xl/workbook.xml": `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="通告" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="x"/></Relationships>`,
  "xl/sharedStrings.xml": `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="3" uniqueCount="3"><si><t>场次</t></si><si><t>镜头</t></si><si><t>备注</t></si></sst>`,
  "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
<row r="2"><c r="A2"><v>12</v></c><c r="B2" t="inlineStr"><is><t>近景</t></is></c><c r="C2" t="s"><v>2</v></c></row>
<row r="3"><c r="C3" t="b"><v>1</v></c></row>
</sheetData></worksheet>`,
};

const PPTX_ENTRIES = {
  "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
  "ppt/slides/slide1.xml": `<?xml version="1.0"?><p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第一页标题</a:t></a:r></a:p><a:p><a:r><a:t>正文一</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
  "ppt/slides/slide2.xml": `<?xml version="1.0"?><p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第二页标题</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
};

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jf-doc-"));
  console.log("文档提取");

  // 扩展名分类
  check("kind of pdf", documentKindOf("a.PDF") === "pdf");
  check("kind of docx", documentKindOf("a.docx") === "docx");
  check("isDocumentFile(.doc)", isDocumentFile("旧稿.doc"));

  // ZIP 读取
  const zipBuffer = writeZip({ "dir/a.txt": "hello", "b.txt": "world" });
  const zip = openZip(zipBuffer);
  check("zip names", zip.names.includes("dir/a.txt") && zip.names.includes("b.txt"));
  check("zip read", zip.read("dir/a.txt").toString("utf8") === "hello");
  check("zip missing", zip.read("none.txt") === null);

  // DOCX
  const docxPath = path.join(root, "脚本.docx");
  fs.writeFileSync(docxPath, writeZip({
    "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    "word/document.xml": DOCX_XML,
  }));
  const docx = await extractDocumentText(docxPath);
  check("docx paragraphs", docx.text.includes("第一段 & 标题") && docx.text.includes("第二段"), docx.text);
  check("docx tab", docx.text.includes("\t制表"), JSON.stringify(docx.text));
  check("docx drops deleted text", !docx.text.includes("删除的文字") && docx.text.includes("保留"), docx.text);
  check("docx table cells", docx.text.includes("A1\tB1") || docx.text.includes("A1  B1"), JSON.stringify(docx.text));

  // XLSX
  const xlsxPath = path.join(root, "进度表.xlsx");
  fs.writeFileSync(xlsxPath, writeZip(XLSX_ENTRIES));
  const xlsx = await extractDocumentText(xlsxPath);
  check("xlsx sheet name", xlsx.text.includes("通告") && xlsx.sheets.includes("通告"), xlsx.text);
  check("xlsx shared string", xlsx.text.includes("场次") && xlsx.text.includes("镜头"), xlsx.text);
  check("xlsx inline string", xlsx.text.includes("近景"), xlsx.text);
  check("xlsx numeric + bool", xlsx.text.includes("12") && xlsx.text.includes("TRUE"), xlsx.text);

  // PPTX
  const pptxPath = path.join(root, "提案.pptx");
  fs.writeFileSync(pptxPath, writeZip(PPTX_ENTRIES));
  const pptx = await extractDocumentText(pptxPath);
  check("pptx slides", pptx.slides === 2 && pptx.text.indexOf("第一页标题") < pptx.text.indexOf("第二页标题"), pptx.text);

  // RTF
  const rtfPath = path.join(root, "说明.rtf");
  fs.writeFileSync(rtfPath, "{\\rtf1\\ansi{\\*\\generator Test;}Hello\\par World\\tab End}");
  const rtf = await extractDocumentText(rtfPath);
  check("rtf text", rtf.text.includes("Hello\nWorld\tEnd"), JSON.stringify(rtf.text));

  // 截断
  const longPath = path.join(root, "长文.docx");
  const longXml = `<w:document xmlns:w="w"><w:body>${"<w:p><w:r><w:t>段落内容</w:t></w:r></w:p>".repeat(2000)}</w:body></w:document>`;
  fs.writeFileSync(longPath, writeZip({ "word/document.xml": longXml }));
  const longDoc = await extractDocumentText(longPath, { maxChars: 1000 });
  check("docx truncation", longDoc.truncated && longDoc.chars <= 1000, `${longDoc.chars}/${longDoc.truncated}`);

  // 旧版格式给明确提示
  const legacyPath = path.join(root, "旧稿.doc");
  fs.writeFileSync(legacyPath, "not really a doc");
  let legacyError = "";
  try {
    await extractDocumentText(legacyPath);
  } catch (cause) {
    legacyError = cause.message;
  }
  check("legacy doc hint", legacyError.includes("docx"), legacyError);

  // PDF
  const pdfPath = path.join(root, "示例.pdf");
  fs.writeFileSync(pdfPath, buildPdf("JallFinder PDF text 2026"));
  const pdf = await extractDocumentText(pdfPath);
  check("pdf pages", pdf.pages === 1 && pdf.pagesRead === 1, `${pdf.pages}/${pdf.pagesRead}`);
  check("pdf text", pdf.text.includes("JallFinder PDF text 2026"), JSON.stringify(pdf.text));

  // 真实 Word 文档（仓库里已有的样例）
  const sample = path.join(__dirname, "文档", "个人自传.docx");
  if (fs.existsSync(sample)) {
    const real = await extractDocumentText(sample);
    check("real docx", real.chars > 300 && real.text.includes("个人自传"), `${real.chars}`);
  }

  // 打包态：pdfjs 从 resources/pdfjs 加载（用假模块证明分发顺序生效）
  const resources = path.join(root, "resources");
  fs.mkdirSync(path.join(resources, "pdfjs"), { recursive: true });
  fs.writeFileSync(path.join(resources, "pdfjs", "pdf.mjs"), `export function getDocument() {
  return { promise: Promise.resolve({
    numPages: 1,
    getPage: async () => ({ getTextContent: async () => ({ items: [{ str: "STUB PDF", transform: [1, 0, 0, 1, 10, 20], width: 40 }] }) }),
    destroy: async () => {},
  }) };
}
`);
  process.resourcesPath = resources;
  delete require.cache[require.resolve("../dist-electron/ai/documents.js")];
  delete require.cache[require.resolve("../dist-electron/ai/pdfText.js")];
  const packaged = require("../dist-electron/ai/documents.js");
  const stub = await packaged.extractDocumentText(pdfPath);
  check("pdfjs resolved from resources", stub.text.includes("STUB PDF"), JSON.stringify(stub.text));

  fs.rmSync(root, { recursive: true, force: true });

  if (failures > 0) {
    console.error(`\n${failures} 项失败`);
    process.exit(1);
  }
  console.log("\n全部通过");
}

main().catch((cause) => {
  console.error(cause);
  process.exit(1);
});