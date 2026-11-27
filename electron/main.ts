import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, ipcMain, protocol } from "electron";
import { getConfig, registerConfigIpc, updateConfig } from "./config/store";
import { registerAiIpc } from "./ai/ipc";
import { migrateLegacyTags, registerTagsIpc } from "./tags/ipc";
import { registerWorkspaceIpc, registerWorkspaceMediaProtocol } from "./workspace/ipc";
import { openSettingsWindow } from "./windows/settings";

/**
 * 受限环境（低完整性 / 无写权限，例如在沙箱里跑 dev）下的自救：
 * 1. %APPDATA% 不可写时 Chromium 的单实例锁文件建不出来，进程直接崩（0x80000003）；
 * 2. 同样的环境里 Chromium 沙箱通常也初始化不了。
 * 探测到不可写就把 userData 落到应用目录，并关掉沙箱，让窗口正常起来。
 */
function configureRestrictedEnvironment() {
  const probe = () => {
    const dir = app.getPath("userData");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, ".write-probe");
    fs.writeFileSync(file, "ok");
    fs.unlinkSync(file);
  };
  try {
    probe();
    return;
  } catch {
    // 继续走降级逻辑
  }
  try {
    const fallback = path.join(app.getAppPath(), ".appdata");
    fs.mkdirSync(fallback, { recursive: true });
    app.setPath("userData", fallback);
    probe();
    app.commandLine.appendSwitch("no-sandbox");
    console.warn("[main] userData 目录不可写，已回退到应用目录并关闭 Chromium 沙箱");
  } catch {
    // 降级失败就按默认路径继续
  }
}

configureRestrictedEnvironment();

// 由 scripts/launch-electron.mjs 拉起时（开发模式），父进程被 nodemon 杀掉后本进程要跟着退出，
// 否则会留下一个占着单实例锁的孤儿窗口，热重启看起来"没反应"。
const parentPid = Number(process.env.JALLFINDER_PARENT_PID);
if (Number.isInteger(parentPid) && parentPid > 0) {
  const watcher = setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      clearInterval(watcher);
      app.quit();
    }
  }, 2000);
  watcher.unref?.();
}

// 容灾：启动管道关闭后（如脱离父进程运行）console 写入会触发 EPIPE，不得崩溃
process.stdout?.on("error", () => {});
process.stderr?.on("error", () => {});
process.on("uncaughtException", (error) => {
  try {
    console.error("[main] 未捕获异常:", error);
  } catch {
    // 日志通道不可用时静默
  }
});
process.on("unhandledRejection", (reason) => {
  try {
    console.error("[main] 未处理的 Promise 拒绝:", reason);
  } catch {
    // 日志通道不可用时静默
  }
});

protocol.registerSchemesAsPrivileged([{
  scheme: "jallfinder-media",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);

let mainWindow: BrowserWindow | null = null;

/** 主窗整体不透明度：0.5–1，非法值回退 1 */
function applyWindowOpacity(value: unknown) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const opacity = typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0.5, value)) : 1;
  mainWindow.setOpacity(opacity);
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1040,
    minHeight: 680,
    frame: false,
    transparent: true,
    roundedCorners: true,
    backgroundColor: "#00000000",
    backgroundMaterial: "acrylic",
    title: "JallFinder",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.platform === "win32") {
    try {
      win.setBackgroundMaterial("acrylic");
    } catch {
      // Unsupported Windows builds keep the transparent CSS surface.
    }
  }

  mainWindow = win;
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(path.join(__dirname, "../dist/index.html"));

  // 启动时套用已保存的窗体透明度
  void getConfig().then((config) => applyWindowOpacity(config.settings.windowOpacity)).catch(() => {});
}

ipcMain.handle("window:minimize", (event) => BrowserWindow.fromWebContents(event.sender)?.minimize());
ipcMain.handle("window:toggle-maximize", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return false;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
});
ipcMain.handle("window:close", (event) => BrowserWindow.fromWebContents(event.sender)?.close());

// 设置窗口：打开 / 关闭 / 变更广播
ipcMain.handle("settings:open", (event) => {
  const parent = BrowserWindow.fromWebContents(event.sender);
  openSettingsWindow(parent);
});
ipcMain.handle("settings:close", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.close();
});
ipcMain.on("settings:changed", (event, value) => {
  // 设置窗的变更先落盘 YAML，再广播给其它所有窗口
  void updateConfig({ settings: value });
  applyWindowOpacity((value as { windowOpacity?: unknown } | null)?.windowOpacity);
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.webContents !== event.sender && !win.isDestroyed()) {
      win.webContents.send("settings:changed", value);
    }
  }
});

// 单实例：多开会让两个窗口写同一份 config/jallfinder.yaml，后写的会覆盖前者（曾把配置覆盖成默认值）
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    // 旧版全局标签迁移到各工作区的 .af/tags.yaml
    await migrateLegacyTags().catch(() => {});
    registerConfigIpc();
    registerAiIpc();
    registerTagsIpc();
    registerWorkspaceIpc();
    registerWorkspaceMediaProtocol();
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
