import path from "node:path";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { Readable } from "node:stream";
import { dialog, ipcMain, protocol, shell } from "electron";
import { spawn } from "node:child_process";
import type { BigIntStats } from "node:fs";
import { compileAdvancedFilter } from "./searchFilter";
import { looksLikeText } from "./textSniff";
import { isHiddenDirent } from "./hiddenEntries";
import { extractDocumentText, isDocumentFile, readSpreadsheet } from "../ai/documents";
import { probeMediaFile } from "../media/probe";
import { reconcileWorkspaceTags, createTagResolver } from "../tags/ipc";

const MEDIA_INFO_CACHE_LIMIT = 600;
type MediaInfoCacheValue = Awaited<ReturnType<typeof probeMediaFile>> | null;
const mediaInfoCache = new Map<string, MediaInfoCacheValue>();

const mediaTypes: Record<string, string> = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".pdf": "application/pdf",
};
const mediaAssets = new Map<string, { path: string; mimeType: string }>();

function mediaResponseHeaders(mimeType: string, size: number) {
  return new Headers({
    "Accept-Ranges": "bytes",
    "Access-Control-Allow-Headers": "Range, Content-Type",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Accept-Ranges, Content-Length, Content-Range",
    "Cache-Control": "no-store",
    "Content-Length": String(size),
    "Content-Type": mimeType,
    "X-Content-Type-Options": "nosniff",
  });
}

function parseByteRange(value: string | null, size: number) {
  if (!value) return { start: 0, end: size - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match || size === 0 || (!match[1] && !match[2])) return null;
  let start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  let end = match[2] && match[1] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) return null;
  end = Math.min(end, size - 1);
  return { start, end, partial: true };
}

