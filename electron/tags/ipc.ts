import path from "node:path";
import fs from "node:fs/promises";
import { ipcMain } from "electron";
import { parse, stringify } from "yaml";
import { getConfig, updateConfig } from "../config/store";

/** 工作区内的标签存储：<工作区根>/.af/tags.yaml */

interface TagDefinition {
  id: string;
  name: string;
  color: string;
}
interface TagsState {
  definitions: TagDefinition[];
  assignments: Record<string, string[]>;
}

export const TAGS_DIR = ".jallfinder";
/** 旧版本（Afine 时期）的元数据目录，读取不到新目录时自动迁移 */
const LEGACY_TAGS_DIR = ".af";
const TAGS_FILE = "tags.yaml";
const MAX_TAGS = 64;
const MAX_ASSIGNMENTS = 20000;

function tagsPath(workspaceRoot: string) {
  return path.join(workspaceRoot, TAGS_DIR, TAGS_FILE);
}

/** 相对键：统一 / 分隔 */
export function relativeKey(root: string, target: string) {
  const trimmedRoot = root.replace(/[\\/]+$/, "");
  return target.slice(trimmedRoot.length).replace(/^[\\/]+/, "").replace(/\\/g, "/");
}

/** 找到包含该路径的工作区（嵌套时取最长匹配） */
export function findWorkspaceRoot(workspaces: { path: string }[], target: string) {
  return workspaces
    .filter((workspace) => {
      const root = workspace.path.replace(/[\\/]+$/, "").toLowerCase();
      const normalized = target.replace(/[\\/]+$/, "").toLowerCase();
      return normalized === root || normalized.startsWith(`${root}\\`) || normalized.startsWith(`${root}/`);
    })
    .sort((a, b) => b.path.length - a.path.length)[0]?.path ?? "";
}

export function sanitizeTags(value: unknown): TagsState {
  if (typeof value !== "object" || value === null) return { definitions: [], assignments: {} };
  const raw = value as Record<string, unknown>;
  const definitions: TagDefinition[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.definitions)) {
    for (const item of raw.definitions) {
      if (definitions.length >= MAX_TAGS) break;
      if (typeof item !== "object" || item === null) continue;
      const row = item as Record<string, unknown>;
      const id = typeof row.id === "string" ? row.id.trim() : "";
      const name = typeof row.name === "string" ? row.name.trim() : "";
      const color = typeof row.color === "string" && /^#[0-9a-fA-F]{6}$/.test(row.color) ? row.color.toLowerCase() : "";
      if (!id || !name || !color || seen.has(id)) continue;
      seen.add(id);
      definitions.push({ id, name: name.slice(0, 24), color });
    }
  }
  const knownIds = new Set(definitions.map((tag) => tag.id));
  const assignments: Record<string, string[]> = {};
  let count = 0;
  if (typeof raw.assignments === "object" && raw.assignments !== null) {
    for (const [key, value] of Object.entries(raw.assignments as Record<string, unknown>)) {
      if (count >= MAX_ASSIGNMENTS) break;
      if (!Array.isArray(value)) continue;
      const ids = [...new Set(value.filter((item): item is string => typeof item === "string" && knownIds.has(item)))];
      if (ids.length === 0) continue;
      assignments[key.replace(/\\/g, "/")] = ids;
      count += 1;
    }
  }
  return { definitions, assignments };
}

export async function readWorkspaceTags(workspaceRoot: string): Promise<TagsState> {
  try {
    const raw = await fs.readFile(tagsPath(workspaceRoot), "utf8");
    return sanitizeTags(parse(raw));
  } catch {
    // 新路径还没有：尝试旧版本目录，读到就搬到新位置
  }
  try {
    const legacy = path.join(workspaceRoot, LEGACY_TAGS_DIR, TAGS_FILE);
    const tags = sanitizeTags(parse(await fs.readFile(legacy, "utf8")));
    await writeWorkspaceTags(workspaceRoot, tags).catch(() => {});
    return tags;
  } catch {
    // 文件不存在或写坏：返回空标签，不阻塞使用
    return { definitions: [], assignments: {} };
  }
}

