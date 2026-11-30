import path from "node:path";
import fs from "node:fs/promises";
import type { Dirent } from "node:fs";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { shell } from "electron";
import { probeMediaFile as probeMedia } from "../media/probe";
import { isHiddenDirent } from "../workspace/hiddenEntries";
import { listArchive } from "./archives";
import { documentKindOf, extractDocumentText, legacyDocumentHint } from "./documents";
import { isImageFile, readImagePart, type ImagePart } from "./vision";
import { compileAdvancedFilter } from "../workspace/searchFilter";
import { createTagResolver, fileIdKey, findWorkspaceRoot, readWorkspaceTags, relativeKey, saveWorkspaceTags } from "../tags/ipc";
import {
  DELETE_TOOL_NAME,
  MAX_HASH_BYTES,
  MAX_HASH_FILES,
  PALETTE_HELP,
  TAG_PALETTE,
  TRASH_TOOL_NAME,
  WRITE_TOOL_NAME,
} from "./constants";

export { AI_TOOL_DEFINITIONS } from "./toolDefinitions";

function resolveTagColor(value: unknown, fallback: string) {
  if (typeof value !== "string" || !value.trim()) return fallback;
  const raw = value.trim();
  if (TAG_PALETTE[raw]) return TAG_PALETTE[raw];
  const named = Object.entries(TAG_PALETTE).find(([label]) => label === raw.toLowerCase());
  if (named) return named[1];
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw.toLowerCase();
  throw new Error(`颜色无效：${PALETTE_HELP}`);
}

/** AI 工具：全部用 Node fs 实现，不调用任何系统命令 */

interface Workspace {
  name: string;
  path: string;
}

export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolExecutionResult {
  ok: boolean;
  data?: unknown;
  error?: string;
  /** 需要以图像内容回传给模型的数据（view_image 用） */
  images?: ImagePart[];
}

const MAX_READ_BYTES = 200 * 1024;
const MAX_READ_CHARS = 20000;
const MAX_LIST_ENTRIES = 500;
const MAX_TREE_ENTRIES = 600;
const MAX_TREE_DEPTH = 6;
const MAX_SEARCH_RESULTS = 500;
const MAX_SEARCH_SCANNED = 40000;
const MAX_CONTENT_FILES = 3000;
const MAX_USAGE_ENTRIES = 200000;
const SEQUENCE_PATTERN = /^(.*?)(\d{3,7})(\.[^.]+)$/;
const SEARCH_SKIP_DIRS = new Set([".git", "node_modules", "dist", "dist-electron", ".next", "build", ".cache", ".idea", ".vscode"]);

function insideWorkspace(target: string, workspaces: Workspace[]) {
  return workspaces.some((workspace) => {
    const relative = path.relative(workspace.path, target);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  });
}

/** 校验路径必须落在某个已添加的工作区内 */
export function guardPath(rawValue: unknown, workspaces: Workspace[], label = "路径"): string {
  if (typeof rawValue !== "string" || rawValue.trim() === "") throw new Error(`${label}为空`);
  const resolved = path.resolve(rawValue.trim());
  if (workspaces.length === 0) throw new Error("尚未添加任何工作区，请先在左侧添加工作区");
  if (!insideWorkspace(resolved, workspaces)) {
    const available = workspaces.map((workspace) => workspace.path).join("、");
    throw new Error(`${label}不在任何工作区内：${resolved}。可用工作区：${available}`);
  }
  return resolved;
}

function entryKind(stats: Awaited<ReturnType<typeof fs.lstat>>) {
  if (stats.isDirectory()) return "directory";
  if (stats.isSymbolicLink()) return "symlink";
  return "file";
}

async function listDirectory(target: string) {
  // .jallfinder 这类内部元数据目录不展示（与界面保持一致）
  const children = (await fs.readdir(target, { withFileTypes: true })).filter((child) => !isHiddenDirent(child));
  const entries = [] as {
    name: string;
    type: string;
    size: number | null;
    modifiedAt: string;
  }[];
  for (const child of children.slice(0, MAX_LIST_ENTRIES)) {
    const childPath = path.join(target, child.name);
    try {
      const stats = await fs.lstat(childPath);
      entries.push({
        name: child.name,
        type: entryKind(stats),
        size: stats.isDirectory() ? null : Number(stats.size),
        modifiedAt: stats.mtime.toISOString(),
      });
    } catch {
      entries.push({ name: child.name, type: "unknown", size: null, modifiedAt: "" });
    }
  }
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, "zh-CN") : a.type === "directory" ? -1 : 1));
  return {
    path: target,
    total: children.length,
    truncated: children.length > MAX_LIST_ENTRIES,
    entries,
  };
}

