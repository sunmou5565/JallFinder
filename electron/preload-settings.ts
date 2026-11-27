import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("settingsApi", {
  close: (): Promise<void> => ipcRenderer.invoke("settings:close"),
  getConfig: (): Promise<unknown> => ipcRenderer.invoke("config:get"),
  updateConfig: (patch: unknown): Promise<unknown> => ipcRenderer.invoke("config:set", patch),
  notifyChanged: (settings: unknown): void => {
    ipcRenderer.send("settings:changed", settings);
  },
});
