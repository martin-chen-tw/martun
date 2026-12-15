import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Arch, build as packageElectron, Platform } from "electron-builder";
import { outputPrefix } from "./prefix.mts";

type Asset = { url: string; sha: string; name: string };

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const work = join(root, ".build");
const cache = join(work, "cache");

const php: Asset = {
  name: "php-8.6.0-nts-Win32-vs18-x64.zip",
  url: "https://downloads.php.net/~windows/releases/archives/php-8.6.0-nts-Win32-vs18-x64.zip",
  sha: "d4783fffe1f4ab072600daff1622a7a2df936957a787a338c59e3dbd4d846d98",
};
const vcRuntime: Asset = {
  name: "VC_redist.x64-14.52.37025.exe",
  url: "https://download.visualstudio.microsoft.com/download/pr/c5d455ba-0384-409f-a5c4-c8faba4b0205/7ACA0477C32519E54D888102ECF02495C8C05F83D61858A73BF75958DDC29835/VC_redist.x64.exe",
  sha: "7aca0477c32519e54d888102ecf02495c8c05f83d61858a73bf75958ddc29835",
};
const codex: Asset = {
  name: "codex-0.177.4-windows-x64.tar.zst",
  url: "https://github.com/openai/codex/releases/download/rust-v0.177.4/codex-package-x86_64-pc-windows-msvc.tar.zst",
  sha: "a7efc08e3c39ce9ac0357c672b008bf01f8d8d07b5315dfe40065e1d35107d7b",
};
const codexLicense: Asset = {
  name: "codex-0.177.4-LICENSE",
  url: "https://raw.githubusercontent.com/openai/codex/rust-v0.177.4/LICENSE",
  sha: "d17f227e4df5da1600391338865ce0f3055211760a36688f816941d58232d8dc",
};

function run(command: string, args: string[], cwd = root): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: "inherit", windowsHide: true });
    child.once("error", reject);
    child.once("exit", status => status === 0 ? resolve() : reject(new Error(`${command} exited with code ${status}.`)));
  });
}