async function readTextFile(target: string) {
  const stats = await fs.lstat(target);
  if (stats.isDirectory()) throw new Error("这是一个目录，请用 list_directory 或 directory_tree");
  if (stats.size > MAX_READ_BYTES) throw new Error(`文件过大（${Math.round(stats.size / 1024)} KB），超过 200 KB 读取上限`);
  const buffer = await fs.readFile(target);
  if (buffer.includes(0)) throw new Error("看起来是二进制文件，暂不支持读取");
  const text = buffer.toString("utf8");
  return {
    path: target,
    size: Number(stats.size),
    truncated: text.length > MAX_READ_CHARS,
    content: text.length > MAX_READ_CHARS ? text.slice(0, MAX_READ_CHARS) : text,
  };
}

/** read_file 的实际入口：文本 / 文档 / 旧版格式 / 图片 / 压缩包分流处理 */
async function readFileContent(target: string, pages?: unknown) {
  const legacyHint = legacyDocumentHint(target);
  if (legacyHint) throw new Error(legacyHint);
  if (documentKindOf(target)) {
    return extractDocumentText(target, { pages: typeof pages === "string" ? pages : undefined });
  }
  if (isImageFile(target)) throw new Error("这是图片文件，请改用 view_image 查看图片内容");
  const head = await readFileHead(target, 4);
  if (head.length >= 4 && head.readUInt32LE(0) === 0x04034b50) {
    throw new Error("这是 ZIP 压缩包，请用 list_archive 查看里面的文件清单");
  }
  return readTextFile(target);
}

async function readFileHead(target: string, length: number) {
  const handle = await fs.open(target, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function createEntry(target: string, kind: string, content: unknown) {
  const exists = await fs.lstat(target).then(() => true).catch(() => false);
  if (exists) throw new Error(`目标已存在：${target}`);
  if (kind === "directory") {
    await fs.mkdir(target);
    return { path: target, kind };
  }
  if (kind !== "file") throw new Error(`不支持的类型：${kind}`);
  const text = typeof content === "string" ? content : "";
  await fs.mkdir(path.dirname(target), { recursive: true }).catch(() => {});
  await fs.writeFile(target, text, { encoding: "utf8", flag: "wx" });
  return { path: target, kind, bytes: Buffer.byteLength(text, "utf8") };
}

async function moveEntry(source: string, destination: string) {
  const sourceStats = await fs.lstat(source);
  const destinationStats = await fs.stat(destination).catch(() => null);
  const target = destinationStats?.isDirectory() ? path.join(destination, path.basename(source)) : destination;

  const relative = path.relative(source, target);
  if (sourceStats.isDirectory() && relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)) {
    throw new Error("不能把目录移动到自身内部");
  }
  const targetExists = await fs.lstat(target).then(() => true).catch(() => false);
  if (targetExists && path.resolve(target) !== path.resolve(source)) {
    throw new Error(`目标位置已存在同名项目：${target}`);
  }
  await fs.mkdir(path.dirname(target), { recursive: true }).catch(() => {});
  try {
    await fs.rename(source, target);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EXDEV") throw cause;
    await fs.cp(source, target, { recursive: sourceStats.isDirectory(), errorOnExist: true, force: false });
    await fs.rm(source, { recursive: sourceStats.isDirectory() });
  }
  return { from: source, to: target };
}

async function directoryTree(root: string, depth: number) {
  const lines: string[] = [];
  let count = 0;
  let truncated = false;

  const walk = async (current: string, prefix: string, level: number): Promise<void> => {
    if (truncated) return;
    let children;
    try {
      children = (await fs.readdir(current, { withFileTypes: true })).filter((child) => !isHiddenDirent(child));
    } catch {
      lines.push(`${prefix}  [无法读取]`);
      return;
    }
    children.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name, "zh-CN");
    });
    for (let index = 0; index < children.length; index += 1) {
      if (count >= MAX_TREE_ENTRIES) {
        truncated = true;
        return;
      }
      const child = children[index];
      const isLast = index === children.length - 1;
      const connector = isLast ? "└─ " : "├─ ";
      const suffix = child.isDirectory() ? "/" : "";
      lines.push(`${prefix}${connector}${child.name}${suffix}`);
      count += 1;
      if (child.isDirectory() && level < depth) {
        await walk(path.join(current, child.name), `${prefix}${isLast ? "   " : "│  "}`, level + 1);
      }
    }
  };

  await walk(root, "", 1);
  return { root, depth, truncated, count, tree: lines.join("\n") };
}

