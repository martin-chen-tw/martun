import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("martun", {
  os: (method: string, params: object) => ipcRenderer.invoke("martun:os", method, params),
  codex: (request: object) => ipcRenderer.invoke("martun:codex", request),
  onClose: (requestClose: () => void) => {
    ipcRenderer.on("martun:close-request", () => requestClose());
  },
});