async function exists(file: string): Promise<boolean> {
  try { await access(file); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function fetchAsset(asset: Asset): Promise<string> {
  const path = join(cache, asset.name);
  if (await exists(path) && await sha256(path) === asset.sha) return path;
  const download = `${path}.${randomUUID()}.partial`;
  try {
    await run("curl.exe", ["--fail", "--silent", "--show-error", "--location", "--retry", "2", "--connect-timeout", "15",
      "--speed-limit", "4096", "--speed-time", "30", "--output", download, asset.url]);
    if (await sha256(download) !== asset.sha) throw new Error(`Checksum mismatch for ${asset.name}.`);
    await rename(download, path);
    return path;
  } finally { await unlink(download).catch(() => undefined); }
}

async function install(asset: Asset, dest: string, sentinel: string): Promise<void> {
  const archive = await fetchAsset(asset);
  await mkdir(dest, { recursive: true });
  await run("tar.exe", ["-xf", archive, "-C", dest]);
  if (!(await exists(join(dest, sentinel)))) throw new Error(`Incomplete ${asset.name} archive.`);
}

async function installVcRuntime(phpDir: string, staging: string): Promise<void> {
  const setup = await readFile(await fetchAsset(vcRuntime));
  // The checksum pins the WiX bundle and its attached cabinet. Its manifest maps a4 to the x64 minimum-runtime cabinet.
  const offset = 629944;
  const end = offset + setup.readUInt32LE(offset + 8);
  if (setup.toString("ascii", offset, offset + 4) !== "MSCF" || end > setup.length)
    throw new Error("Unexpected Visual C++ runtime archive layout.");
  const scratch = join(staging, "vc-runtime");
  await mkdir(scratch);
  const cabinet = join(scratch, "bundle.cab");
  await writeFile(cabinet, setup.subarray(offset, end));
  await run("tar.exe", ["-xf", cabinet, "-C", scratch, "a4"]);
  await run("tar.exe", ["-xf", join(scratch, "a4"), "-C", scratch]);
  for (const file of await readdir(scratch)) {
    if (file.endsWith(".dll_amd64")) await copyFile(join(scratch, file), join(phpDir, file.replace(/_amd64$/, "")));
  }
  if (!(await exists(join(phpDir, "vcruntime140.dll")))) throw new Error("The bundled Visual C++ runtime is incomplete.");
  await writeFile(join(phpDir, "VC-REDIST.txt"), "Microsoft Visual C++ Redistributable x64 14.52.37025\n" + vcRuntime.url + "\n");
}

async function installRuntime(runtime: string, staging: string): Promise<void> {
  const lib = join(runtime, "lib");
  const phpDir = join(runtime, "php");
  const codexDir = join(lib, "codex");
  await install(php, phpDir, "php.exe");
  await installVcRuntime(phpDir, staging);
  await install(codex, codexDir, "bin/codex.exe");
  await copyFile(await fetchAsset(codexLicense), join(codexDir, "LICENSE"));
  const template = join(lib, "php", "project_template");
  await cp(join(root, "templates", "php"), template, { recursive: true });
  const executable = join(phpDir, "php.exe");
  await run(executable, ["-n", "-v"], runtime);
  await run(executable, ["-n", "-l", join(template, "public", "index.php")], runtime);
}

async function build(): Promise<void> {
  if (process.platform !== "win32" || process.arch !== "x64") throw new Error("Build Martun on 64-bit Windows.");
  const prefix = outputPrefix();
  const electron: string = require("electron");
  const tsc = require.resolve("typescript/bin/tsc");
  const info = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  await mkdir(cache, { recursive: true });
  const staging = await mkdtemp(join(work, "package-"));
  try {
    const compiled = join(staging, "app");
    const runtime = join(staging, "runtime");
    const application = join(staging, "application");
    const output = join(staging, "output");
    const results = await Promise.allSettled([
      run(process.execPath, [tsc, "-p", "src/electron/tsconfig.json", "--outDir", compiled]),
      run(process.execPath, [tsc, "-p", "src/gui/tsconfig.json", "--outFile", join(compiled, "gui", "app.js")]),
      installRuntime(runtime, staging),
    ]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    for (const name of ["index.html", "style.css"]) await copyFile(join(root, "src", "gui", name), join(compiled, "gui", name));
    await writeFile(join(compiled, "package.json"), JSON.stringify({
      name: info.name, productName: info.productName, version: info.version, type: "commonjs", main: "electron/main.js",
      description: "Portable PHP studio with Codex",
    }, null, 2));
    await cp(dirname(electron), application, { recursive: true, filter: source => resolve(source) !== resolve(electron) });
    await cp(compiled, join(application, "resources", "app"), { recursive: true });
    await cp(runtime, application, { recursive: true });
    await copyFile(electron, join(application, "Martun.exe"));
    process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ??= "3";
    await packageElectron({
      projectDir: root,
      prepackaged: application,
      targets: Platform.WINDOWS.createTarget("portable", Arch.x64),
      publish: "never",
      config: {
        appId: "org.martun.studio", productName: info.productName,
        electronVersion: info.devDependencies.electron,
        directories: { output },
        win: { executableName: "Martun", signAndEditExecutable: false },
        portable: { artifactName: "Martun.exe" },
      },
    });
    await mkdir(prefix, { recursive: true });
    const candidate = join(prefix, `.Martun-${randomUUID()}.exe`);
    try {
      await copyFile(join(output, "Martun.exe"), candidate);
      await rename(candidate, join(prefix, "Martun.exe"));
    } finally { await unlink(candidate).catch(() => undefined); }
  } finally { await rm(staging, { recursive: true, force: true }); }
  console.log(`Built ${join(prefix, "Martun.exe")}`);
}

await build().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