async function searchFiles(root: string, args: Record<string, unknown>) {
  const filterValue = typeof args.filter === "string" ? args.filter.trim() : "";
  const queryValue = typeof args.query === "string" ? args.query.trim() : "";
  const contentValue = typeof args.content === "string" ? args.content : "";
  if (!filterValue && !queryValue && !contentValue) {
    throw new Error("至少要提供一个条件：filter（高级表达式）、query（文件名包含）或 content（内容包含）");
  }

  const predicate = filterValue ? compileAdvancedFilter(filterValue) : null;
  const tagResolver = predicate ? await createTagResolver(root).catch(() => null) : null;
  const nameNeedle = queryValue.toLowerCase();
  const includeDirectories = args.includeDirectories === true;
  const skipCommonDirs = args.skipCommonDirs !== false;
  const depthLimit = Math.min(20, Math.max(1, Number(args.depth) || 12));
  const maxResults = Math.min(MAX_SEARCH_RESULTS, Math.max(1, Number(args.maxResults) || 100));

  let contentMatcher: RegExp | null = null;
  if (contentValue) {
    if (args.contentRegex === true) {
      try {
        contentMatcher = new RegExp(contentValue, "iu");
      } catch {
        throw new Error("contentRegex 为 true 时 content 必须是有效的正则表达式");
      }
    } else {
      contentMatcher = new RegExp(contentValue.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
    }
  }

  const matches: {
    path: string;
    name: string;
    type: "file" | "directory";
    size: number | null;
    modifiedAt: string;
    line?: number;
    preview?: string;
  }[] = [];
  let scanned = 0;
  let contentFilesRead = 0;
  let truncated = false;

  const pending: { dir: string; level: number }[] = [{ dir: root, level: 1 }];
  while (pending.length > 0) {
    if (truncated) break;
    const { dir, level } = pending.shift()!;
    let children;
    try {
      children = (await fs.readdir(dir, { withFileTypes: true })).filter((child) => !isHiddenDirent(child));
    } catch {
      continue;
    }
    for (const child of children) {
      if (truncated) break;
      if (child.isSymbolicLink()) continue;
      if (skipCommonDirs && child.isDirectory() && SEARCH_SKIP_DIRS.has(child.name)) continue;
      scanned += 1;
      if (scanned > MAX_SEARCH_SCANNED) {
        truncated = true;
        break;
      }
      const childPath = path.join(dir, child.name);
      let stats;
      try {
        // bigint 才能拿到完整 64 位 ino（文件 ID 用于标签匹配）
        stats = await fs.lstat(childPath, { bigint: true });
      } catch {
        continue;
      }
      const isDirectory = stats.isDirectory();
      if (isDirectory && level < depthLimit) pending.push({ dir: childPath, level: level + 1 });
      if (isDirectory && !includeDirectories) continue;
      if (!isDirectory && contentMatcher && contentFilesRead >= MAX_CONTENT_FILES) {
        truncated = true;
        break;
      }

      const entry = {
        name: child.name,
        path: childPath,
        isDirectory,
        size: isDirectory ? null : Number(stats.size),
        modifiedAt: stats.mtime.toISOString(),
        extension: isDirectory ? "" : (path.extname(child.name).slice(1) || (child.name.startsWith(".") ? child.name.slice(1) : "")).toUpperCase(),
        fileId: `${stats.dev}:${stats.ino}`,
        tags: [] as string[],
      };
      if (tagResolver) entry.tags = tagResolver(entry);

      if (predicate && !predicate(entry)) continue;
      if (nameNeedle && !child.name.toLowerCase().includes(nameNeedle)) continue;

      let line: number | undefined;
      let preview: string | undefined;
      if (contentMatcher && !isDirectory) {
        if (stats.size > BigInt(MAX_READ_BYTES)) continue;
        contentFilesRead += 1;
        let buffer;
        try {
          buffer = await fs.readFile(childPath);
        } catch {
          continue;
        }
        if (buffer.includes(0)) continue;
        const text = buffer.toString("utf8");
        const lines = text.split(/\r?\n/);
        for (let index = 0; index < lines.length; index += 1) {
          if (contentMatcher.test(lines[index])) {
            line = index + 1;
            preview = lines[index].trim().slice(0, 160);
            break;
          }
        }
        if (line === undefined) continue;
      }

      matches.push({
        path: childPath,
        name: child.name,
        type: isDirectory ? "directory" : "file",
        size: entry.size,
        modifiedAt: entry.modifiedAt,
        line,
        preview,
      });
      if (matches.length >= maxResults) {
        truncated = true;
        break;
      }
    }
  }

  return { root, scanned, truncated, count: matches.length, matches };
}

/** 解析标签操作的目标工作区：显式指定 → 当前目录所属 → 第一个工作区 */
function resolveTagWorkspace(rawWorkspace: unknown, workspaces: Workspace[], defaultRoot?: string) {
  if (workspaces.length === 0) throw new Error("尚未添加任何工作区，请先在左侧添加");
  if (typeof rawWorkspace === "string" && rawWorkspace.trim()) {
    const byPath = findWorkspaceRoot(workspaces, path.resolve(rawWorkspace.trim()));
    if (byPath) return byPath;
    const byName = workspaces.find((workspace) => workspace.name === rawWorkspace.trim());
    if (byName) return byName.path;
    throw new Error(`找不到工作区：${rawWorkspace}`);
  }
  if (defaultRoot) {
    const owner = findWorkspaceRoot(workspaces, defaultRoot);
    if (owner) return owner;
  }
  return workspaces[0].path;
}

function newTagId() {
  return `tag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

async function checksumFiles(targets: string[], algorithm: string) {
  const results: { path: string; size?: number; hash?: string; error?: string }[] = [];
  let totalBytes = 0;
  for (const target of targets.slice(0, MAX_HASH_FILES)) {
    let stats;
    try {
      stats = await fs.lstat(target);
    } catch {
      results.push({ path: target, error: "文件不存在或无法访问" });
      continue;
    }
    if (stats.isDirectory()) {
      results.push({ path: target, error: "是目录，请指定文件" });
      continue;
    }
    if (totalBytes + stats.size > MAX_HASH_BYTES) {
      results.push({ path: target, error: `超出本次校验总量上限（${Math.round(MAX_HASH_BYTES / 1024 / 1024 / 1024)} GB）` });
      continue;
    }
    totalBytes += stats.size;
    try {
      const hash = createHash(algorithm);
      await new Promise<void>((resolve, reject) => {
        const stream = createReadStream(target);
        stream.on("data", (chunk) => hash.update(chunk));
        stream.on("end", () => resolve());
        stream.on("error", reject);
      });
      results.push({ path: target, size: stats.size, hash: hash.digest("hex") });
    } catch {
      results.push({ path: target, error: "读取失败，可能文件被占用" });
    }
  }
  return { algorithm, totalBytes, files: results };
}

async function findSequences(root: string, depthLimit: number, maxGroups: number) {
  const groups = new Map<string, { directory: string; base: string; extension: string; frames: number[] }>();
  let scanned = 0;
  let truncated = false;
  const pending: { dir: string; level: number }[] = [{ dir: root, level: 1 }];

  while (pending.length > 0 && !truncated) {
    const { dir, level } = pending.shift()!;
    let children;
    try {
      children = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      if (truncated) break;
      scanned += 1;
      if (scanned > MAX_USAGE_ENTRIES) {
        truncated = true;
        break;
      }
      const childPath = path.join(dir, child.name);
      if (child.isDirectory()) {
        if (SEARCH_SKIP_DIRS.has(child.name)) continue;
        if (level < depthLimit) pending.push({ dir: childPath, level: level + 1 });
        continue;
      }
      if (child.isSymbolicLink()) continue;
      const match = SEQUENCE_PATTERN.exec(child.name);
      if (!match) continue;
      const [, base, digits, extension] = match;
      const key = `${dir}|${base}|${extension.toLowerCase()}`;
      const group = groups.get(key) ?? { directory: dir, base, extension: extension.slice(1), frames: [] };
      group.frames.push(Number(digits));
      groups.set(key, group);
    }
  }

  const sequences = [...groups.values()]
    .filter((group) => group.frames.length >= 2)
    .map((group) => {
      const sorted = [...group.frames].sort((a, b) => a - b);
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const expected = last - first + 1;
      return {
        directory: group.directory,
        pattern: `${group.base}[####].${group.extension}`,
        frames: sorted.length,
        first,
        last,
        missing: Math.max(0, expected - sorted.length),
      };
    })
    .sort((a, b) => b.frames - a.frames)
    .slice(0, maxGroups);

  return { root, truncated, groups: sequences.length, sequences };
}

