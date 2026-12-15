import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, open, readdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { dialog, shell, type BrowserWindow } from "electron";
import { CodexProcess, record } from "../agents/codex/process.js";
import { active, stopChild } from "./child.js";
import { openChrome } from "./chrome.js";
import { createProject, documentRoot } from "./project.js";

const hidden = new Set([".git", "node_modules"]);
const editorLimit = 2 * 1024 * 1024;

function text(value: unknown): string {
  if (typeof value !== "string" || value.includes("\0")) throw new Error("Expected text in the request.");
  return value;
}

async function readText(path: string): Promise<string> {
  const handle = await open(path, "r");
  try {
    const file = await handle.stat();
    if (!file.isFile()) throw new Error("Choose a regular text file.");
    if (file.size > editorLimit) throw new Error("This file is too large to open in the editor.");
    const bytes = await handle.readFile();
    try {
      if (!bytes.includes(0)) return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch { /* The editor accepts only UTF-8. */ }
    throw new Error("The editor supports UTF-8 text files.");
  } finally { await handle.close(); }
}

class Preview {
  private log = "";
  private ready = false;
  private warning = "";

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    const receive = (chunk: string) => {
      this.log = (this.log + chunk).slice(-16 * 1024);
      if (!this.ready && /Development Server \(http:\/\/127\.0\.0\.1:8000\) started\r?\n/.test(this.log)) {
        this.ready = true;
        void openChrome().catch(() => { this.warning = "Could not open Chrome. Open http://localhost:8000/ to view the site."; });
      }
    };
    child.stdout.setEncoding("utf8").on("data", receive);
    child.stderr.setEncoding("utf8").on("data", receive);
    child.on("error", error => { this.log = error.message; });
    child.stdin.on("error", () => undefined);
  }

  status() {
    if (!active(this.child)) return { state: "idle", error: this.log.trim().slice(-1800) || "The preview exited." } as const;
    return { state: this.ready ? "running" : "starting", warning: this.warning } as const;
  }

  stop(): Promise<void> { return stopChild(this.child, false); }
}

export class Studio {
  private project = "";
  private preview?: Preview;
  private appServer?: CodexProcess;
  private mutations = Promise.resolve();
  private readonly php: string;
  private readonly template: string;
  private readonly codexExecutable: string;

  constructor(prefix: string, private readonly window: BrowserWindow) {
    this.php = join(prefix, "php", "php.exe");
    this.template = join(prefix, "lib", "php", "project_template");
    this.codexExecutable = join(prefix, "lib", "codex", "bin", "codex.exe");
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutations.then(operation);
    this.mutations = result.then(() => undefined, () => undefined);
    return result;
  }

  private async inProject(name: unknown): Promise<string> {
    const root = this.project;
    if (!root) throw new Error("Open a project first.");
    const entry = text(name);
    const parts = entry.split(/[\\/]+/).filter(Boolean);
    if (isAbsolute(entry) || entry.includes(":") || parts.some(part => part === ".." || hidden.has(part.toLowerCase())))
      throw new Error("Choose a file inside the project.");
    let path = root;
    for (const part of parts) {
      path = join(path, part);
      if ((await lstat(path)).isSymbolicLink()) throw new Error("Choose a regular project file or folder.");
    }
    path = await realpath(path);
    const inside = relative(root, path);
    if (inside === ".." || /^[.][.][\\/]/.test(inside) || isAbsolute(inside)) throw new Error("Choose a file inside the project.");
    return path;
  }

  private async stopPreview(): Promise<void> {
    const preview = this.preview;
    this.preview = undefined;
    await preview?.stop();
  }

  private async stopCodex(): Promise<void> {
    const server = this.appServer;
    this.appServer = undefined;
    await server?.stop();
  }

  close(): Promise<void> {
    return this.mutate(async () => { await Promise.all([this.stopPreview(), this.stopCodex()]); });
  }

  private previewStatus() {
    const status = this.preview?.status() ?? { state: "idle" as const };
    if (status.state === "idle") this.preview = undefined;
    return status;
  }

  async call(method: unknown, input: unknown): Promise<unknown> {
    const params = record(input);
    switch (method) {
      case "chooseFolder": {
        const result = await dialog.showOpenDialog(this.window, { properties: ["openDirectory"], defaultPath: this.project || undefined });
        return result.canceled ? "" : result.filePaths[0] ?? "";
      }
      case "codexLogin": {
        const url = new URL(text(params.url));
        if (url.origin !== "https://auth.openai.com" || url.username || url.password) throw new Error("The Codex sign-in URL was unexpected.");
        await shell.openExternal(url.href);
        return null;
      }
      case "open":
      case "create":
        return this.mutate(async () => {
          const folder = await realpath(text(params.folder));
          if (!(await stat(folder)).isDirectory()) throw new Error("Choose a project folder.");
          const project = method === "create" ? await createProject(folder, text(params.name), this.template) : folder;
          await documentRoot(project);
          await Promise.all([this.stopPreview(), this.stopCodex()]);
          this.project = project;
          return { name: basename(project), path: project };
        });
      case "list": {
        const entries = await readdir(await this.inProject(params.path), { withFileTypes: true });
        return entries.filter(entry => !hidden.has(entry.name.toLowerCase()) && (entry.isDirectory() || entry.isFile()))
          .map(entry => ({ name: entry.name, folder: entry.isDirectory() }));
      }
      case "read": return readText(await this.inProject(params.path));
      case "save": {
        const file = await this.inProject(params.path);
        const contents = text(params.text);
        if (Buffer.byteLength(contents) > editorLimit) throw new Error("This file is too large to save in the editor.");
        const temporary = join(dirname(file), `.martun-${randomUUID()}.tmp`);
        try {
          await writeFile(temporary, contents, { flag: "wx" });
          if (await readText(file) !== text(params.original)) throw new Error("This file changed on disk. Reopen it before saving.");
          await rename(temporary, file);
        } finally { await unlink(temporary).catch(() => undefined); }
        return null;
      }
      case "start":
        return this.mutate(async () => {
          if (!this.project) throw new Error("Open a project first.");
          if (!this.preview) {
            const docroot = await documentRoot(this.project);
            this.preview = new Preview(spawn(this.php, ["-n", "-S", "127.0.0.1:8000", "-t", docroot], {
              cwd: this.project, windowsHide: true,
            }));
          }
          return this.previewStatus();
        });
      case "status": return this.previewStatus();
      case "stop": return this.mutate(async () => { await this.stopPreview(); return this.previewStatus(); });
      default: throw new Error("Unknown Martun action.");
    }
  }

  async codex(input: unknown): Promise<unknown> {
    const request = record(input);
    if (request.action === "connect") {
      return this.mutate(async () => {
        if (!this.project) throw new Error("Open a PHP project to use Codex.");
        if (request.cwd !== this.project) throw new Error("Reconnect Codex to the current project.");
        await this.stopCodex();
        const server = new CodexProcess(this.codexExecutable, this.project, this.php);
        this.appServer = server;
        return server.id;
      });
    }
    if (!this.appServer || this.appServer.id !== request.connection) throw new Error("Reconnect Codex to the current project.");
    if (request.action === "poll") return this.appServer.poll();
    if (request.action === "send") { await this.appServer.send(request.message); return null; }
    throw new Error("Unknown Codex transport action.");
  }
}
