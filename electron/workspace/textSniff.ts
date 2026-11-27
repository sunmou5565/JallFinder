/**
 * 按内容判断一段样本是不是文本，而不是靠扩展名。
 *
 * 判据（从严到松）：
 * 1. 带 UTF-16 BOM → 文本（后续按原样展示）；
 * 2. 含 NUL 字节 → 二进制（文本文件不会出现 NUL）；
 * 3. 统计控制字符占比（\t \n \v \f \r 与 ESC 除外），超过 2% 视为二进制。
 *
 * 第 3 条同时覆盖两种情况：UTF-8 与 GBK 等非 UTF-8 编码的中文文本控制字符都极少；
 * 而压缩包、图片、可执行文件里控制字符密集。不做严格 UTF-8 校验，
 * 否则 GBK 文本会被误判成二进制。
 */
export function looksLikeText(sample: Buffer): boolean {
  if (sample.length === 0) return true;
  if (sample[0] === 0xff && sample[1] === 0xfe) return true;
  if (sample[0] === 0xfe && sample[1] === 0xff) return true;
  if (sample.includes(0)) return false;

  let suspicious = 0;
  for (const byte of sample) {
    if (byte < 7 || (byte > 13 && byte < 32 && byte !== 27)) suspicious += 1;
  }
  return suspicious / sample.length < 0.02;
}