export function registerWorkspaceMediaProtocol() {
  protocol.handle("jallfinder-media", async (request) => {
    const token = new URL(request.url).pathname.slice(1);
    const asset = mediaAssets.get(token);
    if (!asset) return new Response("Not found", { status: 404 });
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: mediaResponseHeaders(asset.mimeType, 0) });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } });
    }

    try {
      const stats = await fs.stat(asset.path);
      if (!stats.isFile()) return new Response("Not found", { status: 404 });
      const range = parseByteRange(request.headers.get("range"), stats.size);
      if (!range) {
        return new Response(null, {
          status: 416,
          headers: new Headers({
            "Accept-Ranges": "bytes",
            "Content-Range": `bytes */${stats.size}`,
            "Access-Control-Allow-Origin": "*",
          }),
        });
      }

      const contentLength = range.end < range.start ? 0 : range.end - range.start + 1;
      const headers = mediaResponseHeaders(asset.mimeType, contentLength);
      const status = range.partial ? 206 : 200;
      if (range.partial) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${stats.size}`);
      if (request.method === "HEAD" || contentLength === 0) return new Response(null, { status, headers });

      const stream = createReadStream(asset.path, { start: range.start, end: range.end });
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers });
    } catch {
      return new Response("Unable to read file", { status: 404 });
    }
  });
}

function requirePath(value: unknown, label = "路径") {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`无效的${label}`);
  return path.resolve(value);
}

function requireEntryName(value: unknown) {
  if (typeof value !== "string") throw new Error("无效的名称参数");
  const name = value.trim();
  if (!name || name === "." || name === ".." || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name)) {
    throw new Error("名称为空或包含当前系统不支持的字符");
  }
  return name;
}

function isSameOrChildPath(parentPath: string, candidatePath: string) {
  const relative = path.relative(parentPath, candidatePath);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

function compactPathSelection(paths: string[]) {
  const unique = [...new Set(paths.map((value) => path.resolve(value)))];
  return unique.filter((candidate) => !unique.some((parent) => parent !== candidate && isSameOrChildPath(parent, candidate)));
}

function entryFromStats(filePath: string, isDirectory: boolean, stats: BigIntStats) {
  const fileName = path.basename(filePath);
  const extension = path.extname(filePath).slice(1) || (fileName.startsWith(".") ? fileName.slice(1) : "");
  return {
    name: fileName,
    path: filePath,
    isDirectory,
    size: isDirectory ? null : Number(stats.size),
    modifiedAt: stats.mtime.toISOString(),
    extension: isDirectory ? "" : extension.toUpperCase(),
    fileId: `${stats.dev}:${stats.ino}`,
    /** 高级搜索的 tag 字段使用；默认空，按需填充 */
    tags: [] as string[],
  };
}

function createMatcher(query: string, useRegex: boolean) {
  if (query.length > 256) throw new Error("搜索内容不能超过 256 个字符");
  if (useRegex) {
    try {
      return new RegExp(query, "iu");
    } catch {
      throw new Error("正则表达式无效，请检查括号、方括号和转义符");
    }
  }

  const escaped = query.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(escaped, "iu");
}

/** 弹出 Windows 原生「打开方式」选择框（关联损坏或缺失时的兜底） */
function showOpenWithDialog(target: string) {
  if (process.platform !== "win32") return false;
  try {
    const child = spawn("rundll32.exe", ["shell32.dll,OpenAs_RunDLL", target], { detached: true, stdio: "ignore" });
    child.on("error", () => { /* 无法弹出时静默 */ });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** 压缩包类扩展名：双击不尝试解压打开，直接在资源管理器中定位 */
const ARCHIVE_EXTENSIONS = new Set(["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "iso", "cab"]);

/**
 * 拉起资源管理器（打开目录 / 选中文件），并返回是否真的启动成功。
 * 不走 ShellExecute：它在被系统拒绝时会弹一个模态错误框（「Windows 无法访问指定设备…」），
 * 而 explorer.exe 失败时只会静默退出（0xC0000142 = 进程初始化失败）。
 */
function launchExplorer(args: string[]) {
  if (process.platform !== "win32") return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    try {
      const child = spawn("explorer.exe", args, { detached: true, stdio: "ignore" });
      child.on("error", () => finish(false));
      // explorer.exe 成功时也会立刻退出，退出码为 0 或 1；初始化失败则是 0xC0000142
      child.on("exit", (code) => finish(code === 0 || code === 1));
      setTimeout(() => finish(true), 500);
      child.unref();
    } catch {
      finish(false);
    }
  });
}

function openFolderInExplorer(folder: string) {
  return launchExplorer([folder]);
}

function revealInExplorer(target: string) {
  return launchExplorer(["/select,", target]);
}

export function registerWorkspaceIpc() {
  ipcMain.handle("workspace:pick", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openDirectory", "createDirectory"],
      title: "添加工作区",
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  ipcMain.handle("workspace:read-directory", async (_event, directoryPath: unknown) => {
    const resolvedPath = requirePath(directoryPath, "目录路径");
    const allChildren = await fs.readdir(resolvedPath, { withFileTypes: true });
    // .jallfinder 这类内部目录不参与展示（标签数据走 tags:load）
    const children = allChildren.filter((child) => !isHiddenDirent(child));
    const entries = await Promise.all(children.map(async (child) => {
      const fullPath = path.join(resolvedPath, child.name);
      try {
        return entryFromStats(fullPath, child.isDirectory(), await fs.stat(fullPath, { bigint: true }));
      } catch {
        return {
          name: child.name,
          path: fullPath,
          isDirectory: child.isDirectory(),
          size: null,
          modifiedAt: "",
          extension: child.isDirectory() ? "" : (path.extname(child.name).slice(1) || (child.name.startsWith(".") ? child.name.slice(1) : "")).toUpperCase(),
          fileId: "",
        };
      }
    }));

    // 目录读取时顺带把旧版的「路径为键」标签迁移成「文件 ID 为键」，重命名后仍能命中
    await reconcileWorkspaceTags(resolvedPath, entries.filter((entry) => entry.fileId)).catch(() => {});

    return entries.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name, "zh-CN", { numeric: true, sensitivity: "base" });
    });
  });

  ipcMain.handle("workspace:search", async (_event, rootPath: unknown, queryValue: unknown, modeValue: unknown) => {
    const resolvedRoot = requirePath(rootPath, "工作区路径");
    if (typeof queryValue !== "string") throw new Error("无效的工作区搜索参数");
    const mode = modeValue === "regex" || modeValue === "advanced" ? modeValue : "wildcard";
    const rootStats = await fs.stat(resolvedRoot);
    if (!rootStats.isDirectory()) throw new Error("搜索范围必须是目录");

    const query = queryValue.trim();
    if (!query) return { entries: [], truncated: false };
    const advancedFilter = mode === "advanced" ? compileAdvancedFilter(query) : null;
    const matcher = advancedFilter ? null : createMatcher(query, mode === "regex");
    // 高级搜索支持 tag 字段：提前加载工作区标签
    const tagResolver = advancedFilter ? await createTagResolver(resolvedRoot).catch(() => null) : null;
    const maxResults = 500;
    const maxScannedDirectories = 25000;
    const pendingDirectories = [resolvedRoot];
    const entries: ReturnType<typeof entryFromStats>[] = [];
    let scannedDirectories = 0;
    let truncated = false;

    while (pendingDirectories.length > 0) {
      const currentPath = pendingDirectories.pop()!;
      scannedDirectories += 1;
      if (scannedDirectories > maxScannedDirectories) {
        truncated = true;
        break;
      }

      let children;
      try {
        children = await fs.readdir(currentPath, { withFileTypes: true });
      } catch (cause) {
        if (currentPath === resolvedRoot) throw cause;
        continue;
      }

      children.sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true, sensitivity: "base" }));
      for (const child of children) {
        if (child.isSymbolicLink()) continue;
        // 内部元数据目录既不进队列也不进结果
        if (isHiddenDirent(child)) continue;
        const childPath = path.join(currentPath, child.name);
        const isDirectory = child.isDirectory();
        if (isDirectory) pendingDirectories.push(childPath);
        if (advancedFilter) {
          // 高级搜索需要完整元信息（大小、时间、类型），先 stat 再过滤
          try {
            const entry = entryFromStats(childPath, isDirectory, await fs.stat(childPath, { bigint: true }));
            if (tagResolver) entry.tags = tagResolver(entry);
            if (!advancedFilter(entry)) continue;
            entries.push(entry);
          } catch {
            continue;
          }
        } else {
          if (!matcher!.test(child.name)) continue;
          try {
            entries.push(entryFromStats(childPath, isDirectory, await fs.stat(childPath, { bigint: true })));
          } catch {
            continue;
          }
        }
        if (entries.length >= maxResults) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
    }

    entries.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      const nameOrder = a.name.localeCompare(b.name, "zh-CN", { numeric: true, sensitivity: "base" });
      return nameOrder || a.path.localeCompare(b.path, "zh-CN", { numeric: true, sensitivity: "base" });
    });
    return { entries, truncated };
  });

  ipcMain.handle("workspace:get-thumbnail", async (_event, filePath: unknown): Promise<string | null> => {
    if (typeof filePath !== "string" || filePath.length === 0) return null;
    const resolvedPath = path.resolve(filePath);
    const mimeTypes: Record<string, string> = {
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".webp": "image/webp",
      ".gif": "image/gif",
      ".bmp": "image/bmp",
    };
    const mimeType = mimeTypes[path.extname(resolvedPath).toLowerCase()];
    if (!mimeType) return null;
    const stats = await fs.stat(resolvedPath);
    if (!stats.isFile() || stats.size > 8 * 1024 * 1024) return null;
    const image = await fs.readFile(resolvedPath);
    return `data:${mimeType};base64,${image.toString("base64")}`;
  });

  // 影视素材元数据（时长 / 分辨率 / 帧率 / 编码）：解析结果按路径缓存
  ipcMain.handle("workspace:media-info", async (_event, filePath: unknown) => {
    const resolvedPath = requirePath(filePath, "媒体路径");
    const cached = mediaInfoCache.get(resolvedPath);
    if (cached !== undefined) return cached;
    let info: MediaInfoCacheValue = null;
    try {
      info = await probeMediaFile(resolvedPath);
    } catch {
      info = null;
    }
    if (mediaInfoCache.size >= MEDIA_INFO_CACHE_LIMIT) {
      const oldest = mediaInfoCache.keys().next().value;
      if (oldest !== undefined) mediaInfoCache.delete(oldest);
    }
    mediaInfoCache.set(resolvedPath, info);
    return info;
  });

  ipcMain.handle("workspace:read-text-file", async (_event, filePath: unknown) => {
    const resolvedPath = requirePath(filePath, "文件路径");
    const stats = await fs.stat(resolvedPath);
    if (!stats.isFile()) throw new Error("只能预览文件");

    const maxBytes = 2 * 1024 * 1024;
    const byteLength = Math.min(stats.size, maxBytes);
    const handle = await fs.open(resolvedPath, "r");
    let contentBuffer = Buffer.alloc(0);
    try {
      const buffer = Buffer.alloc(byteLength);
      let bytesRead = 0;
      while (bytesRead < byteLength) {
        const result = await handle.read(buffer, bytesRead, byteLength - bytesRead, bytesRead);
        if (result.bytesRead === 0) break;
        bytesRead += result.bytesRead;
      }
      contentBuffer = buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }

    // 不看扩展名：按内容嗅探，没有扩展名的 .gitattributes / LICENSE / Makefile 也能预览
    const sample = contentBuffer.subarray(0, Math.min(contentBuffer.length, 64 * 1024));
    if (!looksLikeText(sample)) {
      // 二进制文档（doc / ppt / odt / epub …）退回正文提取，别让用户只看到一句报错
      if (isDocumentFile(resolvedPath)) {
        const document = await extractDocumentText(resolvedPath, { maxChars: 200000 });
        const header = `【${document.kind} 正文（自动提取${document.note ? `：${document.note}` : ""}）】\n\n`;
        return { content: header + document.text, truncated: document.truncated, totalBytes: stats.size };
      }
      throw new Error("这不是文本文件，无法按文本预览");
    }
    return {
      content: contentBuffer.toString("utf8"),
      truncated: stats.size > maxBytes,
      totalBytes: stats.size,
    };
  });

  ipcMain.handle("workspace:get-media-url", async (_event, filePath: unknown) => {
    const resolvedPath = requirePath(filePath, "媒体文件路径");
    const extension = path.extname(resolvedPath).toLowerCase();
    const mimeType = mediaTypes[extension];
    if (!mimeType) throw new Error("暂不支持预览此媒体类型");
    const stats = await fs.stat(resolvedPath);
    if (!stats.isFile()) throw new Error("只能预览文件");

    const token = randomUUID();
    if (mediaAssets.size >= 512) {
      const oldestToken = mediaAssets.keys().next().value;
      if (oldestToken) mediaAssets.delete(oldestToken);
    }
    mediaAssets.set(token, { path: resolvedPath, mimeType });
    return `jallfinder-media://asset/${token}`;
  });

  ipcMain.handle("workspace:read-sheet", async (_event, filePath: unknown) => {
    const resolvedPath = requirePath(filePath, "表格路径");
    return readSpreadsheet(resolvedPath, { maxRows: 500, maxColumns: 40 });
  });

  ipcMain.handle("workspace:read-docx", async (_event, filePath: unknown) => {
    const resolvedPath = requirePath(filePath, "Word 文档路径");
    if (path.extname(resolvedPath).toLowerCase() !== ".docx") throw new Error("只支持预览 DOCX 文件");
    const stats = await fs.stat(resolvedPath);
    if (!stats.isFile()) throw new Error("只能预览文件");
    const maxBytes = 80 * 1024 * 1024;
    if (stats.size > maxBytes) throw new Error("DOCX 文件超过 80 MB，暂不支持预览");
    return new Uint8Array(await fs.readFile(resolvedPath));
  });

  ipcMain.handle("workspace:open-default", async (_event, filePath: unknown) => {
    const resolvedPath = requirePath(filePath, "文件路径");
    await fs.lstat(resolvedPath);

    const extension = path.extname(resolvedPath).replace(/^\./, "").toLowerCase();
    // 压缩包不尝试解压打开（关联容易失效），直接打开所在目录
    if (ARCHIVE_EXTENSIONS.has(extension)) {
      const folder = path.dirname(resolvedPath);
      if (await openFolderInExplorer(folder)) return { ok: true };
      const folderError = await shell.openPath(folder);
      if (!folderError) return { ok: true };
      return { ok: false, message: "无法打开所在目录，请在资源管理器中手动定位该文件" };
    }

    const error = await shell.openPath(resolvedPath);
    if (!error) return { ok: true };

    // 其它类型失败：弹「打开方式」，让用户挑一个可用程序
    const upper = extension.toUpperCase();
    if (showOpenWithDialog(resolvedPath)) {
      return {
        ok: false,
        message: upper
          ? `系统没有可打开 ${upper} 文件的可用程序，已弹出「打开方式」供你选择`
          : "系统没有可打开该文件的可用程序，已弹出「打开方式」供你选择",
      };
    }
    if (!(await revealInExplorer(resolvedPath))) shell.showItemInFolder(resolvedPath);
    return {
      ok: false,
      message: upper
        ? `系统没有可打开 ${upper} 文件的可用程序，已在资源管理器中定位该文件`
        : "系统没有可打开该文件的可用程序，已在资源管理器中定位该文件",
    };
  });

  ipcMain.handle("workspace:open-with", async (_event, filePath: unknown) => {
    const resolvedPath = requirePath(filePath, "文件路径");
    await fs.lstat(resolvedPath);
    if (!showOpenWithDialog(resolvedPath)) {
      throw new Error("当前系统不支持「打开方式」对话框");
    }
  });

  // 在资源管理器中定位（选中）文件或文件夹
  ipcMain.handle("workspace:reveal", async (_event, filePath: unknown) => {
    const resolvedPath = requirePath(filePath, "文件路径");
    await fs.lstat(resolvedPath);
    if (await revealInExplorer(resolvedPath)) return { ok: true };
    if (await openFolderInExplorer(path.dirname(resolvedPath))) return { ok: true };
    return { ok: false, message: "无法在资源管理器中定位该文件" };
  });

  ipcMain.handle("workspace:trash", async (_event, filePath: unknown) => {
    await shell.trashItem(requirePath(filePath, "文件路径"));
  });

  ipcMain.handle("workspace:trash-many", async (_event, filePathsValue: unknown) => {
    if (!Array.isArray(filePathsValue) || filePathsValue.length === 0 || filePathsValue.some((value) => typeof value !== "string")) {
      throw new Error("无效的文件列表");
    }
    const filePaths = compactPathSelection(filePathsValue.map((value) => requirePath(value, "文件路径")));
    await Promise.all(filePaths.map((filePath) => fs.lstat(filePath)));
    for (const filePath of filePaths) await shell.trashItem(filePath);
  });

  ipcMain.handle("workspace:create-entry", async (_event, directoryPath: unknown, nameValue: unknown, kindValue: unknown) => {
    const resolvedDirectory = requirePath(directoryPath, "目标目录");
    if (typeof kindValue !== "string") throw new Error("无效的新建参数");
    const name = requireEntryName(nameValue);
    const parent = await fs.stat(resolvedDirectory);
    if (!parent.isDirectory()) throw new Error("新项目的目标位置不是目录");
    const targetPath = path.join(resolvedDirectory, name);
    if (kindValue === "file") await fs.writeFile(targetPath, "", { flag: "wx" });
    else if (kindValue === "directory") await fs.mkdir(targetPath);
    else throw new Error("不支持的新建类型");
  });

  ipcMain.handle("workspace:rename-entry", async (_event, entryPathValue: unknown, nameValue: unknown) => {
    const sourcePath = requirePath(entryPathValue, "文件路径");
    const name = requireEntryName(nameValue);
    await fs.lstat(sourcePath);
    const targetPath = path.join(path.dirname(sourcePath), name);
    if (targetPath === sourcePath) return sourcePath;
    // Windows 下仅大小写不同的重命名：relative 为空但名称不同，跳过同名检查直接改名
    if (path.relative(sourcePath, targetPath) !== "") {
      try {
        await fs.lstat(targetPath);
        throw new Error(`已存在同名项目：${name}`);
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
      }
    }
    await fs.rename(sourcePath, targetPath);
    return targetPath;
  });

  ipcMain.handle("workspace:transfer-entries", async (_event, sourceValues: unknown, targetValue: unknown, operationValue: unknown) => {
    if (!Array.isArray(sourceValues) || sourceValues.length === 0 || sourceValues.some((value) => typeof value !== "string")) {
      throw new Error("无效的文件列表");
    }
    const targetDirectory = requirePath(targetValue, "目标目录");
    if (operationValue !== "copy" && operationValue !== "cut") throw new Error("不支持的文件操作");
    const targetStats = await fs.stat(targetDirectory);
    if (!targetStats.isDirectory()) throw new Error("目标位置不是目录");
    const sourcePaths = compactPathSelection(sourceValues.map((value) => requirePath(value, "源路径")));
    const targetKey = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
    const pathExists = async (value: string) => {
      try {
        await fs.lstat(value);
        return true;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw cause;
      }
    };
    const reservedTargets = new Set<string>();
    const plans: { sourcePath: string; sourceStats: Awaited<ReturnType<typeof fs.lstat>>; targetPath: string }[] = [];
    for (const sourcePath of sourcePaths) {
      const sourceStats = await fs.lstat(sourcePath);
      const baseName = path.basename(sourcePath);
      let targetPath = path.join(targetDirectory, baseName);
      const relativeTarget = path.relative(sourcePath, targetPath);
      // 剪切后粘贴回原位置：源与目标是同一路径，视为无操作（与系统资源管理器一致）
      if (operationValue === "cut" && relativeTarget === "") continue;
      if (sourceStats.isDirectory() && (relativeTarget === "" || (!relativeTarget.startsWith("..") && !path.isAbsolute(relativeTarget)))) {
        throw new Error(`不能将文件夹复制或移动到自身内部：${baseName}`);
      }
      if (operationValue === "copy") {
        // 复制遇到同名自动改名：名称(副本 - 1).ext、名称(副本 - 2).ext …（文件夹无扩展名）
        const extension = sourceStats.isDirectory() ? "" : path.extname(baseName);
        const stem = extension ? baseName.slice(0, baseName.length - extension.length) : baseName;
        let suffix = 0;
        while (reservedTargets.has(targetKey(targetPath)) || await pathExists(targetPath)) {
          suffix += 1;
          targetPath = path.join(targetDirectory, `${stem}(副本 - ${suffix})${extension}`);
        }
      } else if (await pathExists(targetPath)) {
        throw new Error(`目标位置已存在同名项目：${baseName}`);
      }
      reservedTargets.add(targetKey(targetPath));
      plans.push({ sourcePath, sourceStats, targetPath });
    }
    if (plans.length === 0) return;
    const targetKeys = plans.map(({ targetPath }) => targetKey(targetPath));
    if (new Set(targetKeys).size !== targetKeys.length) throw new Error("选中的项目中有同名文件，无法一起粘贴到当前目录");

    for (const { sourcePath, sourceStats, targetPath } of plans) {
      if (operationValue === "copy") {
        await fs.cp(sourcePath, targetPath, { recursive: sourceStats.isDirectory(), errorOnExist: true, force: false });
      } else {
        try {
          await fs.rename(sourcePath, targetPath);
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== "EXDEV") throw cause;
          await fs.cp(sourcePath, targetPath, { recursive: sourceStats.isDirectory(), errorOnExist: true, force: false });
          await fs.rm(sourcePath, { recursive: sourceStats.isDirectory() });
        }
      }
    }
  });
}
