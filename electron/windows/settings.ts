import path from "node:path";
import { BrowserWindow } from "electron";

let settingsWindow: BrowserWindow | null = null;

/**
 * 非模态设置窗口：挂在主窗之上但不锁定主窗（modal: false），
 * 单例复用——已打开时聚焦而不是再开一个。
 */
export function openSettingsWindow(parent: BrowserWindow | null) {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.show();
    settingsWindow.focus();
    return settingsWindow;
  }

  const win = new BrowserWindow({
    width: 520,
    height: 560,
    minWidth: 460,
    minHeight: 400,
    parent: parent ?? undefined,
    modal: false,
    frame: false,
    resizable: true,
    show: false,
    backgroundColor: "#14161b",
    title: "设置",
    webPreferences: {
      preload: path.join(__dirname, "../preload-settings.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  settingsWindow = win;
  win.on("closed", () => {
    if (settingsWindow === win) settingsWindow = null;
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) void win.loadURL(`${devUrl}/settings.html`);
  else void win.loadFile(path.join(__dirname, "../../dist/settings.html"));

  win.once("ready-to-show", () => win.show());
  return win;
}
