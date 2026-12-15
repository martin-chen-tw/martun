import { cp, lstat, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";

async function regular(path: string, kind: "file" | "directory"): Promise<boolean> {
  try {
    const item = await lstat(path);
    return kind === "file" ? item.isFile() : item.isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function documentRoot(project: string): Promise<string> {
  const publicDir = join(project, "public");
  if (await regular(publicDir, "directory") && await regular(join(publicDir, "index.php"), "file")) return publicDir;
  if (await regular(join(project, "index.php"), "file")) return project;
  throw new Error("Choose a PHP project with public/index.php or index.php.");
}

export async function createProject(parent: string, name: string, template: string): Promise<string> {
  const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/i;
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_ .-]*$/u.test(name) || /[. ]$/.test(name) || reserved.test(name)) {
    throw new Error("Use letters, numbers, spaces, hyphens, or underscores in the project name.");
  }
  const project = join(parent, name);
  try {
    await lstat(project);
    throw new Error(`${name} already exists in this folder.`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const staged = await mkdtemp(join(parent, ".martun-"));
  try {
    await cp(template, staged, { recursive: true });
    await documentRoot(staged);
    await rename(staged, project);
  } catch (error) {
    await rm(staged, { recursive: true, force: true });
    throw error;
  }
  return project;
}
