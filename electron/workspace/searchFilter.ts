// 高级搜索：字段过滤表达式语法
// 字段：name / type / path / tag / size / modified(mtime) / dir
// 比较：== != > >= < <= contains matches
// 组合：&& (and)、|| (or)、! (not)、括号分组；优先级 not > and > or
// 值：字符串字段（name/type/path/tag）必须用单引号或双引号括起来，例如 type=='png'、tag=="待整理"；
//     数值/时间/布尔字段（size/modified/dir）可直接写裸值；
//     matches 支持正则字面量 /…/flags；
//     size 支持 B/KB/MB/GB/TB（1024 进制）；
//     modified 支持 YYYY-MM-DD、"YYYY-MM-DD HH:mm[:ss]"、相对时间 30m/24h/7d/2w（距今）

export interface FilterEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number | null;
  modifiedAt: string;
  extension: string;
  /** 该文件上已打的标签名（用于 tag 字段过滤） */
  tags?: string[];
}

export type FilterPredicate = (entry: FilterEntry) => boolean;

type Token = { kind: "word" | "op" | "regex"; value: string; pos: number; flags?: string; quoted?: boolean };

function syntaxError(pos: number, message: string) {
  return new Error(`高级搜索语法错误（第 ${pos + 1} 个字符）：${message}`);
}

