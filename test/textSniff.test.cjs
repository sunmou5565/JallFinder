// 文本嗅探回归测试：node test/textSniff.test.cjs（需先编译主进程）
const { looksLikeText } = require("../dist-electron/workspace/textSniff.js");

let passed = 0;
let failed = 0;

function check(name, actual, expected) {
  if (actual === expected) {
    passed += 1;
  } else {
    failed += 1;
    console.error(`FAIL ${name}（期望 ${expected}，实际 ${actual}）`);
  }
}

check("空文件按文本处理", looksLikeText(Buffer.alloc(0)), true);
check("纯 ASCII", looksLikeText(Buffer.from("name: JallFinder\nversion = 1.0\n")), true);
check("中文 UTF-8", looksLikeText(Buffer.from("字幕：第一句\n第二句\n", "utf8")), true);
check("带制表符与换行", looksLikeText(Buffer.from("a\tb\r\nc\nd")), true);
check("UTF-16 BOM", looksLikeText(Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00])), true);

// GBK 中文：不是合法 UTF-8，但几乎没有控制字符
const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a, 0xb2, 0xe2, 0xca, 0xd4, 0x0a]);
check("GBK 文本", looksLikeText(gbk), true);

check("含 NUL 的二进制", looksLikeText(Buffer.from([0x41, 0x00, 0x42, 0x43])), false);
check("PNG 文件头", looksLikeText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])), false);
check("随机二进制（高控制字符比例）", looksLikeText(Buffer.from(Array.from({ length: 256 }, (_, i) => (i % 32) + 1))), false);
check("gzip 头", looksLikeText(Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x01, 0x02, 0x03])), false);

// JSON / YAML / 脚本这些常见文本
check("JSON", looksLikeText(Buffer.from('{\n  "name": "jallfinder"\n}\n')), true);
check("shell 脚本（含 ESC 转义）", looksLikeText(Buffer.from("echo \\e[31mred\\e[0m\n")), true);

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);