async function diskUsage(root: string, top: number) {
  let totalBytes = 0;
  let files = 0;
  let scanned = 0;
  let truncated = false;
  const children: Dirent[] = await fs.readdir(root, { withFileTypes: true }).catch(() => [] as Dirent[]);

  const measure = async (target: string): Promise<number> => {
    let sum = 0;
    const stack = [target];
    while (stack.length > 0) {
      if (scanned > MAX_USAGE_ENTRIES) {
        truncated = true;
        break;
      }
      const current = stack.pop()!;
      let entries;
      try {
        entries = await fs.readdir(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        scanned += 1;
        const entryPath = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(entryPath);
          continue;
        }
        if (entry.isSymbolicLink()) continue;
        try {
          const stats = await fs.lstat(entryPath);
          sum += stats.size;
          files += 1;
        } catch {
          // 忽略不可读项
        }
      }
    }
    return sum;
  };

  const items: { name: string; type: "directory" | "file"; bytes: number }[] = [];
  for (const child of children) {
    const childPath = path.join(root, child.name);
    if (child.isDirectory()) {
      const bytes = await measure(childPath);
      items.push({ name: child.name, type: "directory", bytes });
      totalBytes += bytes;
    } else {
      try {
        const stats = await fs.lstat(childPath);
        items.push({ name: child.name, type: "file", bytes: stats.size });
        totalBytes += stats.size;
        files += 1;
      } catch {
        // 忽略
      }
    }
  }

  items.sort((a, b) => b.bytes - a.bytes);
  return {
    root,
    totalBytes,
    totalFiles: files,
    truncated,
    items: items.slice(0, Math.max(1, Math.min(100, top))),
  };
}