function tokenize(query: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < query.length) {
    const ch = query[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i += 1;
      let value = "";
      while (i < query.length && query[i] !== quote) {
        if (query[i] === "\\" && i + 1 < query.length) {
          const nextChar = query[i + 1];
          // 只对引号和反斜杠本身解转义，其余（如正则里的 \d）原样保留
          if (nextChar === quote || nextChar === "\\") {
            value += nextChar;
            i += 2;
          } else {
            value += "\\";
            i += 1;
          }
        } else {
          value += query[i];
          i += 1;
        }
      }
      if (i >= query.length) throw syntaxError(start, "引号未闭合");
      i += 1;
      tokens.push({ kind: "word", value, pos: start, quoted: true });
      continue;
    }
    const two = query.slice(i, i + 2);
    if (two === "==" || two === "!=" || two === ">=" || two === "<=" || two === "&&" || two === "||") {
      tokens.push({ kind: "op", value: two, pos: i });
      i += 2;
      continue;
    }
    if (ch === ">" || ch === "<" || ch === "!" || ch === "(" || ch === ")") {
      tokens.push({ kind: "op", value: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === "&" || ch === "|") throw syntaxError(i, `逻辑运算请写 ${ch}${ch}（或 and / or）`);
    if (ch === "=") throw syntaxError(i, "相等比较请写 ==");
    if (ch === "/") {
      // 正则字面量 /…/flags：内部空格与运算符字符不再被切分
      const start = i;
      i += 1;
      let source = "";
      let closed = false;
      while (i < query.length) {
        if (query[i] === "\\" && i + 1 < query.length) {
          source += query[i] + query[i + 1];
          i += 2;
          continue;
        }
        if (query[i] === "/") {
          closed = true;
          i += 1;
          break;
        }
        source += query[i];
        i += 1;
      }
      if (!closed) throw syntaxError(start, "正则字面量未闭合（缺少 /）");
      let flags = "";
      while (i < query.length && /[a-z]/i.test(query[i])) {
        flags += query[i];
        i += 1;
      }
      if (!/^[dgimsuvy]*$/.test(flags)) throw syntaxError(start, `无效的正则标志「${flags}」`);
      tokens.push({ kind: "regex", value: source, flags, pos: start });
      continue;
    }
    const start = i;
    while (i < query.length && !/[\s()&|!=<>"']/.test(query[i])) i += 1;
    tokens.push({ kind: "word", value: query.slice(start, i), pos: start });
  }
  return tokens;
}

const FIELD_ALIASES: Record<string, string> = { mtime: "modified" };
const FIELDS = new Set(["name", "type", "path", "tag", "size", "modified", "dir"]);
/** 这些字段的值是字符串，必须加引号 */
const STRING_FIELDS = new Set(["name", "type", "path", "tag"]);
const COMPARISONS = new Set(["==", "!=", ">", ">=", "<", "<=", "contains", "matches"]);

function parseSize(text: string, pos: number): number {
  const match = /^(\d+(?:\.\d+)?)(b|kb|mb|gb|tb)?$/i.exec(text.trim());
  if (!match) throw syntaxError(pos, `size 需要数字，可带单位 B/KB/MB/GB/TB，收到「${text}」`);
  const units = ["b", "kb", "mb", "gb", "tb"];
  const exponent = match[2] ? units.indexOf(match[2].toLowerCase()) : 0;
  return Number(match[1]) * 1024 ** exponent;
}

function parseModified(text: string, pos: number): { timestamp: number; dateOnly: boolean } {
  const trimmed = text.trim();
  const relative = /^(\d+(?:\.\d+)?)(m|h|d|w)$/i.exec(trimmed);
  if (relative) {
    const unitMs: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
    return { timestamp: Date.now() - Number(relative[1]) * unitMs[relative[2].toLowerCase()], dateOnly: false };
  }
  const iso = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$/.exec(trimmed);
  if (iso) {
    const timestamp = new Date(trimmed.replace(" ", "T")).getTime();
    if (!Number.isNaN(timestamp)) return { timestamp, dateOnly: !iso[1] };
  }
  throw syntaxError(pos, `modified 需要日期（2026-01-01）、日期时间（"2026-01-01 12:00"）或相对时间（7d、24h），收到「${text}」`);
}

function parseBoolean(text: string, pos: number): boolean {
  const lower = text.trim().toLowerCase();
  if (lower === "true") return true;
  if (lower === "false") return false;
  throw syntaxError(pos, `dir 需要 true 或 false，收到「${text}」`);
}

function buildComparison(field: string, op: string, rawValue: string, pos: number, regexFlags?: string): FilterPredicate {
  if (!COMPARISONS.has(op)) throw syntaxError(pos, `不支持的比较运算「${op}」`);

  if (field === "dir") {
    if (op !== "==" && op !== "!=") throw syntaxError(pos, "dir 只支持 == 和 !=");
    const expected = parseBoolean(rawValue, pos);
    return (entry) => (entry.isDirectory === expected) === (op === "==");
  }

  if (field === "size") {
    if (op === "contains" || op === "matches") throw syntaxError(pos, "size 不支持 contains / matches");
    const expected = parseSize(rawValue, pos);
    return (entry) => {
      if (entry.size === null) return false; // 文件夹没有大小，size 比较不匹配文件夹
      switch (op) {
        case "==": return entry.size === expected;
        case "!=": return entry.size !== expected;
        case ">": return entry.size > expected;
        case ">=": return entry.size >= expected;
        case "<": return entry.size < expected;
        default: return entry.size <= expected;
      }
    };
  }

  if (field === "modified") {
    if (op === "contains" || op === "matches") throw syntaxError(pos, "modified 不支持 contains / matches");
    const { timestamp, dateOnly } = parseModified(rawValue, pos);
    return (entry) => {
      const actual = Date.parse(entry.modifiedAt);
      if (Number.isNaN(actual)) return false;
      if (dateOnly && (op === "==" || op === "!=")) {
        const withinDay = actual >= timestamp && actual < timestamp + 86_400_000;
        return op === "==" ? withinDay : !withinDay;
      }
      switch (op) {
        case "==": return actual === timestamp;
        case "!=": return actual !== timestamp;
        case ">": return actual > timestamp;
        case ">=": return actual >= timestamp;
        case "<": return actual < timestamp;
        default: return actual <= timestamp;
      }
    };
  }

  // tag 字段：任一标签满足即可；!= 表示没有任何标签满足
  if (field === "tag") {
    if (op === "matches") {
      let pattern: RegExp;
      try {
        pattern = regexFlags !== undefined ? new RegExp(rawValue, regexFlags) : new RegExp(rawValue, "iu");
      } catch {
        throw syntaxError(pos, "matches 的正则表达式无效，请检查括号、方括号和转义符");
      }
      return (entry) => (entry.tags ?? []).some((tag) => pattern.test(tag));
    }
    const expected = rawValue.toLowerCase();
    return (entry) => {
      const tags = (entry.tags ?? []).map((tag) => tag.toLowerCase());
      switch (op) {
        case "==": return tags.includes(expected);
        case "!=": return !tags.includes(expected);
        case "contains": return tags.some((tag) => tag.includes(expected));
        case ">": return tags.some((tag) => tag > expected);
        case ">=": return tags.some((tag) => tag >= expected);
        case "<": return tags.some((tag) => tag < expected);
        default: return tags.some((tag) => tag <= expected);
      }
    };
  }

  // 字符串字段：name / type / path，统一小写比较
  const expected = rawValue.toLowerCase();
  let extract: (entry: FilterEntry) => string;
  if (field === "name") extract = (entry) => entry.name.toLowerCase();
  else if (field === "type") extract = (entry) => entry.extension.toLowerCase();
  else extract = (entry) => entry.path.toLowerCase();

  if (op === "matches") {
    let pattern: RegExp;
    try {
      // 字面量按用户给定标志；字符串值默认不区分大小写
      pattern = regexFlags !== undefined ? new RegExp(rawValue, regexFlags) : new RegExp(rawValue, "iu");
    } catch {
      throw syntaxError(pos, "matches 的正则表达式无效，请检查括号、方括号和转义符");
    }
    return (entry) => pattern.test(extract(entry));
  }
  return (entry) => {
    const actual = extract(entry);
    switch (op) {
      case "==": return actual === expected;
      case "!=": return actual !== expected;
      case "contains": return actual.includes(expected);
      case ">": return actual > expected;
      case ">=": return actual >= expected;
      case "<": return actual < expected;
      default: return actual <= expected;
    }
  };
}

class Parser {
  private index = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token | null {
    return this.tokens[this.index] ?? null;
  }

  private next(): Token {
    const token = this.peek();
    if (!token) {
      const last = this.tokens[this.tokens.length - 1];
      throw syntaxError(last ? last.pos + last.value.length : 0, "表达式不完整，缺少字段或值");
    }
    this.index += 1;
    return token;
  }

  private isWord(token: Token | null, value: string): boolean {
    return token !== null && token.kind === "word" && token.value.toLowerCase() === value;
  }

  private isOp(token: Token | null, value: string): boolean {
    return token !== null && token.kind === "op" && token.value === value;
  }

  parse(): FilterPredicate {
    if (this.tokens.length === 0) throw new Error("高级搜索表达式为空");
    const predicate = this.parseOr();
    const rest = this.peek();
    if (rest) throw syntaxError(rest.pos, `意外的「${rest.value}」，请检查运算符或括号`);
    return predicate;
  }

  private parseOr(): FilterPredicate {
    let left = this.parseAnd();
    while (this.isOp(this.peek(), "||") || this.isWord(this.peek(), "or")) {
      this.next();
      const right = this.parseAnd();
      const previous = left;
      left = (entry) => previous(entry) || right(entry);
    }
    return left;
  }

  private parseAnd(): FilterPredicate {
    let left = this.parseUnary();
    while (this.isOp(this.peek(), "&&") || this.isWord(this.peek(), "and")) {
      this.next();
      const right = this.parseUnary();
      const previous = left;
      left = (entry) => previous(entry) && right(entry);
    }
    return left;
  }

  private parseUnary(): FilterPredicate {
    if (this.isOp(this.peek(), "!") || this.isWord(this.peek(), "not")) {
      this.next();
      const inner = this.parseUnary();
      return (entry) => !inner(entry);
    }
    return this.parsePrimary();
  }

  private parsePrimary(): FilterPredicate {
    if (this.isOp(this.peek(), "(")) {
      this.next();
      const inner = this.parseOr();
      if (!this.isOp(this.peek(), ")")) {
        const token = this.peek();
        throw syntaxError(token ? token.pos : 0, "缺少右括号 )");
      }
      this.next();
      return inner;
    }
    const fieldToken = this.next();
    if (fieldToken.kind !== "word") throw syntaxError(fieldToken.pos, `此处需要字段名，收到「${fieldToken.value}」`);
    const field = FIELD_ALIASES[fieldToken.value.toLowerCase()] ?? fieldToken.value.toLowerCase();
    if (!FIELDS.has(field)) {
      throw syntaxError(fieldToken.pos, `未知字段「${fieldToken.value}」（可用：name、type、path、tag、size、modified、dir）`);
    }
    const opToken = this.next();
    const op = opToken.kind === "word" ? opToken.value.toLowerCase() : opToken.value;
    if (!COMPARISONS.has(op)) throw syntaxError(opToken.pos, `此处需要比较运算（== != > >= < <= contains matches），收到「${opToken.value}」`);
    const valueToken = this.next();
    if (valueToken.kind === "op") throw syntaxError(valueToken.pos, `此处需要值，收到「${valueToken.value}」`);
    if (valueToken.kind === "regex" && op !== "matches") {
      throw syntaxError(valueToken.pos, "正则字面量只能用于 matches");
    }
    // 字符串字段的值必须加引号，避免歧义（中文、空格、特殊字符）
    if (STRING_FIELDS.has(field) && valueToken.kind === "word" && !valueToken.quoted) {
      throw syntaxError(valueToken.pos, `「${field}」的值需要用单引号或双引号括起来，例如 ${field}=='${valueToken.value}'`);
    }
    return buildComparison(field, op, valueToken.value, valueToken.pos, valueToken.kind === "regex" ? valueToken.flags : undefined);
  }
}

export function compileAdvancedFilter(query: string): FilterPredicate {
  if (query.length > 1024) throw new Error("高级搜索表达式不能超过 1024 个字符");
  return new Parser(tokenize(query)).parse();
}
