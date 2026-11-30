// 文档正文提取回归测试：node test/documentText.test.cjs
// 依赖编译产物 dist-electron（npm run build:electron）
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const { extractDocumentText, documentKindOf, isDocumentFile, textFromMarkup, parsePageRange, readSpreadsheet } = require("../dist-electron/ai/documents.js");
const { openZip } = require("../dist-electron/ai/zip.js");
const { openCompoundFile } = require("../dist-electron/ai/cfb.js");
const { listArchive } = require("../dist-electron/ai/archives.js");

let failures = 0;
function check(label, condition, detail) {
  if (condition) {
    console.log(`  ok   ${label}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
}

/** 生成最小 ZIP（deflate），用来造 OOXML / ODF / EPUB 测试文件 */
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

/** 生成最小 OLE2 复合文档（所有流都 ≥ 4096 字节，只走普通 FAT 路径） */
function writeCompoundFile(streams) {
  const SECTOR = 512;
  const END_OF_CHAIN = 0xfffffffe;
  const FREE = 0xffffffff;

  const padded = streams.map(([name, data]) => {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
    const size = Math.max(4096, Math.ceil(raw.length / SECTOR) * SECTOR);
    const buffer = Buffer.alloc(size);
    raw.copy(buffer);
    return { name, data: buffer, size };
  });

  const directory = Buffer.alloc(SECTOR);
  const root = Buffer.alloc(128);
  Buffer.from("Root Entry\0", "utf16le").copy(root, 0, 0, 20);
  root.writeUInt16LE(22, 0x40);
  root[0x42] = 5;
  root[0x43] = 1;
  root.writeUInt32LE(0xffffffff, 0x44);
  root.writeUInt32LE(0xffffffff, 0x48);
  root.writeUInt32LE(1, 0x4c);
  root.writeUInt32LE(END_OF_CHAIN, 0x74);
  root.copy(directory, 0);

  padded.forEach((stream, index) => {
    const entry = Buffer.alloc(128);
    const nameBuffer = Buffer.from(`${stream.name}\0`, "utf16le");
    nameBuffer.copy(entry, 0, 0, Math.min(64, nameBuffer.length));
    entry.writeUInt16LE(Math.min(64, nameBuffer.length), 0x40);
    entry[0x42] = 2;
    entry[0x43] = 1;
    entry.writeUInt32LE(0xffffffff, 0x44);
    entry.writeUInt32LE(0xffffffff, 0x48);
    entry.writeUInt32LE(0xffffffff, 0x4c);
    entry.writeUInt32LE(index === 0 ? 2 : 2 + padded.slice(0, index).reduce((sum, item) => sum + item.size / SECTOR, 0), 0x74);
    entry.writeBigUInt64LE(BigInt(stream.size), 0x78);
    entry.copy(directory, (index + 1) * 128);
  });

  const fat = [];
  fat.push(END_OF_CHAIN); // sector 0 = FAT
  fat.push(END_OF_CHAIN); // sector 1 = 目录
  let sector = 2;
  for (const stream of padded) {
    const count = stream.size / SECTOR;
    for (let index = 0; index < count; index += 1) fat.push(index === count - 1 ? END_OF_CHAIN : sector + index + 1);
    sector += count;
  }
  while (fat.length < SECTOR / 4) fat.push(FREE);
  const fatSector = Buffer.alloc(SECTOR);
  fat.forEach((value, index) => fatSector.writeUInt32LE(value >>> 0, index * 4));

  const header = Buffer.alloc(SECTOR);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(0x003e, 0x18);
  header.writeUInt16LE(3, 0x1a);
  header.writeUInt16LE(0xfffe, 0x1c);
  header.writeUInt16LE(9, 0x1e);
  header.writeUInt16LE(6, 0x20);
  header.writeUInt32LE(1, 0x2c); // FAT 扇区数
  header.writeUInt32LE(1, 0x30); // 首个目录扇区
  header.writeUInt32LE(4096, 0x38); // mini stream cutoff
  header.writeUInt32LE(END_OF_CHAIN, 0x3c);
  header.writeUInt32LE(0, 0x40);
  header.writeUInt32LE(END_OF_CHAIN, 0x44);
  header.writeUInt32LE(0, 0x48);
  header.writeUInt32LE(0, 0x4c);
  for (let index = 1; index < 109; index += 1) header.writeUInt32LE(FREE, 0x4c + index * 4);

  return Buffer.concat([header, fatSector, directory, ...padded.map((stream) => stream.data)]);
}

/** Word 97 最小样本：FIB + 片段表 + 正文 */
function buildWordDoc(text) {
  const word = Buffer.alloc(0x600 + text.length * 2);
  word.writeUInt16LE(0xa5ec, 0);
  word.writeUInt16LE(0x00c1, 2);
  word.writeUInt16LE(0, 0x0a); // 非复杂文件、0Table
  word.writeUInt16LE(14, 0x20); // csw
  word.writeUInt16LE(22, 0x20 + 2 + 28); // cslw
  word.writeUInt16LE(0x5d, 0x20 + 2 + 28 + 2 + 88); // cbRgFcLcb
  const pairs = 0x20 + 2 + 28 + 2 + 88 + 2;
  word.writeUInt32LE(0, pairs + 33 * 8); // fcClx
  const clx = Buffer.alloc(5 + 16);
  clx[0] = 0x02;
  clx.writeUInt32LE(16, 1);
  clx.writeUInt32LE(0, 5); // CP 起点
  clx.writeUInt32LE(text.length, 9); // CP 终点
  clx.writeUInt16LE(0, 13); // PCD flags
  clx.writeUInt32LE(0x600, 15); // fc（未压缩，UTF-16）
  clx.writeUInt16LE(0, 19);
  word.writeUInt32LE(clx.length, pairs + 33 * 8 + 4);
  Buffer.from(text, "utf16le").copy(word, 0x600);

  return writeCompoundFile([
    ["WordDocument", word],
    ["0Table", clx],
  ]);
}

function biffRecord(type, payload) {
  const header = Buffer.alloc(4);
  header.writeUInt16LE(type, 0);
  header.writeUInt16LE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function biffBof(subType) {
  const payload = Buffer.alloc(16);
  payload.writeUInt16LE(0x0600, 0);
  payload.writeUInt16LE(subType, 2);
  return biffRecord(0x0809, payload);
}

/** Excel BIFF8 最小样本：1 个工作表、1 个共享字符串、1 个数字 */
function buildXls() {
  const sheetName = "进度";
  const boundsheet = Buffer.alloc(8 + sheetName.length * 2);
  boundsheet[6] = sheetName.length;
  boundsheet[7] = 0x01; // UTF-16
  Buffer.from(sheetName, "utf16le").copy(boundsheet, 8);

  const strings = ["场次", "镜头"];
  const sstParts = [];
  const sstHeader = Buffer.alloc(8);
  sstHeader.writeUInt32LE(strings.length, 0);
  sstHeader.writeUInt32LE(strings.length, 4);
  sstParts.push(sstHeader);
  for (const value of strings) {
    const header = Buffer.alloc(3);
    header.writeUInt16LE(value.length, 0);
    header[2] = 0x01;
    sstParts.push(header, Buffer.from(value, "utf16le"));
  }
  const sst = Buffer.concat(sstParts);

  const labelSst = Buffer.alloc(10);
  labelSst.writeUInt16LE(0, 0);
  labelSst.writeUInt16LE(0, 2);
  labelSst.writeUInt32LE(0, 6);

  const labelSstSecond = Buffer.alloc(10);
  labelSstSecond.writeUInt16LE(0, 0);
  labelSstSecond.writeUInt16LE(1, 2);
  labelSstSecond.writeUInt32LE(1, 6);

  const number = Buffer.alloc(14);
  number.writeUInt16LE(1, 0);
  number.writeUInt16LE(1, 2);
  number.writeDoubleLE(12.5, 6);

  const globals = Buffer.concat([biffBof(0x0005), biffRecord(0x0085, boundsheet), biffRecord(0x00fc, sst), biffRecord(0x000a, Buffer.alloc(0))]);
  const worksheet = Buffer.concat([biffBof(0x0010), biffRecord(0x00fd, labelSst), biffRecord(0x00fd, labelSstSecond), biffRecord(0x0203, number), biffRecord(0x000a, Buffer.alloc(0))]);
  return writeCompoundFile([["Workbook", Buffer.concat([globals, worksheet])]]);
}

/** PowerPoint 97 最小样本：容器记录里放两个文本原子 */
function pptRecord(instance, type, payload) {
  const header = Buffer.alloc(8);
  header.writeUInt16LE(instance, 0);
  header.writeUInt16LE(type, 2);
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

function buildPpt() {
  const inner = Buffer.concat([
    pptRecord(0, 0x0fa0, Buffer.from("第一页标题", "utf16le")),
    pptRecord(0, 0x0fa0, Buffer.from("第二页标题", "utf16le")),
  ]);
  const document = pptRecord(0x000f, 0x03e8, inner);
  return writeCompoundFile([["PowerPoint Document", document]]);
}

/** 手写 PDF（每页一段 ASCII 文本），验证 pdfjs 通路与页码范围 */
function buildPdf(pageTexts) {
  const count = pageTexts.length;
  const bodies = new Map();
  bodies.set(1, "<< /Type /Catalog /Pages 2 0 R >>");
  const kids = pageTexts.map((_, index) => `${4 + index * 2} 0 R`).join(" ");
  bodies.set(2, `<< /Type /Pages /Kids [${kids}] /Count ${count} >>`);
  bodies.set(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  pageTexts.forEach((text, index) => {
    const pageId = 4 + index * 2;
    const contentId = 5 + index * 2;
    bodies.set(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`);
    const stream = `BT /F1 18 Tf 72 760 Td (${text}) Tj ET`;
    bodies.set(contentId, `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  });
  const maxId = 3 + count * 2;
  let body = "%PDF-1.4\n";
  const offsets = [];
  for (let id = 1; id <= maxId; id += 1) {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += `${id} 0 obj\n${bodies.get(id)}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (const value of offsets) body += `${String(value).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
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

const ODT_ENTRIES = {
  mimetype: "application/vnd.oasis.opendocument.text",
  "content.xml": `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="o" xmlns:text="t" xmlns:table="tb"><office:body><office:text>
<text:h text:outline-level="1">第一幕 片头</text:h>
<text:p>清晨的海面上有一艘船 &amp; 雾。</text:p>
<text:p>第二段<text:tab/>带制表</text:p>
<table:table><table:table-row><table:table-cell><text:p>A1</text:p></table:table-cell><table:table-cell><text:p>B1</text:p></table:table-cell></table:table-row></table:table>
</office:text></office:body></office:document-content>`,
};

const EPUB_ENTRIES = {
  "META-INF/container.xml": `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  "OEBPS/content.opf": `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
  "OEBPS/text/ch1.xhtml": `<html><head><title>不显示</title><style>p{color:red}</style></head><body><h1>第一章</h1><p>开场白。</p><script>var x = 1;</script></body></html>`,
  "OEBPS/text/ch2.xhtml": `<html><body><h1>第二章</h1><p>结尾。</p></body></html>`,
};

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jf-doc-"));
  console.log("格式分类");
  check("kind of pdf", documentKindOf("a.PDF") === "pdf");
  check("kind of docx/doc", documentKindOf("a.docx") === "docx" && documentKindOf("a.doc") === "doc");
  check("kind of xlsx/xls", documentKindOf("a.xlsx") === "xlsx" && documentKindOf("a.xls") === "xls");
  check("kind of pptx/ppt", documentKindOf("a.pptx") === "pptx" && documentKindOf("a.ppt") === "ppt");
  check("kind of odt/epub/html/prproj", documentKindOf("a.odt") === "odt" && documentKindOf("a.epub") === "epub" && documentKindOf("a.html") === "html" && documentKindOf("a.prproj") === "prproj");
  check("isDocumentFile(.pages)", isDocumentFile("旧稿.pages"));

  console.log("ZIP / CFB 容器");
  const zip = openZip(writeZip({ "dir/a.txt": "hello", "b.txt": "world" }));
  check("zip names", zip.names.includes("dir/a.txt") && zip.names.includes("b.txt"));
  check("zip read", zip.read("dir/a.txt").toString("utf8") === "hello");
  check("zip missing", zip.read("none.txt") === null);

  const cfb = openCompoundFile(writeCompoundFile([["Alpha", "hello world"], ["Beta", Buffer.from([1, 2, 3])]]));
  check("cfb names", cfb.names.length === 2 && cfb.has("Alpha") && cfb.has("beta"));
  check("cfb read", cfb.read("Alpha").toString("utf8").startsWith("hello world"));
  check("cfb binary stream", cfb.read("Beta").subarray(0, 3).equals(Buffer.from([1, 2, 3])));

  console.log("Office Open XML");
  const docxPath = path.join(root, "脚本.docx");
  fs.writeFileSync(docxPath, writeZip({
    "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    "word/document.xml": DOCX_XML,
  }));
  const docx = await extractDocumentText(docxPath);
  check("docx paragraphs", docx.text.includes("第一段 & 标题") && docx.text.includes("第二段"), docx.text);
  check("docx tab", docx.text.includes("\t制表"), JSON.stringify(docx.text));
  check("docx drops deleted text", !docx.text.includes("删除的文字") && docx.text.includes("保留"), docx.text);
  check("docx table cells", docx.text.includes("A1\tB1"), JSON.stringify(docx.text));

  const xlsxPath = path.join(root, "进度表.xlsx");
  fs.writeFileSync(xlsxPath, writeZip(XLSX_ENTRIES));
  const xlsx = await extractDocumentText(xlsxPath);
  check("xlsx sheet name", xlsx.text.includes("通告") && xlsx.sheets.includes("通告"), xlsx.text);
  check("xlsx shared string", xlsx.text.includes("场次") && xlsx.text.includes("镜头"), xlsx.text);
  check("xlsx inline string", xlsx.text.includes("近景"), xlsx.text);
  check("xlsx numeric + bool", xlsx.text.includes("12") && xlsx.text.includes("TRUE"), xlsx.text);

  // 结构化表格（预览面板用）
  const table = await readSpreadsheet(xlsxPath);
  check("sheet table names", table.sheets.length === 1 && table.sheets[0].name === "通告", JSON.stringify(table.sheets.map((sheet) => sheet.name)));
  check("sheet header row", JSON.stringify(table.sheets[0].rows[0]) === JSON.stringify(["场次", "镜头", "备注"]), JSON.stringify(table.sheets[0].rows[0]));
  check("sheet body row", JSON.stringify(table.sheets[0].rows[1]) === JSON.stringify(["12", "近景", "备注"]), JSON.stringify(table.sheets[0].rows[1]));
  check("sheet third row keeps columns", table.sheets[0].rows[2]?.[2] === "TRUE", JSON.stringify(table.sheets[0].rows[2]));
  check("sheet truncation flag", table.truncated === false);

  const pptxPath = path.join(root, "提案.pptx");
  fs.writeFileSync(pptxPath, writeZip(PPTX_ENTRIES));
  const pptx = await extractDocumentText(pptxPath);
  check("pptx slides", pptx.slides === 2 && pptx.text.indexOf("第一页标题") < pptx.text.indexOf("第二页标题"), pptx.text);

  console.log("旧版 Office（OLE2）");
  const docPath = path.join(root, "旧稿.doc");
  fs.writeFileSync(docPath, buildWordDoc("测试文档正文"));
  const doc = await extractDocumentText(docPath);
  check("doc text", doc.kind === "doc" && doc.text.includes("测试文档正文"), `${doc.kind}:${doc.text}`);

  const xlsPath = path.join(root, "旧表.xls");
  fs.writeFileSync(xlsPath, buildXls());
  const xls = await extractDocumentText(xlsPath);
  check("xls sheet name", xls.sheets.includes("进度"), JSON.stringify(xls.sheets));
  check("xls shared strings", xls.text.includes("场次") && xls.text.includes("镜头"), xls.text);
  check("xls numbers", xls.text.includes("12.5"), xls.text);

  const pptPath = path.join(root, "旧稿.ppt");
  fs.writeFileSync(pptPath, buildPpt());
  const ppt = await extractDocumentText(pptPath);
  check("ppt text atoms", ppt.text.includes("第一页标题") && ppt.text.includes("第二页标题"), ppt.text);

  // 真实旧版文件（本机存在才验证）
  for (const sample of [
    ["C:/Users/yhvy5/Desktop/网络实训5（命令练习）-提交作业.doc", "网络"],
    ["C:/Users/yhvy5/Desktop/StorageBackup/网络课件/项目10网络综合布线.ppt", "综合布线"],
  ]) {
    if (!fs.existsSync(sample[0])) continue;
    const real = await extractDocumentText(sample[0]);
    check(`real ${path.extname(sample[0])}`, real.chars > 200 && real.text.includes(sample[1]), `${real.chars}`);
  }

  console.log("OpenDocument / EPUB / HTML");
  const odtPath = path.join(root, "剧本.odt");
  fs.writeFileSync(odtPath, writeZip(ODT_ENTRIES));
  const odt = await extractDocumentText(odtPath);
  check("odt headings + paragraphs", odt.text.includes("第一幕 片头") && odt.text.includes("清晨的海面上有一艘船 & 雾。"), odt.text);
  check("odt tab + table", odt.text.includes("\t带制表") && odt.text.includes("A1\tB1"), JSON.stringify(odt.text));

  const epubPath = path.join(root, "小说.epub");
  fs.writeFileSync(epubPath, writeZip(EPUB_ENTRIES));
  const epub = await extractDocumentText(epubPath);
  check("epub spine order", epub.text.indexOf("第一章") < epub.text.indexOf("第二章"), epub.text);
  check("epub drops script/style/title", !epub.text.includes("var x") && !epub.text.includes("不显示") && !epub.text.includes("color:red"), epub.text);

  const htmlPath = path.join(root, "说明.html");
  fs.writeFileSync(htmlPath, `<html><head><title>标题</title></head><body><h1>大标题</h1><p>正文 &amp; 实体</p><ul><li>条目一</li></ul><br><script>x=1</script></body></html>`);
  const html = await extractDocumentText(htmlPath);
  check("html to text", html.text.includes("大标题") && html.text.includes("正文 & 实体") && html.text.includes("条目一") && !html.text.includes("x=1"), html.text);
  check("markup helper", textFromMarkup("<p>a</p><p>b</p>").split("\n").length === 2);

  console.log("工程文件 / 压缩包");
  const prprojPath = path.join(root, "工程.prproj");
  fs.writeFileSync(prprojPath, zlib.gzipSync(Buffer.from(
    `<?xml version="1.0"?><Project><Name>春节片</Name><Children><Clip><Name>镜头01</Name><FilePath>D:\\素材\\shot01.mov</FilePath></Clip>` +
    `<Clip><Name>镜头02</Name><FilePath>D:\\素材\\shot02.mov</FilePath></Clip><Sequence><Name>主序列</Name></Sequence></Children></Project>`,
    "utf8",
  )));
  const prproj = await extractDocumentText(prprojPath);
  check("prproj gzip xml fields", prproj.text.includes("春节片") && prproj.text.includes("shot01.mov") && prproj.text.includes("主序列"), prproj.text);

  const zipPath = path.join(root, "交付包.zip");
  fs.writeFileSync(zipPath, writeZip({ "video/a.mp4": "x".repeat(1000), "readme.txt": "说明文件", "空的/": "" }));
  const listing = await listArchive(zipPath);
  check("archive listing", listing.total === 2 && listing.entries.some((entry) => entry.name === "video/a.mp4"), JSON.stringify(listing.entries));
  check("archive note", listing.note.includes("2 个文件"), listing.note);

  const rarPath = path.join(root, "坏包.rar");
  fs.writeFileSync(rarPath, Buffer.concat([Buffer.from("Rar!\x1a\x07\x00", "latin1"), Buffer.alloc(64)]));
  let rarError = "";
  try {
    await listArchive(rarPath);
  } catch (cause) {
    rarError = cause.message;
  }
  check("rar rejected with hint", rarError.includes("RAR"), rarError);

  const zipReadPath = path.join(root, "也要读.zip");
  fs.writeFileSync(zipReadPath, writeZip({ "a.txt": "hi" }));
  const { executeTool } = require("../dist-electron/ai/tools.js");
  const zipRead = await executeTool({ id: "1", name: "read_file", arguments: { path: zipReadPath } }, [{ name: "t", path: root }], { deleteApproved: false });
  check("read_file points zip to list_archive", !zipRead.ok && zipRead.error.includes("list_archive"), zipRead.error);

  console.log("其它格式与边界");
  const truncatePath = path.join(root, "长文.docx");
  const longXml = `<w:document xmlns:w="w"><w:body>${"<w:p><w:r><w:t>段落内容</w:t></w:r></w:p>".repeat(2000)}</w:body></w:document>`;
  fs.writeFileSync(truncatePath, writeZip({ "word/document.xml": longXml }));
  const longDoc = await extractDocumentText(truncatePath, { maxChars: 1000 });
  check("docx truncation", longDoc.truncated && longDoc.chars <= 1000, `${longDoc.chars}/${longDoc.truncated}`);

  const pagesPath = path.join(root, "旧稿.pages");
  fs.writeFileSync(pagesPath, "not really pages");
  let pagesError = "";
  try {
    await extractDocumentText(pagesPath);
  } catch (cause) {
    pagesError = cause.message;
  }
  check("pages hint", pagesError.includes("PDF") || pagesError.includes("docx"), pagesError);

  const brokenDocx = path.join(root, "坏的.docx");
  fs.writeFileSync(brokenDocx, writeZip({ "random.txt": "nothing" }));
  let brokenError = "";
  try {
    await extractDocumentText(brokenDocx);
  } catch (cause) {
    brokenError = cause.message;
  }
  check("broken docx error", brokenError.includes("word/document.xml"), brokenError);

  const fakeDoc = path.join(root, "假的 .doc");
  fs.writeFileSync(fakeDoc, "plain text pretending to be doc");
  let fakeError = "";
  try {
    await extractDocumentText(fakeDoc);
  } catch (cause) {
    fakeError = cause.message;
  }
  check("non-ole doc rejected", fakeError.includes("OLE2"), fakeError);

  console.log("PDF");
  const pdfPath = path.join(root, "示例.pdf");
  fs.writeFileSync(pdfPath, buildPdf(["First page alpha", "Second page beta", "Third page gamma"]));
  const pdf = await extractDocumentText(pdfPath);
  check("pdf pages", pdf.pages === 3 && pdf.pagesRead === 3, `${pdf.pages}/${pdf.pagesRead}`);
  check("pdf all pages text", pdf.text.includes("alpha") && pdf.text.includes("gamma"), pdf.text);

  const ranged = await extractDocumentText(pdfPath, { pages: "2" });
  check("pdf page range", ranged.text.includes("beta") && !ranged.text.includes("alpha") && ranged.pagesRead === 1, ranged.text);
  check("pdf range note", String(ranged.note).includes("第 2 页"), String(ranged.note));
  check("page range parser", JSON.stringify(parsePageRange("5-9")) === JSON.stringify({ first: 5, count: 5 }) && parsePageRange("abc") === null);

  const truncatedPdf = await extractDocumentText(pdfPath, { maxChars: 1000, pages: "1-3" });
  check("pdf char cap", truncatedPdf.text.length <= 1000, `${truncatedPdf.text.length}`);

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