const messages = element("messages");
const promptInput = element<HTMLTextAreaElement>("prompt");
const composer = element<HTMLFormElement>("composer");
const sendButton = element<HTMLButtonElement>("send");
const interruptButton = element<HTMLButtonElement>("interrupt");
const newThreadButton = element<HTMLButtonElement>("new-thread");
const loginButton = element<HTMLButtonElement>("codex-login");
const reconnectButton = element<HTMLButtonElement>("codex-reconnect");
const threads = element<HTMLSelectElement>("threads");
const models = element<HTMLSelectElement>("codex-model");
const streamBlocks = new Map<string, HTMLElement>();
const progressBlocks = new Map<string, HTMLDetailsElement>();
const approvals = new Map<CodexRequestId, HTMLElement>();
let session: CodexAgent | undefined;

function appendActivity(node: HTMLElement): void {
  const follows = messages.scrollHeight - messages.clientHeight - messages.scrollTop < 75;
  messages.querySelector(".chat-empty")?.remove();
  messages.append(node);
  if (follows) messages.scrollTop = messages.scrollHeight;
}

function bubble(who: string, text = ""): HTMLElement {
  const article = document.createElement("article");
  article.className = who === "You" ? "message you" : "message";
  const author = document.createElement("strong");
  const body = document.createElement("div");
  author.textContent = who;
  body.className = "message-body";
  body.textContent = text;
  article.append(author, body);
  appendActivity(article);
  return body;
}

function assistantText(body: HTMLElement, text: string): void {
  body.replaceChildren();
  let next = 0;
  for (const match of text.matchAll(/^```([^\n]*)\n([\s\S]*?)^```[ \t]*$/gm)) {
    if (match.index > next) body.append(document.createTextNode(text.slice(next, match.index)));
    const block = document.createElement("div");
    block.className = "chat-code";
    const code = document.createElement("pre");
    code.textContent = match[2];
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Copy code";
    copy.onclick = () => void navigator.clipboard.writeText(match[2]).then(() => { copy.textContent = "Copied"; }).catch(report);
    block.append(copy, code);
    body.append(block);
    next = match.index + match[0].length;
  }
  if (next < text.length) body.append(document.createTextNode(text.slice(next)));
}

function showItem(item: CodexItem, history = false): void {
  if (item.type === "userMessage" && history) {
    bubble("You", (item.content ?? []).map(part => part.text ?? "").filter(Boolean).join("\n"));
  } else if (item.type === "agentMessage") {
    const body = streamBlocks.get(item.id) ?? bubble("Codex");
    streamBlocks.set(item.id, body);
    assistantText(body, item.text ?? body.textContent ?? "");
  } else if (["commandExecution", "fileChange", "mcpToolCall", "webSearch", "plan"].includes(item.type)) {
    let details = progressBlocks.get(item.id);
    if (!details) {
      details = document.createElement("details");
      details.className = "codex-activity";
      details.append(document.createElement("summary"), document.createElement("pre"));
      progressBlocks.set(item.id, details);
      appendActivity(details);
    }
    const labels: Record<string, string> = { commandExecution: "Command", fileChange: "File changes", mcpToolCall: "Tool", webSearch: "Search", plan: "Plan" };
    details.firstElementChild!.textContent = labels[item.type] + (item.status ? ` · ${item.status}` : "");
    details.lastElementChild!.textContent = [item.command, item.changes?.map(change => change.path).join("\n"), item.aggregatedOutput, item.text].filter(Boolean).join("\n");
  }
}

function renderCodexControls(): void {
  const { ready, busy, loadingThread, stopping } = session?.state ?? {};
  newThreadButton.disabled = threads.disabled = models.disabled = !ready || !!busy || !!loadingThread;
  promptInput.disabled = !ready || !!loadingThread;
  sendButton.hidden = !!busy;
  sendButton.disabled = !ready || !!loadingThread;
  interruptButton.hidden = !busy || !ready;
  interruptButton.disabled = !!stopping;
}

function resetConversation(text: string): void {
  messages.replaceChildren();
  streamBlocks.clear();
  progressBlocks.clear();
  approvals.clear();
  const hint = document.createElement("p");
  hint.className = "chat-empty";
  hint.textContent = text;
  messages.append(hint);
}

function renderThreads(list: CodexThread[], threadId: string): void {
  threads.replaceChildren(new Option("New conversation", ""));
  for (const item of list) threads.add(new Option(item.name || item.preview || "Untitled thread", item.id));
  if (threadId && !Array.from(threads.options).some(option => option.value === threadId)) threads.add(new Option("Current thread", threadId));
  threads.value = threadId;
}

