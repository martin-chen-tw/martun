type CodexRequestId = number | string;
type CodexApprovalDecision = "accept" | "decline";
type CodexThread = { id: string; name?: string | null; preview?: string; turns?: CodexTurn[] };
type CodexTurn = { id: string; status: string; error?: { message: string }; items?: CodexItem[] };
type CodexActiveTurn = { id?: string; stopping: boolean };
type CodexModel = { model: string; displayName: string };
type CodexItem = {
  id: string; type: string; text?: string; content?: { type: string; text?: string }[];
  command?: string; status?: string; aggregatedOutput?: string; changes?: { path: string }[];
};
type CodexNotification = {
  threadId?: string; itemId?: string; delta?: string; turn?: CodexTurn; item?: CodexItem;
  command?: string; cwd?: string; reason?: string; success?: boolean; error?: string | { message: string };
};
type CodexPacket = {
  id?: CodexRequestId; method?: string; params?: CodexNotification; result?: unknown; error?: { message: string };
};
type CodexPoll = { messages: CodexPacket[]; running: boolean; diagnostics: string };
type CodexTransportRequest =
  | { action: "connect"; cwd: string }
  | { action: "poll"; connection: string }
  | { action: "send"; connection: string; message: object };
type CodexTransport = <T>(request: CodexTransportRequest) => Promise<{ value: T } | { error: string }>;
type CodexUpdate =
  | { type: "connected" | "controls" }
  | { type: "disconnected" | "error"; error: unknown }
  | { type: "loginFailed"; message: string }
  | { type: "account"; needsSignIn: boolean }
  | { type: "threads"; threads: CodexThread[] }
  | { type: "models"; models: CodexModel[] }
  | { type: "thread"; id: string }
  | { type: "history"; turns: CodexTurn[] }
  | { type: "item"; item: CodexItem }
  | { type: "delta"; id: string; text: string }
  | { type: "finished"; interrupted: boolean; error?: string }
  | { type: "approval"; id: CodexRequestId; kind: "command" | "files"; command?: string; cwd?: string; reason?: string };

class CodexAgent {
  private ready = false;
  private closed = false;
  private connection = "";
  private sequence = 0;
  private timer = 0;
  private threadId = "";
  private loadingThread = false;
  private turn?: CodexActiveTurn;
  private readonly requests = new Map<CodexRequestId, { complete(value: unknown): void; fail(error: Error): void }>();
  private readonly approvals = new Set<CodexRequestId>();

  constructor(
    private readonly cwd: string,
    private readonly transport: CodexTransport,
    private readonly update: (event: CodexUpdate) => void,
  ) {}

  get state() {
    return {
      ready: this.ready, threadId: this.threadId, loadingThread: this.loadingThread,
      busy: !!this.turn, stopping: this.turn?.stopping ?? false,
    };
  }

  async connect(): Promise<void> {
    try {
      this.connection = await this.call<string>({ action: "connect", cwd: this.cwd });
      if (this.closed) return;
      void this.poll();
      await this.request("initialize", { clientInfo: { name: "martun_studio", title: "Martun Studio", version: "1.0.0" } });
      await this.send({ method: "initialized", params: {} });
      if (this.closed) return;
      this.ready = true;
      this.update({ type: "connected" });
      this.background(this.loadThreads());
      this.background(this.loadAccount());
      this.background(this.loadModels());
    } catch (error) { this.disconnect(error); }
  }

  dispose(): void {
    this.closed = true;
    this.ready = false;
    this.loadingThread = false;
    this.turn = undefined;
    this.approvals.clear();
    clearTimeout(this.timer);
    for (const request of this.requests.values()) request.fail(new Error("The Codex session closed."));
    this.requests.clear();
  }

  async selectThread(id: string): Promise<void> {
    if (!this.ready || this.turn || this.loadingThread) return;
    this.threadId = id;
    this.loadingThread = !!id;
    this.update({ type: "thread", id });
    if (!id) return;
    try {
      const result = await this.request<{ thread: CodexThread }>("thread/resume", {
        threadId: id, cwd: this.cwd, approvalPolicy: "on-request", sandbox: "workspace-write",
      });
      if (!this.closed) this.update({ type: "history", turns: result.thread.turns ?? [] });
    } finally {
      this.loadingThread = false;
      if (!this.closed) this.update({ type: "controls" });
    }
  }

  async prompt(text: string, model: string): Promise<void> {
    if (!this.ready || this.turn || this.loadingThread) return;
    const turn: CodexActiveTurn = { stopping: false };
    this.turn = turn;
    this.update({ type: "controls" });
    const options = model ? { model } : {};
    try {
      if (!this.threadId) {
        const result = await this.request<{ thread: CodexThread }>("thread/start", {
          cwd: this.cwd, sandbox: "workspace-write", approvalPolicy: "on-request", ...options,
        });
        if (this.closed) return;
        this.threadId = result.thread.id;
      }
      const result = await this.request<{ turn: CodexTurn }>("turn/start", {
        threadId: this.threadId, cwd: this.cwd, input: [{ type: "text", text, text_elements: [] }], ...options,
      });
      if (this.turn !== turn) return;
      turn.id = result.turn.id;
      if (turn.stopping) this.background(this.interruptTurn(turn.id, turn));
    } catch (error) {
      if (this.turn !== turn) return;
      this.turn = undefined;
      this.update({ type: "controls" });
      throw error;
    }
  }

