// Cross-harness capture for 9router agent memory.
//
// Pi's tool calls never touch 9router, so the router only ever sees prompts and
// responses. This extension POSTs each finished turn (prompt + assistant reply +
// tool names/args/results) to /api/v1/memory/ingest, where it is stored as a
// requestDetails row and scored by the existing Jev session evaluator.
//
// It also mirrors pi-memory writes: tool_call events for `memory_write` and
// `scratchpad` are buffered for the turn and sent as `entries`, which the route
// stores as approved agentMemories rows (idempotent on entryKey).
//
// Install: copy or symlink into ~/.pi/agent/extensions/
//   ln -s "$PWD/extensions/pi/memory-ingest.ts" ~/.pi/agent/extensions/9r-memory-ingest.ts
// Config: NINEROUTER_URL (default http://127.0.0.1:20128). NINEROUTER_API_KEY is only
// needed when 9router is not on loopback; a local router accepts the request without it.
// Set NINEROUTER_MEMORY_INGEST=0 to keep turn ingest but skip the memory mirror.
//
// ponytail: fire-and-forget POST per turn, no retry or disk queue.
// Ceiling: turns are lost while 9router is down. Upgrade: buffer to a file and
// flush on session_start when a dropped turn actually matters.

// No type import: pi resolves @earendil-works/pi-coding-agent at load time; the repo doesn't install it.
const BASE = (process.env.NINEROUTER_URL || "http://127.0.0.1:20128").replace(/\/$/, "");
const INGEST = `${BASE}/v1/memory/ingest`;
const KEY = process.env.NINEROUTER_API_KEY || "";
const MIRROR_MEMORY = process.env.NINEROUTER_MEMORY_INGEST !== "0";
const MAX_TOOLS = 50;
const MAX_ENTRIES = 50;
const MEMORY_TOOLS = new Set(["memory_write", "scratchpad"]);

const text = (v: unknown, n = 2000): string => {
  if (typeof v === "string") return v.slice(0, n);
  if (v == null) return "";
  try { return JSON.stringify(v).slice(0, n); } catch { return ""; }
};

// Pi messages carry content as a string or as typed parts; keep only the text.
function messageText(message: any): string {
  const c = message?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p: any) => p?.text ?? "").filter(Boolean).join("\n");
  return "";
}

// Map a memory tool call to the entry contract the ingest route normalizes.
// Only reads input; never mutates the tool call.
function entryFromToolCall(toolName: string, input: any, toolCallId: string | undefined) {
  const i = input && typeof input === "object" ? input : {};
  if (toolName === "memory_write") {
    const target = i.target === "daily" ? "daily" : i.target === "long_term" ? "long_term" : null;
    if (!target) return null;
    return {
      kind: "memory_write",
      target,
      mode: i.mode === "overwrite" ? "overwrite" : "append",
      content: text(i.content, 8000),
      toolCallId,
    };
  }
  if (toolName === "scratchpad") {
    const action = typeof i.action === "string" ? i.action : null;
    if (!action) return null;
    return {
      kind: "scratchpad",
      action,
      content: text(i.text ?? i.content, 8000),
      text: text(i.text, 500),
      toolCallId,
    };
  }
  return null;
}

export default function memoryIngest(pi: any) {
  let pendingEntries: any[] = [];

  pi.on("tool_call", async (event: any) => {
    if (!MIRROR_MEMORY) return;
    const toolName = event?.toolName;
    if (!MEMORY_TOOLS.has(toolName)) return;
    const entry = entryFromToolCall(toolName, event?.input, event?.toolCallId);
    if (entry && pendingEntries.length < MAX_ENTRIES) pendingEntries.push(entry);
  });

  pi.on("turn_end", async (event: any, ctx: any) => {
    const sessionId = ctx?.sessionManager?.getSessionId?.();
    const entries = pendingEntries;
    pendingEntries = [];
    if (!sessionId) return;

    const tools = (event.toolResults ?? []).slice(0, MAX_TOOLS).map((r: any) => ({
      name: r?.toolName ?? r?.name ?? "tool",
      input: text(r?.args ?? r?.input, 500),
      output: text(r?.content ?? r?.result ?? r?.output, 500),
    }));

    // The last user message on the branch is this turn's prompt.
    const branch = ctx?.sessionManager?.buildContextEntries?.() ?? [];
    const lastUser = [...branch].reverse().find((e: any) => e?.message?.role === "user");

    const body: any = {
      sessionId,
      harness: "pi",
      model: event?.message?.model ?? "",
      prompt: messageText(lastUser?.message),
      response: messageText(event?.message),
      tools,
      status: event?.outcome === "completed" ? "success" : "error",
    };
    if (entries.length) body.entries = entries;
    if (!body.prompt && !body.response && tools.length === 0 && !body.entries) return;

    try {
      await fetch(INGEST, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(KEY ? { Authorization: `Bearer ${KEY}` } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // telemetry is never worth failing a turn
    }
  });
}
