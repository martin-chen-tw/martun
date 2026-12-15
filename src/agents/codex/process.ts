import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { active, stopChild } from "../../electron/child.js";

type Packet = Record<string, unknown>;

const allowedMethods = new Set([
  "initialize", "initialized", "account/read", "account/login/start", "model/list",
  "thread/list", "thread/start", "thread/resume", "turn/start", "turn/interrupt",
]);
const projectMethods = new Set(["thread/list", "thread/start", "thread/resume", "turn/start"]);

export function record(value: unknown): Packet {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid app request.");
  return value as Packet;
}

export class CodexProcess {
  readonly id = randomUUID();
  private readonly child: ChildProcessWithoutNullStreams;
  private messages: Packet[] = [];
  private buffer = "";
  private queuedBytes = 0;
  private diagnostics = "";
  private failure = "";
  private stopping?: Promise<void>;

  constructor(executable: string, readonly cwd: string, php: string) {
    this.child = spawn(executable, ["app-server", "--listen", "stdio://"], {
      cwd, env: { ...process.env, MARTUN_PHP: php }, windowsHide: true,
    });
    this.child.on("error", error => { this.failure = `Could not launch the bundled Codex. ${error.message}`; });
    this.child.stdin.on("error", () => undefined);
    this.child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      this.diagnostics = (this.diagnostics + chunk).slice(-4096);
    });
    this.child.stdout.setEncoding("utf8").on("data", (chunk: string) => this.receive(chunk));
  }

  private receive(chunk: string): void {
    if (this.failure) return;
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        this.messages.push(record(JSON.parse(line)));
        this.queuedBytes += line.length;
      } catch {
        this.failure = "The Codex App Server returned an invalid message.";
        void this.stop();
        return;
      }
    }
    if (this.buffer.length + this.queuedBytes > 16 * 1024 * 1024) {
      this.failure = "The Codex event buffer was too large.";
      this.messages = [];
      this.buffer = "";
      void this.stop();
    }
  }

  poll() {
    const messages = this.messages;
    this.messages = [];
    this.queuedBytes = 0;
    const running = !this.failure && active(this.child);
    return { messages, running, diagnostics: running ? "" : this.failure || this.diagnostics };
  }

  async send(input: unknown): Promise<void> {
    if (this.failure || !active(this.child)) throw new Error(this.failure || "Reconnect Codex to the current project.");
    const message = record(input);
    if (typeof message.method === "string") {
      if (!allowedMethods.has(message.method)) throw new Error("This Codex action is unavailable in Martun.");
      if (projectMethods.has(message.method)) message.params = { ...record(message.params), cwd: this.cwd };
    } else if (typeof message.id !== "number" && typeof message.id !== "string") {
      throw new Error("The Codex response is missing its request ID.");
    }
    const data = JSON.stringify(message) + "\n";
    if (Buffer.byteLength(data) > 4 * 1024 * 1024) throw new Error("The Codex message is too large.");
    await new Promise<void>((resolve, reject) => {
      this.child.stdin.write(data, error => error ? reject(new Error("The Codex connection closed while sending.")) : resolve());
    });
  }

  stop(): Promise<void> { return this.stopping ??= stopChild(this.child); }
}