async function fileInfo(target: string, workspaces: Workspace[]) {
  const stats = await fs.lstat(target, { bigint: true });
  const isDirectory = stats.isDirectory();
  let childCount: number | undefined;
  if (isDirectory) {
    childCount = (await fs.readdir(target).catch(() => [])).length;
  }
  let tags: string[] = [];
  try {
    const resolver = await createTagResolver(target);
    tags = resolver({ path: target, fileId: `${stats.dev}:${stats.ino}` });
  } catch {
    // 标签读取失败不影响其它信息
  }
  return {
    path: target,
    name: path.basename(target),
    type: isDirectory ? "directory" : "file",
    size: isDirectory ? null : Number(stats.size),
    modifiedAt: stats.mtime.toISOString(),
    createdAt: stats.birthtime?.toISOString?.() ?? "",
    extension: isDirectory ? "" : path.extname(target).slice(1).toUpperCase(),
    childCount,
    tags,
    fileId: `${stats.dev}:${stats.ino}`,
    workspace: workspaces.find((workspace) => target.toLowerCase().startsWith(workspace.path.replace(/[\\/]+$/, "").toLowerCase()))?.name ?? "",
  };
}

async function editFileText(target: string, oldText: string, newText: string, replaceAll: boolean) {
  const stats = await fs.lstat(target);
  if (stats.isDirectory()) throw new Error("这是一个目录，不能编辑");
  if (stats.size > MAX_READ_BYTES) throw new Error(`文件过大（${Math.round(stats.size / 1024)} KB），超过 200 KB 编辑上限`);
  const original = await fs.readFile(target, "utf8");
  if (!oldText) throw new Error("oldText 不能为空");
  const occurrences = original.split(oldText).length - 1;
  if (occurrences === 0) throw new Error(`文件里找不到 oldText 指定的内容（需逐字符一致，含缩进与换行）`);
  if (occurrences > 1 && !replaceAll) {
    throw new Error(`oldText 出现了 ${occurrences} 次，请给出更长的唯一片段，或设置 replaceAll=true`);
  }
  const next = replaceAll ? original.split(oldText).join(newText) : original.replace(oldText, newText);
  await fs.writeFile(target, next, "utf8");
  return { path: target, replaced: replaceAll ? occurrences : 1, bytes: Buffer.byteLength(next, "utf8") };
}

async function writeFileContent(target: string, content: string) {
  const existing = await fs.lstat(target).catch(() => null);
  if (existing?.isDirectory()) throw new Error("目标是一个目录，不能写入文件");
  await fs.mkdir(path.dirname(target), { recursive: true }).catch(() => {});
  await fs.writeFile(target, content, "utf8");
  return { path: target, mode: existing ? "overwrite" : "create", bytes: Buffer.byteLength(content, "utf8") };
}

async function copyEntry(source: string, destination: string) {
  const sourceStats = await fs.lstat(source);
  const destinationStats = await fs.stat(destination).catch(() => null);
  const target = destinationStats?.isDirectory() ? path.join(destination, path.basename(source)) : destination;
  const relative = path.relative(source, target);
  if (sourceStats.isDirectory() && relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)) {
    throw new Error("不能把目录复制到自身内部");
  }
  const targetExists = await fs.lstat(target).then(() => true).catch(() => false);
  if (targetExists) throw new Error(`目标位置已存在同名项目：${target}`);
  await fs.mkdir(path.dirname(target), { recursive: true }).catch(() => {});
  await fs.cp(source, target, { recursive: sourceStats.isDirectory(), errorOnExist: true, force: false });
  return { from: source, to: target };
}

async function trashEntries(targets: string[], workspaces: Workspace[]) {
  const trashed: string[] = [];
  const failed: { path: string; error: string }[] = [];
  for (const target of targets) {
    const isWorkspaceRoot = workspaces.some((workspace) => path.resolve(workspace.path) === path.resolve(target));
    if (isWorkspaceRoot) {
      failed.push({ path: target, error: "不能移入回收站的是工作区根目录，请先在左侧移除工作区" });
      continue;
    }
    try {
      await fs.lstat(target);
      await shell.trashItem(target);
      trashed.push(target);
    } catch (cause) {
      failed.push({ path: target, error: cause instanceof Error ? cause.message : "移入回收站失败" });
    }
  }
  return { trashed, failed };
}

async function deleteEntries(targets: string[], workspaces: Workspace[]) {
  const deleted: string[] = [];
  const failed: { path: string; error: string }[] = [];
  for (const target of targets) {
    // 禁止删除工作区根目录本身
    const isWorkspaceRoot = workspaces.some((workspace) => path.resolve(workspace.path) === path.resolve(target));
    if (isWorkspaceRoot) {
      failed.push({ path: target, error: "不能删除工作区根目录，请先在左侧移除工作区" });
      continue;
    }
    try {
      const stats = await fs.lstat(target);
      if (stats.isDirectory()) await fs.rm(target, { recursive: true, force: true });
      else await fs.unlink(target);
      deleted.push(target);
    } catch (cause) {
      failed.push({ path: target, error: cause instanceof Error ? cause.message : "删除失败" });
    }
  }
  return { deleted, failed };
}

