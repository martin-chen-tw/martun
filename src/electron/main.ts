import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from "electron";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Studio } from "./studio.js";

async function main(): Promise<void> {
  const entry = join(__dirname, "..", "gui", "index.html");
  const origin = pathToFileURL(entry).href;
  const window = new BrowserWindow({
    title: "Martun", width: 1280, height: 800, minWidth: 840, minHeight: 540,
    show: false, autoHideMenuBar: true, backgroundColor: "#13141a",
    webPreferences: {
      preload: join(__dirname, "preload.js"), sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  window.removeMenu();
  const studio = new Studio(dirname(process.resourcesPath), window);
  let ready = false;
  let closing = false;

  function trusted(event: IpcMainInvokeEvent): boolean {
    return event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame && event.senderFrame?.url === origin;
  }

  async function reply(event: IpcMainInvokeEvent, call: () => Promise<unknown>) {
    if (!trusted(event) || closing) return { error: "This window cannot use the Martun bridge." };
    try { return { value: await call() }; }
    catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  }

  async function finish(): Promise<void> {
    if (closing) return;
    closing = true;
    try { await studio.close(); }
    finally { if (!window.isDestroyed()) window.destroy(); }
  }

  ipcMain.handle("martun:os", (event, method: unknown, params: unknown) => reply(event, async () => {
    if (method === "ready") { ready = true; return null; }
    if (method === "close") { setImmediate(() => void finish()); return null; }
    return studio.call(method, params);
  }));
  ipcMain.handle("martun:codex", (event, request: unknown) => reply(event, () => studio.codex(request)));

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => { if (url !== origin) event.preventDefault(); });
  window.webContents.session.setPermissionRequestHandler((_sender, permission, callback) => callback(permission === "clipboard-sanitized-write"));
  window.webContents.on("render-process-gone", () => void finish());
  window.on("close", event => {
    event.preventDefault();
    if (closing) return;
    if (ready) window.webContents.send("martun:close-request");
    else void finish();
  });
  window.once("ready-to-show", () => window.show());
  await window.loadFile(entry);
}

app.on("window-all-closed", () => app.quit());
void app.whenReady().then(main).catch(error => {
  dialog.showErrorBox("Martun Studio", error instanceof Error ? error.message : String(error));
  app.exit(1);
});
