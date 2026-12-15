import { execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

export function active(child: ChildProcessWithoutNullStreams): boolean {
  return child.pid !== undefined && child.exitCode === null && child.signalCode === null;
}

export async function stopChild(child: ChildProcessWithoutNullStreams, graceful = true): Promise<void> {
  if (!active(child)) return;
  const finished = once(child, "close").then(() => true, () => true);
  if (graceful) child.stdin.end();
  else child.kill();
  if (await Promise.race([finished, setTimeout(2500, false, { ref: false })])) return;
  if (!active(child)) return;

  const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
  await new Promise<void>(resolve => {
    execFile(taskkill, ["/pid", String(child.pid), "/t", "/f"], { timeout: 3000, windowsHide: true }, error => {
      if (error && active(child)) child.kill();
      resolve();
    });
  });
  await Promise.race([finished, setTimeout(1000, false, { ref: false })]);
}
