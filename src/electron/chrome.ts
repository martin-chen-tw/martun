import { execFile, spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function openChrome(): Promise<void> {
  const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const key = "Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe";
  const registered = await Promise.all(["HKCU", "HKLM"].map(async hive => {
    try {
      const { stdout } = await exec(join(system, "reg.exe"), ["query", `${hive}\\${key}`, "/ve"], { windowsHide: true, timeout: 2000 });
      return stdout.match(/\bREG_(?:EXPAND_)?SZ\s+([^\r\n]+)/)?.[1].trim().replace(/%([^%]+)%/g, (match, name) => process.env[name] ?? match);
    } catch { return undefined; }
  }));
  const standard = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
    .filter((folder): folder is string => !!folder).map(folder => join(folder, "Google", "Chrome", "Application", "chrome.exe"));
  for (const entry of [...registered, ...standard]) {
    if (!entry) continue;
    const path = entry.replace(/^"|"$/g, "");
    if (!isAbsolute(path)) continue;
    try { await access(path); } catch { continue; }
    await new Promise<void>((resolve, reject) => {
      const chrome = spawn(path, ["http://localhost:8000/"], { detached: true, stdio: "ignore" });
      chrome.once("error", reject);
      chrome.once("spawn", () => { chrome.unref(); resolve(); });
    });
    return;
  }
  throw new Error("Google Chrome was not found.");
}