/** 破坏性操作清单：删除 / 移入回收站 / 覆盖已有文件，需要用户一次性确认 */
export interface ApprovalTarget {
  path: string;
  isDirectory: boolean;
  /** 目录的直接子项数量（读不到为 -1） */
  children?: number;
}

export interface ApprovalPlan {
  actionLabel: string;
  paths: string[];
  items: ApprovalTarget[];
}

/** 给审批弹窗准备「是不是空目录」这类信息 */
async function describeTargets(paths: string[]): Promise<ApprovalTarget[]> {
  const items: ApprovalTarget[] = [];
  for (const target of paths) {
    try {
      const stats = await fs.lstat(target);
      if (!stats.isDirectory()) {
        items.push({ path: target, isDirectory: false });
        continue;
      }
      const children = await fs.readdir(target).then((list) => list.length).catch(() => -1);
      items.push({ path: target, isDirectory: true, children });
    } catch {
      items.push({ path: target, isDirectory: false });
    }
  }
  return items;
}

export async function planApprovals(calls: ToolCallRequest[], workspaces: Workspace[]): Promise<ApprovalPlan | null> {
  const paths: string[] = [];
  const actions = new Set<string>();

  for (const call of calls) {
    if (call.name === DELETE_TOOL_NAME || call.name === TRASH_TOOL_NAME) {
      const raw = call.arguments.paths;
      if (!Array.isArray(raw)) continue;
      let collected = 0;
      for (const item of raw) {
        try {
          paths.push(guardPath(item, workspaces));
          collected += 1;
        } catch {
          // 非法路径交由执行阶段报错
        }
      }
      if (collected > 0) actions.add(call.name === DELETE_TOOL_NAME ? "永久删除" : "移入回收站");
    }
    if (call.name === WRITE_TOOL_NAME && typeof call.arguments.path === "string") {
      try {
        const target = guardPath(call.arguments.path, workspaces, "文件路径");
        const exists = await fs.lstat(target).then(() => true).catch(() => false);
        if (exists) {
          paths.push(target);
          actions.add("覆盖写入");
        }
      } catch {
        // 非法路径交由执行阶段报错
      }
    }
  }

  if (paths.length === 0) return null;
  const unique = [...new Set(paths)];
  return { actionLabel: [...actions].join("、"), paths: unique, items: await describeTargets(unique) };
}

/** 兼容旧调用：只收集删除目标 */
export function collectDeleteTargets(call: ToolCallRequest, workspaces: Workspace[]): string[] {
  if (call.name !== DELETE_TOOL_NAME) return [];
  const raw = call.arguments.paths;
  if (!Array.isArray(raw)) return [];
  const targets: string[] = [];
  for (const item of raw) {
    try {
      targets.push(guardPath(item, workspaces));
    } catch {
      // 非法路径交给执行阶段报错，不进入审批列表
    }
  }
  return targets;
}