async function writeWorkspaceTags(workspaceRoot: string, value: unknown): Promise<TagsState> {
  const tags = sanitizeTags(value);
  const file = tagsPath(workspaceRoot);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const content = `# JallFinder 标签（属于该工作区，可手动编辑）\n${stringify(tags)}`;
  const temporary = `${file}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  await fs.rename(temporary, file);
  return tags;
}

/** 写回工作区标签（供 AI 工具等使用） */
export async function saveWorkspaceTags(workspaceRoot: string, value: unknown): Promise<TagsState> {
  return writeWorkspaceTags(workspaceRoot, value);
}

/**
 * 一次性迁移：把旧版存在全局配置里的标签按路径归属拆到各工作区的 .af/tags.yaml。
 * 完成后清空全局字段。
 */
export async function migrateLegacyTags() {
  const config = await getConfig();
  const legacy = config.tags;
  if (!legacy || (legacy.definitions.length === 0 && Object.keys(legacy.assignments).length === 0)) return;

  const workspaces = [...config.workspaces].sort((a, b) => b.path.length - a.path.length);
  const perWorkspace = new Map<string, TagsState>();

  for (const [absolutePath, ids] of Object.entries(legacy.assignments)) {
    const owner = workspaces.find((workspace) => {
      const normalizedRoot = workspace.path.replace(/[\\/]+$/, "").toLowerCase();
      const normalizedPath = absolutePath.replace(/[\\/]+$/, "").toLowerCase();
      return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}\\`) || normalizedPath.startsWith(`${normalizedRoot}/`);
    });
    if (!owner) continue;
    const bucket = perWorkspace.get(owner.path) ?? { definitions: [], assignments: {} };
    bucket.definitions = legacy.definitions;
    bucket.assignments[relativeKey(owner.path, absolutePath)] = ids;
    perWorkspace.set(owner.path, bucket);
  }

  for (const [workspaceRoot, tags] of perWorkspace) {
    try {
      const existing = await readWorkspaceTags(workspaceRoot);
      const merged: TagsState = {
        definitions: [...existing.definitions, ...tags.definitions.filter((tag) => !existing.definitions.some((item) => item.id === tag.id))],
        assignments: { ...existing.assignments, ...tags.assignments },
      };
      await writeWorkspaceTags(workspaceRoot, merged);
    } catch {
      // 迁移失败不阻塞启动
    }
  }

  await updateConfig({ tags: { definitions: [], assignments: {} } });
}

/** 文件身份键：dev:ino，重命名/移动后保持稳定 */
export function fileIdKey(fileId: string) {
  return `id:${fileId}`;
}

/**
 * 把以相对路径为键的旧标签迁移为以文件 ID 为键。
 * 由 workspace:read-directory 在每次列目录时顺带调用，只在实际发生迁移时写盘。
 */
export async function reconcileWorkspaceTags(
  directoryPath: string,
  entries: { path: string; fileId: string }[],
) {
  if (entries.length === 0) return;
  const config = await getConfig();
  const owner = config.workspaces
    .filter((workspace) => {
      const root = workspace.path.replace(/[\\/]+$/, "").toLowerCase();
      const target = directoryPath.toLowerCase();
      return target === root || target.startsWith(`${root}\\`) || target.startsWith(`${root}/`);
    })
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (!owner) return;

  const tags = await readWorkspaceTags(owner.path);
  let changed = false;
  for (const entry of entries) {
    const legacyKey = relativeKey(owner.path, entry.path);
    const ids = tags.assignments[legacyKey];
    if (!ids) continue;
    const idKey = fileIdKey(entry.fileId);
    tags.assignments[idKey] = [...new Set([...(tags.assignments[idKey] ?? []), ...ids])];
    delete tags.assignments[legacyKey];
    changed = true;
  }
  if (changed) await writeWorkspaceTags(owner.path, tags);
}

/** 找到包含该目录的工作区 */
function findOwner(workspaces: { path: string }[], target: string) {
  return workspaces
    .filter((workspace) => {
      const root = workspace.path.replace(/[\\/]+$/, "").toLowerCase();
      const normalized = target.replace(/[\\/]+$/, "").toLowerCase();
      return normalized === root || normalized.startsWith(`${root}\\`) || normalized.startsWith(`${root}/`);
    })
    .sort((a, b) => b.path.length - a.path.length)[0];
}

/** 给搜索用：返回「条目 → 标签名数组」的解析器 */
export async function createTagResolver(searchRoot: string) {
  const config = await getConfig();
  const owner = findOwner(config.workspaces, searchRoot);
  if (!owner) return () => [] as string[];
  const tags = await readWorkspaceTags(owner.path);
  const nameById = new Map(tags.definitions.map((tag) => [tag.id, tag.name]));
  return (entry: { path: string; fileId?: string }) => {
    const idKey = entry.fileId ? fileIdKey(entry.fileId) : "";
    const ids = (idKey ? tags.assignments[idKey] : undefined) ?? tags.assignments[relativeKey(owner.path, entry.path)] ?? [];
    return ids.map((id) => nameById.get(id)).filter((name): name is string => Boolean(name));
  };
}

export function registerTagsIpc() {
  ipcMain.handle("tags:load", async (_event, workspaceRootValue: unknown) => {
    if (typeof workspaceRootValue !== "string" || !workspaceRootValue.trim()) throw new Error("无效的工作区路径");
    return readWorkspaceTags(path.resolve(workspaceRootValue));
  });

  ipcMain.handle("tags:save", async (_event, workspaceRootValue: unknown, tagsValue: unknown) => {
    if (typeof workspaceRootValue !== "string" || !workspaceRootValue.trim()) throw new Error("无效的工作区路径");
    return writeWorkspaceTags(path.resolve(workspaceRootValue), tagsValue);
  });
}