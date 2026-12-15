type NativeResult<T> = { value: T } | { error: string };
type Project = { name: string; path: string };
type FileEntry = { name: string; folder: boolean };
type Preview = { state: "idle" | "starting" | "running"; warning?: string; error?: string };

interface Window {
  martun: {
    os<T>(method: string, params: object): Promise<NativeResult<T>>;
    codex: CodexTransport;
    onClose(requestClose: () => void): void;
  };
}

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const createButton = element<HTMLButtonElement>("create");
const openButton = element<HTMLButtonElement>("open");
const hostButton = element<HTMLButtonElement>("host");
const files = element("files");
const editor = element<HTMLTextAreaElement>("editor");
const numbers = element("line-numbers");
const fileName = element("file-name");
const editorTab = element("editor-tab");
const filePath = element("file-path");
const editorEmpty = element("editor-empty");
const saveShortcut = element("save-shortcut");
const fileFormat = element("file-format");
const statusBar = element("status");
const attach = element<HTMLInputElement>("attach");

let project: Project | undefined;
let file = "";
let saved = "";
let original = "";
let bom = "";
let newline = "\n";
let preview: Preview["state"] = "idle";
let working = false;
let polling = false;

async function native<T>(method: string, params: object = {}): Promise<T> {
  const result = await window.martun.os<T>(method, params);
  if ("error" in result) throw new Error(result.error.trim());
  return result.value;
}

function setStatus(text: string, error = false): void {
  statusBar.textContent = text;
  statusBar.title = text;
  statusBar.classList.toggle("error", error);
}

function report(error: unknown): void {
  setStatus(errorMessage(error), true);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function extension(path: string): string {
  return /\.([^.\/]+)$/.exec(path)?.[1].toLowerCase() ?? "";
}

function renderEditor(): void {
  editorTab.classList.toggle("dirty", !!file && editor.value !== saved);
  numbers.textContent = file ? editor.value.split("\n").map((_, index) => index + 1).join("\n") : "";
  numbers.scrollTop = editor.scrollTop;
}

function showFile(path: string, text = ""): void {
  file = path;
  original = text;
  bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  newline = text.includes("\r\n") ? "\r\n" : "\n";
  editor.value = text.slice(bom.length);
  saved = editor.value;
  editor.disabled = attach.disabled = !file;
  attach.checked = false;
  editorTab.dataset.extension = extension(path);
  editorTab.classList.toggle("has-file", !!path);
  fileName.textContent = path.split("/").at(-1) || "Editor";
  filePath.textContent = path.split("/").join("  ›  ");
  filePath.title = path;
  filePath.hidden = saveShortcut.hidden = fileFormat.hidden = !path;
  editorEmpty.hidden = !!path;
  renderEditor();
}

async function reloadEditor(): Promise<void> {
  if (!file || editor.value !== saved || working) return;
  const opened = file;
  const workspace = project;
  const text = await native<string>("read", { path: opened });
  if (project === workspace && file === opened && editor.value === saved && text !== original) showFile(opened, text);
}

async function saveFile(): Promise<void> {
  if (!file || saved === editor.value) return;
  const value = editor.value;
  const text = bom + value.replaceAll("\n", newline);
  await native("save", { path: file, text, original });
  original = text;
  saved = value;
  renderEditor();
  setStatus(`Saved ${file}`);
}

function dialog(id: string): Promise<string> {
  const modal = element<HTMLDialogElement>(id);
  modal.returnValue = "cancel";
  return new Promise(resolve => {
    modal.addEventListener("close", () => resolve(modal.returnValue), { once: true });
    modal.showModal();
  });
}

async function confirmEdits(): Promise<boolean> {
  if (!file || saved === editor.value) return true;
  element("unsaved-name").textContent = `Save changes to ${file}?`;
  const response = await dialog("unsaved-dialog");
  if (response === "save") await saveFile();
  return response !== "cancel";
}

async function renderFiles(container: HTMLElement, path: string): Promise<void> {
  const entries = await native<FileEntry[]>("list", { path });
  entries.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
  for (const entry of entries) {
    const entryPath = path ? `${path}/${entry.name}` : entry.name;
    if (!entry.folder) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = entry.name;
      button.title = entryPath;
      button.dataset.extension = extension(entry.name);
      button.onclick = () => void action(async () => {
        if (!await confirmEdits()) return;
        showFile(entryPath, await native<string>("read", { path: entryPath }));
        files.querySelector("[aria-current='true']")?.removeAttribute("aria-current");
        button.setAttribute("aria-current", "true");
        editor.focus();
      });
      container.append(button);
      continue;
    }
    const branch = document.createElement("details");
    const name = document.createElement("summary");
    const children = document.createElement("div");
    name.textContent = entry.name;
    children.className = "branch";
    branch.append(name, children);
    branch.addEventListener("toggle", () => {
      if (branch.open && !children.dataset.loaded) {
        children.dataset.loaded = "true";
        void renderFiles(children, entryPath).catch(error => {
          delete children.dataset.loaded;
          report(error);
        });
      }
    });
    container.append(branch);
  }
}

