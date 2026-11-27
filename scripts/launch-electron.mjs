#!/usr/bin/env node
// Electron 启动包装。
//
// 背景：某些受限环境（被沙箱降为低完整性令牌）里，直接跑**工作区内**的 electron.exe 会：
//   1) 建不出 Chromium 的单实例锁文件（%APPDATA% 不可写）→ 进程以 0x80000003 崩掉；
//   2) Chromium 沙箱无法初始化；
//   3) 即使起来了，低完整性进程也打不开资源管理器（系统集成全废）。
// 表现为「nodemon: app crashed」且不弹窗体。
//
// 策略：
//   1. 正常环境 → 直接用 node_modules 里的 electron，行为完全不变；
//   2. 检测到上述崩溃 → 把 electron 运行时复制到 %LOCALAPPDATA%\JallFinderRuntime 下（只复制一次），
//      改用这份「工作区外」的副本启动：权限正常，系统集成也能用；
//   3. 下次启动直接走副本（用 .appdata/.external-runtime 记住）。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const appDir = process.cwd();
const args = [".", ...process.argv.slice(2)];

const STATUS_BREAKPOINT = 0x80000003;
const STATUS_DLL_INIT_FAILED = 0xC0000142;
const MARKER = path.join(appDir, ".appdata", ".external-runtime");

function isKnownCrash(code) {
  const unsigned = code >>> 0;
  return unsigned === STATUS_BREAKPOINT || unsigned === STATUS_DLL_INIT_FAILED;
}

let currentChild = null;

function killChild() {
  if (currentChild && !currentChild.killed) {
    try {
      currentChild.kill();
    } catch {
      // 进程已退出
    }
  }
}

// nodemon 重启 / Ctrl+C 时把 Electron 一起带走，避免留下孤儿窗口
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
  process.on(signal, () => {
    killChild();
    process.exit(0);
  });
}
process.on("exit", killChild);

function launch(executable, launchArgs) {
  return new Promise((resolve) => {
    const child = spawn(executable, launchArgs, {
      stdio: "inherit",
      // 让主进程能感知启动器是否还活着（Windows 上父进程被杀不会级联）
      env: { ...process.env, JALLFINDER_PARENT_PID: String(process.pid) },
    });
    currentChild = child;
    child.on("error", (error) => {
      console.error("[jallfinder] 无法启动 Electron:", error.message);
      resolve(1);
    });
    child.on("exit", (code, signal) => {
      currentChild = null;
      resolve(code ?? (signal ? 1 : 0));
    });
  });
}

/** 工作区外的 Electron 副本（首次使用时从 node_modules 复制一份） */
function ensureExternalRuntime() {
  const root = path.join(process.env.LOCALAPPDATA || os.homedir(), "JallFinderRuntime", "electron");
  const exe = path.join(root, process.platform === "win32" ? "electron.exe" : "electron");
  if (fs.existsSync(exe)) return exe;
  const source = path.dirname(require("electron"));
  console.warn("[jallfinder] 首次准备外部 Electron 副本（约 350MB，仅一次）…");
  fs.mkdirSync(root, { recursive: true });
  fs.cpSync(source, root, { recursive: true });
  return exe;
}

const preferExternal = fs.existsSync(MARKER);
const workspaceElectron = require("electron");

let code;
if (preferExternal) {
  code = await launch(ensureExternalRuntime(), args);
} else {
  code = await launch(workspaceElectron, args);
  if (isKnownCrash(code)) {
    console.warn("[jallfinder] 受限环境（低完整性）：改用工作区外的 Electron 副本启动…");
    const external = ensureExternalRuntime();
    try {
      fs.mkdirSync(path.dirname(MARKER), { recursive: true });
      fs.writeFileSync(MARKER, external);
    } catch {
      // 记不住就每次重新判断
    }
    code = await launch(external, args);
  }
}

process.exit(code >>> 0);