function setCodexProject(selected: Project): void {
  session?.dispose();
  const client = new CodexAgent(selected.path, window.martun.codex, event => {
    if (session === client) renderCodexUpdate(client, event);
  });
  session = client;
  reconnectButton.hidden = loginButton.hidden = true;
  promptInput.value = "";
  threads.replaceChildren(new Option("New conversation", ""));
  models.replaceChildren(new Option("Default model", ""));
  const location = element("codex-root");
  location.textContent = selected.path;
  location.title = selected.path;
  resetConversation("Connecting to Codex…");
  renderCodexControls();
  void client.connect();
}

function renderCodexUpdate(client: CodexAgent, event: CodexUpdate): void {
  switch (event.type) {
    case "connected":
      resetConversation("Start a conversation or reopen a thread for this project.");
      renderCodexControls();
      break;
    case "disconnected":
      reconnectButton.hidden = false;
      loginButton.hidden = true;
      clearApprovals();
      renderCodexControls();
      bubble("Codex connection", errorMessage(event.error));
      break;
    case "controls": renderCodexControls(); break;
    case "error": report(event.error); break;
    case "loginFailed": bubble("Codex sign-in", event.message); break;
    case "account": loginButton.hidden = !event.needsSignIn; break;
    case "threads": renderThreads(event.threads, client.state.threadId); break;
    case "models":
      for (const model of event.models) models.add(new Option(model.displayName || model.model, model.model));
      break;
    case "thread":
      threads.value = event.id;
      resetConversation(event.id ? "Loading conversation…" : "Send a message to start a conversation.");
      renderCodexControls();
      if (!event.id) promptInput.focus();
      break;
    case "history":
      resetConversation("Continue this Codex conversation.");
      for (const turn of event.turns) for (const item of turn.items ?? []) showItem(item, true);
      break;
    case "item": showItem(event.item); break;
    case "delta": {
      const follows = messages.scrollHeight - messages.clientHeight - messages.scrollTop < 75;
      const body = streamBlocks.get(event.id) ?? bubble("Codex");
      body.append(document.createTextNode(event.text));
      streamBlocks.set(event.id, body);
      if (follows) messages.scrollTop = messages.scrollHeight;
      break;
    }
    case "finished":
      if (event.error) bubble("Codex error", event.error);
      else if (event.interrupted) bubble("Codex", "Turn stopped.");
      clearApprovals();
      renderCodexControls();
      void reloadEditor().catch(report);
      break;
    case "approval": showApproval(client, event); break;
  }
}

function clearApprovals(): void {
  for (const card of approvals.values()) card.remove();
  approvals.clear();
}

function showApproval(client: CodexAgent, event: Extract<CodexUpdate, { type: "approval" }>): void {
  const { id, kind, command, cwd, reason } = event;
  const card = document.createElement("article");
  card.className = "codex-approval";
  const heading = document.createElement("strong");
  heading.textContent = kind === "command" ? "Approve command?" : "Approve file changes?";
  const detail = document.createElement("pre");
  detail.textContent = [command, cwd, reason].filter(Boolean).join("\n");
  card.append(heading, detail);
  for (const [label, decision] of [["Approve once", "accept"], ["Decline", "decline"]] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.onclick = () => {
      if (!approvals.delete(id)) return;
      card.remove();
      void client.approve(id, decision).catch(report);
    };
    card.append(button);
  }
  approvals.set(id, card);
  appendActivity(card);
}

async function changeThread(id: string): Promise<void> {
  const client = session;
  try { await client?.selectThread(id); }
  catch (error) {
    if (session === client && client?.state.ready) bubble("Codex error", errorMessage(error));
  }
}

function interrupt(): void {
  void session?.interrupt().catch(report);
}

composer.onsubmit = async event => {
  event.preventDefault();
  const client = session;
  const prompt = promptInput.value.trim();
  if (!client?.state.ready || client.state.busy || sendButton.disabled || !prompt) return;
  const content = file && attach.checked ? `${prompt}\n\nFile: ${file}\n${editor.value}` : prompt;
  attach.checked = false;
  promptInput.value = "";
  bubble("You", prompt);
  try { await client.prompt(content, models.value); }
  catch (error) {
    if (session !== client) return;
    if (!promptInput.value) promptInput.value = prompt;
    bubble("Codex error", errorMessage(error));
  }
};

promptInput.onkeydown = event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !sendButton.disabled && !sendButton.hidden) {
    event.preventDefault();
    composer.requestSubmit();
  } else if (event.key === "Escape" && !interruptButton.hidden) { event.preventDefault(); interrupt(); }
};
interruptButton.onclick = interrupt;
newThreadButton.onclick = () => void changeThread("");
threads.onchange = () => void changeThread(threads.value);
reconnectButton.onclick = () => { if (project) setCodexProject(project); };
loginButton.onclick = async () => {
  const client = session;
  try {
    const url = await client?.signIn();
    if (url && session === client) await native("codexLogin", { url });
  } catch (error) { if (session === client && client?.state.ready) report(error); }
};