export async function executeTool(
  call: ToolCallRequest,
  workspaces: Workspace[],
  options: { deleteApproved: boolean; defaultRoot?: string; viewImageDisabled?: boolean },
): Promise<ToolExecutionResult> {
  try {
    const args = call.arguments;
    switch (call.name) {
      case "list_directory": {
        const target = guardPath(args.path, workspaces, "目录路径");
        const stats = await fs.stat(target);
        if (!stats.isDirectory()) throw new Error("不是目录");
        return { ok: true, data: await listDirectory(target) };
      }
      case "read_file": {
        const target = guardPath(args.path, workspaces, "文件路径");
        return { ok: true, data: await readFileContent(target, args.pages) };
      }
      case "list_archive": {
        const target = guardPath(args.path, workspaces, "压缩包路径");
        const limit = Number(args.limit);
        return { ok: true, data: await listArchive(target, { limit: Number.isFinite(limit) && limit > 0 ? limit : undefined }) };
      }
      case "view_image": {
        if (options.viewImageDisabled) {
          return { ok: false, error: "本轮图片已达到上限（12 张），不要再调用 view_image；请根据文件名、扩展名和元数据继续判断" };
        }
        const target = guardPath(args.path, workspaces, "图片路径");
        if (!isImageFile(target)) throw new Error("只支持图片文件（png / jpg / jpeg / webp / gif / bmp）");
        const stats = await fs.stat(target);
        const image = await readImagePart(target);
        return {
          ok: true,
          data: {
            path: target,
            bytes: Number(stats.size),
            note: "图片内容已附加在本条工具结果之后，直接根据图像回答即可",
          },
          images: [image],
        };
      }
      case "search_files": {
        const rawRoot = typeof args.root === "string" && args.root.trim()
          ? args.root
          : options.defaultRoot || workspaces[0]?.path;
        const root = guardPath(rawRoot, workspaces, "搜索根目录");
        const stats = await fs.stat(root);
        if (!stats.isDirectory()) throw new Error("搜索根目录不是目录");
        return { ok: true, data: await searchFiles(root, args) };
      }
      case "create_entry": {
        const target = guardPath(args.path, workspaces, "目标路径");
        return { ok: true, data: await createEntry(target, String(args.kind), args.content) };
      }
      case "move_entry": {
        const source = guardPath(args.source, workspaces, "源路径");
        const destination = guardPath(args.destination, workspaces, "目标路径");
        return { ok: true, data: await moveEntry(source, destination) };
      }
      case "directory_tree": {
        const target = guardPath(args.path, workspaces, "目录路径");
        const depth = Math.min(MAX_TREE_DEPTH, Math.max(1, Number(args.depth) || 3));
        return { ok: true, data: await directoryTree(target, depth) };
      }
      case "list_tags": {
        const root = resolveTagWorkspace(args.workspace, workspaces, options.defaultRoot);
        const tags = await readWorkspaceTags(root);
        const usage = new Map<string, number>();
        for (const ids of Object.values(tags.assignments)) {
          for (const id of ids) usage.set(id, (usage.get(id) ?? 0) + 1);
        }
        return {
          ok: true,
          data: {
            workspace: root,
            tags: tags.definitions.map((tag) => ({ name: tag.name, color: tag.color, files: usage.get(tag.id) ?? 0 })),
          },
        };
      }
      case "create_tag": {
        const root = resolveTagWorkspace(args.workspace, workspaces, options.defaultRoot);
        const tags = await readWorkspaceTags(root);
        const name = String(args.name ?? "").trim();
        if (!name) throw new Error("标签名不能为空");
        if (name.length > 24) throw new Error("标签名不能超过 24 个字符");
        if (tags.definitions.some((tag) => tag.name === name)) throw new Error(`标签已存在：${name}`);
        if (tags.definitions.length >= 64) throw new Error("标签数量已达上限（64 个）");
        const color = resolveTagColor(args.color, TAG_PALETTE.蓝紫);
        const definition = { id: newTagId(), name, color };
        tags.definitions.push(definition);
        await saveWorkspaceTags(root, tags);
        return { ok: true, data: { workspace: root, tag: { name: definition.name, color: definition.color } } };
      }
      case "update_tag": {
        const root = resolveTagWorkspace(args.workspace, workspaces, options.defaultRoot);
        const tags = await readWorkspaceTags(root);
        const name = String(args.name ?? "").trim();
        const definition = tags.definitions.find((tag) => tag.name === name);
        if (!definition) throw new Error(`标签不存在：${name}`);
        if (typeof args.newName === "string" && args.newName.trim()) {
          const nextName = args.newName.trim().slice(0, 24);
          if (tags.definitions.some((tag) => tag.id !== definition.id && tag.name === nextName)) {
            throw new Error(`标签名已被占用：${nextName}`);
          }
          definition.name = nextName;
        }
        if (typeof args.color === "string" && args.color.trim()) {
          definition.color = resolveTagColor(args.color, definition.color);
        }
        await saveWorkspaceTags(root, tags);
        return { ok: true, data: { workspace: root, tag: { name: definition.name, color: definition.color } } };
      }
      case "delete_tag": {
        const root = resolveTagWorkspace(args.workspace, workspaces, options.defaultRoot);
        const tags = await readWorkspaceTags(root);
        const name = String(args.name ?? "").trim();
        const definition = tags.definitions.find((tag) => tag.name === name);
        if (!definition) throw new Error(`标签不存在：${name}`);
        const assignments: Record<string, string[]> = {};
        for (const [key, ids] of Object.entries(tags.assignments)) {
          const remaining = ids.filter((id) => id !== definition.id);
          if (remaining.length > 0) assignments[key] = remaining;
        }
        const removedFiles = Object.keys(tags.assignments).length - Object.keys(assignments).length;
        await saveWorkspaceTags(root, { definitions: tags.definitions.filter((tag) => tag.id !== definition.id), assignments });
        return { ok: true, data: { workspace: root, deleted: definition.name, affectedFiles: removedFiles } };
      }
      case "tag_files": {
        const rawPaths = args.paths;
        const rawTags = args.tags;
        if (!Array.isArray(rawPaths) || rawPaths.length === 0) throw new Error("缺少文件路径列表");
        if (!Array.isArray(rawTags) || rawTags.length === 0) throw new Error("缺少标签名称列表");
        const names = rawTags.map((item) => String(item).trim()).filter(Boolean);
        const remove = args.mode === "remove";

        // 按所属工作区分组处理（标签是工作区级的）
        const groups = new Map<string, { target: string; fileId: string }[]>();
        for (const rawPath of rawPaths) {
          const target = guardPath(rawPath, workspaces, "文件路径");
          const root = findWorkspaceRoot(workspaces, target);
          if (!root) throw new Error(`路径不在任何工作区内：${target}`);
          const stats = await fs.lstat(target, { bigint: true });
          const list = groups.get(root) ?? [];
          list.push({ target, fileId: `${stats.dev}:${stats.ino}` });
          groups.set(root, list);
        }

        const changed: string[] = [];
        for (const [root, items] of groups) {
          const tags = await readWorkspaceTags(root);
          const ids: string[] = [];
          for (const name of names) {
            const definition = tags.definitions.find((tag) => tag.name === name);
            if (!definition) {
              const available = tags.definitions.map((tag) => tag.name).join("、") || "无";
              throw new Error(`标签不存在：${name}（现有标签：${available}）`);
            }
            ids.push(definition.id);
          }
          for (const item of items) {
            const key = fileIdKey(item.fileId);
            const legacyKey = relativeKey(root, item.target);
            const current = new Set(tags.assignments[key] ?? tags.assignments[legacyKey] ?? []);
            if (remove) for (const id of ids) current.delete(id);
            else for (const id of ids) current.add(id);
            delete tags.assignments[legacyKey];
            if (current.size === 0) delete tags.assignments[key];
            else tags.assignments[key] = [...current];
            changed.push(item.target);
          }
          await saveWorkspaceTags(root, tags);
        }
        return { ok: true, data: { mode: remove ? "remove" : "add", tags: names, files: changed.length, paths: changed } };
      }
      case "media_info": {
        const target = guardPath(args.path, workspaces, "文件路径");
        return { ok: true, data: await probeMedia(target) };
      }
      case "checksum": {
        const raw = args.paths;
        if (!Array.isArray(raw) || raw.length === 0) throw new Error("缺少文件路径列表");
        const algorithm = args.algorithm === "sha1" || args.algorithm === "sha256" ? args.algorithm : "md5";
        return { ok: true, data: await checksumFiles(raw.map((item) => guardPath(item, workspaces, "文件路径")), algorithm) };
      }
      case "find_sequences": {
        const root = guardPath(
          typeof args.root === "string" && args.root.trim() ? args.root : options.defaultRoot || workspaces[0]?.path,
          workspaces, "搜索根目录",
        );
        const depth = Math.min(12, Math.max(1, Number(args.depth) || 6));
        const maxGroups = Math.min(500, Math.max(1, Number(args.maxResults) || 100));
        return { ok: true, data: await findSequences(root, depth, maxGroups) };
      }
      case "disk_usage": {
        const root = guardPath(
          typeof args.root === "string" && args.root.trim() ? args.root : options.defaultRoot || workspaces[0]?.path,
          workspaces, "目录路径",
        );
        const top = Number(args.top) || 15;
        return { ok: true, data: await diskUsage(root, top) };
      }
      case "file_info": {
        const target = guardPath(args.path, workspaces, "路径");
        return { ok: true, data: await fileInfo(target, workspaces) };
      }
      case "edit_file": {
        const target = guardPath(args.path, workspaces, "文件路径");
        return {
          ok: true,
          data: await editFileText(target, String(args.oldText ?? ""), String(args.newText ?? ""), args.replaceAll === true),
        };
      }
      case WRITE_TOOL_NAME: {
        const target = guardPath(args.path, workspaces, "文件路径");
        if (typeof args.content !== "string") throw new Error("content 必须是字符串");
        const exists = await fs.lstat(target).then(() => true).catch(() => false);
        if (exists && !options.deleteApproved) return { ok: false, error: "覆盖已有文件需要用户确认，用户未批准" };
        return { ok: true, data: await writeFileContent(target, args.content) };
      }
      case "copy_entry": {
        const source = guardPath(args.source, workspaces, "源路径");
        const destination = guardPath(args.destination, workspaces, "目标路径");
        return { ok: true, data: await copyEntry(source, destination) };
      }
      case TRASH_TOOL_NAME: {
        const raw = args.paths;
        if (!Array.isArray(raw) || raw.length === 0) throw new Error("缺少要移入回收站的路径");
        if (!options.deleteApproved) return { ok: false, error: "用户未批准回收站操作" };
        return { ok: true, data: await trashEntries(raw.map((item) => guardPath(item, workspaces, "回收站路径")), workspaces) };
      }
      case DELETE_TOOL_NAME: {
        const raw = args.paths;
        if (!Array.isArray(raw) || raw.length === 0) throw new Error("缺少要删除的路径");
        if (!options.deleteApproved) return { ok: false, error: "用户未批准删除操作" };
        const targets = raw.map((item) => guardPath(item, workspaces, "删除路径"));
        return { ok: true, data: await deleteEntries(targets, workspaces) };
      }
      default:
        return { ok: false, error: `未知工具：${call.name}` };
    }
  } catch (cause) {
    return { ok: false, error: cause instanceof Error ? cause.message : "工具执行失败" };
  }
}
