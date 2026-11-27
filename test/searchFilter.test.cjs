// 高级搜索语法回归测试：node test/searchFilter.test.cjs（需先编译主进程）
const { compileAdvancedFilter } = require("../dist-electron/workspace/searchFilter.js");

let passed = 0;
let failed = 0;

function entry(name, { dir = false, size = 1000, daysAgo = 0, modifiedAt, tags = [] } = {}) {
  const dot = name.lastIndexOf(".");
  return {
    name,
    path: `C:\\Users\\yhvy5\\Desktop\\JallFinder\\${name}`,
    isDirectory: dir,
    size: dir ? null : size,
    modifiedAt: modifiedAt ?? new Date(Date.now() - daysAgo * 86400000).toISOString(),
    extension: dir ? "" : (dot > 0 ? name.slice(dot + 1) : name.startsWith(".") ? name.slice(1) : "").toUpperCase(),
    tags,
  };
}

function matches(query, item, expected) {
  try {
    const actual = compileAdvancedFilter(query)(item);
    if (actual === expected) passed += 1;
    else {
      failed += 1;
      console.error(`FAIL [${query}] on ${item.name}: expected ${expected}, got ${actual}`);
    }
  } catch (cause) {
    failed += 1;
    console.error(`FAIL [${query}] threw: ${cause.message}`);
  }
}

function rejects(query, fragment) {
  try {
    compileAdvancedFilter(query);
    failed += 1;
    console.error(`FAIL [${query}] expected syntax error, but compiled`);
  } catch (cause) {
    if (!fragment || cause.message.includes(fragment)) passed += 1;
    else {
      failed += 1;
      console.error(`FAIL [${query}] wrong error: ${cause.message}`);
    }
  }
}

const png = entry("photo.png", { size: 2 * 1024 * 1024, tags: ["重要", "待整理"] });
const smallPng = entry("icon.png", { size: 500 * 1024 });
const jpg = entry("photo.jpg", { size: 2 * 1024 * 1024, tags: ["参考"] });
const video = entry("movie.mp4", { size: 50 * 1024 * 1024 });
const report = entry("季度报告.docx", { size: 18 * 1024, daysAgo: 2, tags: ["重要"] });
const oldReport = entry("年度报告.docx", { daysAgo: 400 });
const folder = entry("素材", { dir: true, tags: ["素材库"] });
const img = entry("IMG_1234.jpg");
const spaced = entry("a b.txt");
const gitignore = entry(".gitignore");
const onDay = entry("that-day.txt", { modifiedAt: new Date(2026, 10, 25, 10, 0, 0).toISOString() });

// 字段与比较（字符串值必须加引号）
matches("type=='png'", png, true);
matches("type=='png'", jpg, false);
matches("TYPE=='PNG'", png, true);
matches('type=="png"', png, true);
matches("type!='png'", jpg, true);
matches("name=='photo.png'", png, true);
matches("name contains '报告'", report, true);
matches("name contains '报告'", oldReport, true);
matches("name contains '季度'", oldReport, false);
matches("Name CONTAINS '报告'", report, true);
matches("name matches '^IMG_\\d+'", img, true);
matches("name matches '^IMG_\\d+'", report, false);
matches("name matches '^IMG_\\d+'", img, true);
matches("path contains 'desktop'", png, true);
matches("type=='gitignore'", gitignore, true);
matches('name=="a b.txt"', spaced, true);
matches("dir==true", folder, true);
matches("dir==false", folder, false);
matches("dir==true", png, false);

// size / modified 保持裸值
matches("size>1MB", png, true);
matches("size>1MB", smallPng, false);
matches("size>=1KB", entry("x.bin", { size: 1024 }), true);
matches("size>=1KB", entry("x.bin", { size: 1023 }), false);
matches("size==1024", entry("x.bin", { size: 1024 }), true);
matches("size<1.5MB", smallPng, true);
matches("size>0", folder, false);
matches("size!=0", folder, false);
matches("modified>7d", report, true);
matches("modified>7d", oldReport, false);
matches("modified<7d", oldReport, true);
matches("mtime>7d", report, true);
matches("modified==2026-11-25", onDay, true);
matches("modified==2026-11-25", entry("other-day.txt", { modifiedAt: new Date(2026, 10, 24, 10, 0, 0).toISOString() }), false);
matches('modified>"2026-11-25 09:00"', onDay, true);
matches("modified>2w", oldReport, false);

// tag 字段
matches("tag=='重要'", png, true);
matches("tag=='重要'", jpg, false);
matches("tag=='重要'", report, true);
matches("tag!='重要'", jpg, true);
matches("tag!='重要'", png, false);
matches("tag contains '整理'", png, true);
matches("tag contains '整理'", jpg, false);
matches('tag=="参考"', jpg, true);
matches("tag matches /^重|参考$/", jpg, true);
matches("tag=='不重要'", png, false);

// 组合与优先级
matches("type=='png' && size>1MB", png, true);
matches("type=='png' && size>1MB", smallPng, false);
matches("type=='png' and size>1MB", png, true);
matches("type=='png' || type=='jpg'", jpg, true);
matches("type=='png' or type=='jpg'", video, false);
matches("!(type=='mp4' || type=='mkv')", video, false);
matches("!(type=='mp4' || type=='mkv')", png, true);
matches("not type=='png'", jpg, true);
matches("dir==false && !(type=='mp4' || type=='mkv')", report, true);
matches("(type=='png' || type=='jpg') && size<2MB", smallPng, true);
matches("type=='png' || type=='jpg' && size<1KB", png, true); // and 优先于 or
matches("type=='png' && size>1MB && name contains 'photo'", png, true);
matches("tag=='重要' && size>1MB", png, true);
matches("tag=='重要' && type=='docx'", report, true);

// 语法错误
rejects("type=png", "==");
rejects("type==", "不完整");
rejects("type=='png' &&", "不完整");
rejects("foo==1", "未知字段");
rejects("size==abc", "size");
rejects("modified==xx", "modified");
rejects("dir==yes", "true");
rejects("name=='abc", "引号");
rejects("size contains 1", "contains");
rejects("(type=='png'", "括号");
rejects("type=='png' size>1MB", "意外");
rejects("type & png", "&&");

// 字符串字段必须加引号
rejects("type==png", "引号");
rejects("name contains 报告", "引号");
rejects("tag==重要", "引号");
rejects("path contains desktop", "引号");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);