function renderToolbar(): void {
  createButton.disabled = openButton.disabled = working;
  hostButton.disabled = !project || working;
  const hosted = preview !== "idle";
  hostButton.textContent = hosted ? "Stop" : "Host Website";
  hostButton.classList.toggle("stop", hosted);
}

async function action(callback: () => Promise<void>): Promise<void> {
  if (working) return;
  working = true;
  renderToolbar();
  try { await callback(); }
  catch (error) { report(error); }
  finally { working = false; renderToolbar(); }
}

async function openProject(create: boolean): Promise<void> {
  let name = "";
  if (create) {
    const input = element<HTMLInputElement>("project-name");
    input.value = "";
    if (await dialog("project-dialog") !== "create") return;
    name = input.value.trim();
    if (!name) return;
  }
  const folder = await native<string>("chooseFolder");
  if (!folder || !await confirmEdits()) return;
  project = await native<Project>(create ? "create" : "open", { folder, name });
  preview = "idle";
  const folderLabel = element("files-title");
  folderLabel.textContent = project.name;
  folderLabel.title = project.path;
  showFile("");
  files.replaceChildren();
  setCodexProject(project);
  await renderFiles(files, "");
  setStatus(project.path);
}

function updatePreview(result: Preview): void {
  const previous = preview;
  preview = result.state;
  renderToolbar();
  if (result.error) setStatus(result.error.trim(), true);
  else if (result.warning) setStatus(result.warning);
  else if (preview !== previous) {
    if (preview === "starting") setStatus("Starting preview…");
    if (preview === "running") setStatus("http://localhost:8000/");
    if (preview === "idle") setStatus("Preview stopped.");
  }
}

createButton.onclick = () => void action(() => openProject(true));
openButton.onclick = () => void action(() => openProject(false));
hostButton.onclick = () => void action(async () => {
  if (preview === "idle") await saveFile();
  updatePreview(await native<Preview>(preview === "idle" ? "start" : "stop"));
});

setInterval(async () => {
  if (preview === "idle" || working || polling) return;
  polling = true;
  try {
    const result = await native<Preview>("status");
    if (!working) updatePreview(result);
  } catch (error) { report(error); }
  finally { polling = false; }
}, 150);

editor.oninput = renderEditor;
editor.onscroll = () => { numbers.scrollTop = editor.scrollTop; };
editor.onkeydown = event => {
  if (event.key !== "Tab" || event.shiftKey) return;
  event.preventDefault();
  editor.setRangeText("    ", editor.selectionStart, editor.selectionEnd, "end");
  renderEditor();
};
document.addEventListener("keydown", event => {
  if (event.ctrlKey && event.key.toLowerCase() === "s") {
    event.preventDefault();
    void action(saveFile);
  }
});

window.martun.onClose(() => void action(async () => {
  if (await confirmEdits()) await native("close");
}));

for (const event of ["dragover", "drop"]) window.addEventListener(event, value => value.preventDefault());
void native("ready").catch(report);
