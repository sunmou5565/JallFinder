import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, BrowserWindow, ipcMain, protocol, screen, type Rectangle } from "electron";
import { getConfig, registerConfigIpc, updateConfig } from "./config/store";
import { registerAiIpc } from "./ai/ipc";
import { migrateLegacyTags, registerTagsIpc } from "./tags/ipc";
import { registerWorkspaceIpc, registerWorkspaceMediaProtocol } from "./workspace/ipc";
import { openSettingsWindow } from "./windows/settings";

/**
 * 受限环境（低完整性 / 无写权限）下的自救：
 * 1. %APPDATA% 不可写时 Chromium 的单实例锁文件建不出来，进程直接崩（0x80000003）；
 * 2. 同样的环境里 Chromium 沙箱通常也初始化不了。
 * 探测到不可写就换一个可写的 userData（打包后 app 目录在 asar 里只读，改用系统临时目录），
 * 并关掉 Chromium 沙箱，让窗口正常起来。
 */
function configureRestrictedEnvironment() {
  const probe = (dir: string) => {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, ".write-probe");
    fs.writeFileSync(file, "ok");
    fs.unlinkSync(file);
  };
  try {
    probe(app.getPath("userData"));
    return;
  } catch {
    // 继续走降级逻辑
  }

  const candidates = [
    // 便携版 / 开发态：应用目录可写时优先放这里
    path.join(app.getAppPath(), ".appdata"),
    // 打包后 app 目录在 asar 内不可写；临时目录在低完整性令牌下也可写
    path.join(os.tmpdir(), "JallFinder-data"),
  ];

  for (const fallback of candidates) {
    try {
      probe(fallback);
      app.setPath("userData", fallback);
      app.commandLine.appendSwitch("no-sandbox");
      console.warn("[main] userData 默认目录不可写，已改用", fallback, "并关闭 Chromium 沙箱");
      return;
    } catch {
      // 试下一个候选
    }
  }
}

configureRestrictedEnvironment();

// 任务栏分组 / 通知归属用固定 AppUserModelID，与 electron-builder 的 appId 保持一致
if (process.platform === "win32") app.setAppUserModelId("com.sunmou5565.jallfinder");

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
    // 开发态用仓库里的图标；打包后由 exe 自带图标，无需再指定
    ...(app.isPackaged ? {} : { icon: path.join(app.getAppPath(), "build", "icon.png") }),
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

/*
 * 最大化：无边框 + 透明窗口在 Windows 上不会进入原生最大化（WS_MAXIMIZE 不置位、
 * isMaximized() 恒为 false），所以自己维护「铺满工作区」的状态，并记住还原尺寸。
 * 拖拽标题栏时如果处于铺满状态，先还原再跟着鼠标走（原生窗口的行为）。
 */
const restoreBounds = new WeakMap<BrowserWindow, Rectangle>();

function workAreaFor(win: BrowserWindow) {
  return screen.getDisplayMatching(win.getBounds()).workArea;
}

function isWindowFilled(win: BrowserWindow) {
  if (win.isMaximized()) return true;
  const bounds = win.getBounds();
  const area = workAreaFor(win);
  const near = (a: number, b: number) => Math.abs(a - b) <= 2;
  return near(bounds.x, area.x) && near(bounds.y, area.y)
    && near(bounds.width, area.width) && near(bounds.height, area.height);
}

function notifyMaximized(win: BrowserWindow) {
  if (!win.isDestroyed()) win.webContents.send("window:maximized-changed", isWindowFilled(win));
}

function fillWindow(win: BrowserWindow) {
  if (isWindowFilled(win)) return;
  restoreBounds.set(win, win.getBounds());
  win.maximize();
  if (!win.isMaximized()) {
    const area = workAreaFor(win);
    win.setBounds({ x: area.x, y: area.y, width: area.width, height: area.height });
  }
  notifyMaximized(win);
}

function restoreWindow(win: BrowserWindow) {
  if (win.isMaximized()) win.unmaximize();
  const saved = restoreBounds.get(win);
  if (saved) win.setBounds(saved);
  notifyMaximized(win);
}

function stopWindowDrag() {
  dragSession = null;
}

ipcMain.handle("window:toggle-maximize", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return false;
  if (isWindowFilled(win)) restoreWindow(win);
  else fillWindow(win);
  return isWindowFilled(win);
});

ipcMain.handle("window:is-maximized", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return win ? isWindowFilled(win) : false;
});

/*
 * 铺满状态下拖拽标题栏：先还原到记忆尺寸、把光标放回标题栏对应位置，
 * 之后由渲染层按 pointermove 的屏幕坐标增量驱动。
 * 不用轮询光标：万一收不到 pointerup，窗口最多停在原地，不会失控跟着鼠标跑。
 */
let dragSession: { win: BrowserWindow; originX: number; originY: number } | null = null;

ipcMain.handle("window:drag-start", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !isWindowFilled(win)) return false;

  const cursor = screen.getCursorScreenPoint();
  const current = win.getBounds();
  const ratio = Math.min(Math.max((cursor.x - current.x) / Math.max(1, current.width), 0.05), 0.95);
  const saved = restoreBounds.get(win) ?? { x: 0, y: 0, width: 1440, height: 900 };
  const [minWidth, minHeight] = win.getMinimumSize();
  const width = Math.max(saved.width, minWidth || 1040);
  const height = Math.max(saved.height, minHeight || 680);
  const origin = { x: Math.round(cursor.x - width * ratio), y: Math.round(cursor.y - 24) };

  if (win.isMaximized()) win.unmaximize();
  win.setBounds({ x: origin.x, y: origin.y, width, height });
  notifyMaximized(win);
  dragSession = { win, originX: origin.x, originY: origin.y };
  return true;
});

ipcMain.handle("window:drag-move", (event, dx: unknown, dy: unknown) => {
  if (!dragSession || dragSession.win.isDestroyed()) return;
  if (typeof dx !== "number" || typeof dy !== "number" || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
  dragSession.win.setPosition(Math.round(dragSession.originX + dx), Math.round(dragSession.originY + dy));
});

ipcMain.handle("window:drag-end", () => {
  dragSession = null;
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