  async interrupt(): Promise<void> {
    const turn = this.turn;
    if (!this.ready || !turn || turn.stopping) return;
    turn.stopping = true;
    this.update({ type: "controls" });
    if (turn.id) await this.interruptTurn(turn.id, turn);
  }

  async signIn(): Promise<string | undefined> {
    if (!this.ready) return;
    const result = await this.request<{ authUrl?: string }>("account/login/start", { type: "chatgpt" });
    if (!this.closed) return result.authUrl;
  }

  async approve(id: CodexRequestId, decision: CodexApprovalDecision): Promise<void> {
    if (this.approvals.delete(id)) await this.send({ id, result: { decision } });
  }

  private async interruptTurn(id: string, turn: CodexActiveTurn): Promise<void> {
    try { await this.request("turn/interrupt", { threadId: this.threadId, turnId: id }); }
    catch (error) {
      if (this.turn !== turn) return;
      turn.stopping = false;
      this.update({ type: "controls" });
      throw error;
    }
  }

  private async loadThreads(): Promise<void> {
    const list = await this.request<{ data: CodexThread[] }>("thread/list", { cwd: this.cwd, limit: 30 });
    if (!this.closed) this.update({ type: "threads", threads: list.data });
  }

  private async loadAccount(): Promise<void> {
    const status = await this.request<{ account: unknown; requiresOpenaiAuth: boolean }>("account/read", { refreshToken: false });
    if (!this.closed) this.update({ type: "account", needsSignIn: !status.account && status.requiresOpenaiAuth });
  }

  private async loadModels(): Promise<void> {
    const list = await this.request<{ data: CodexModel[] }>("model/list", {});
    if (!this.closed) this.update({ type: "models", models: list.data });
  }

  private background(task: Promise<unknown>): void {
    void task.catch(error => { if (!this.closed) this.update({ type: "error", error }); });
  }

  private disconnect(error: unknown): void {
    if (this.closed) return;
    this.dispose();
    this.update({ type: "disconnected", error });
  }

  private async call<T>(request: CodexTransportRequest): Promise<T> {
    const result = await this.transport<T>(request);
    if ("error" in result) throw new Error(result.error);
    return result.value;
  }

  private send(message: object): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("The Codex session is closed."));
    return this.call({ action: "send", connection: this.connection, message });
  }

  private request<T = unknown>(method: string, params: object): Promise<T> {
    const id = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.requests.delete(id);
        reject(new Error(`Codex did not answer ${method}.`));
      }, 30000);
      this.requests.set(id, {
        complete: value => { clearTimeout(timeout); resolve(value as T); },
        fail: error => { clearTimeout(timeout); reject(error); },
      });
      void this.send({ id, method, params }).catch(error => {
        this.requests.get(id)?.fail(error);
        this.requests.delete(id);
      });
    });
  }

  private async poll(): Promise<void> {
    try {
      const state = await this.call<CodexPoll>({ action: "poll", connection: this.connection });
      if (this.closed) return;
      for (const packet of state.messages) {
        if (packet.method) {
          if (packet.id === undefined) this.notify(packet.method, packet.params ?? {});
          else this.handleApproval(packet.id, packet.method, packet.params ?? {});
        } else if (packet.id !== undefined) {
          const pending = this.requests.get(packet.id);
          this.requests.delete(packet.id);
          if (packet.error) pending?.fail(new Error(packet.error.message));
          else pending?.complete(packet.result);
        }
      }
      if (!state.running) throw new Error(state.diagnostics.trim().split("\n").at(-1) || "Codex App Server exited.");
      this.timer = setTimeout(() => void this.poll(), 100);
    } catch (error) { this.disconnect(error); }
  }

  private notify(method: string, event: CodexNotification): void {
    if (method === "account/login/completed") {
      if (!event.success && event.error) {
        this.update({ type: "loginFailed", message: typeof event.error === "string" ? event.error : event.error.message });
      }
      this.background(this.loadAccount());
      return;
    }
    if (!this.threadId || event.threadId !== this.threadId) return;
    if (method === "item/agentMessage/delta" && event.itemId && event.delta) {
      this.update({ type: "delta", id: event.itemId, text: event.delta });
    } else if (event.item && (method === "item/completed" || (method === "item/started" && event.item.type !== "agentMessage"))) {
      this.update({ type: "item", item: event.item });
    } else if (method === "turn/completed" && event.turn) {
      this.turn = undefined;
      this.approvals.clear();
      this.update({ type: "finished", interrupted: event.turn.status === "interrupted", error: event.turn.error?.message });
      this.background(this.loadThreads());
    }
  }

  private handleApproval(id: CodexRequestId, method: string, event: CodexNotification): void {
    const command = method === "item/commandExecution/requestApproval";
    if (!command && method !== "item/fileChange/requestApproval") {
      this.background(this.send({ id, error: { code: -32601, message: "This Codex request is unsupported in Martun." } }));
    } else if (event.threadId && event.threadId !== this.threadId) {
      this.background(this.send({ id, result: { decision: "decline" } }));
    } else {
      this.approvals.add(id);
      this.update({ type: "approval", id, kind: command ? "command" : "files", command: event.command, cwd: event.cwd, reason: event.reason });
    }
  }
}
