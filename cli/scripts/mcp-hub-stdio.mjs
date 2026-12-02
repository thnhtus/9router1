#!/usr/bin/env node
// Thin zero-dependency stdio <-> Streamable HTTP proxy for 9Router MCP Hub.
// Usage:
//   node cli/scripts/mcp-hub-stdio.mjs --url http://127.0.0.1:20128/mcp [--api-key sk-...]
// Env fallbacks: NINEROUTER_MCP_URL, NINEROUTER_API_KEY

import readline from "node:readline";

function parseArgs(argv) {
  const out = {
    url: process.env.NINEROUTER_MCP_URL || "http://127.0.0.1:20128/mcp",
    apiKey: process.env.NINEROUTER_API_KEY || "",
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if ((a === "--url" || a === "-u") && argv[i + 1]) {
      out.url = argv[++i];
    } else if (a.startsWith("--url=")) {
      out.url = a.slice(6);
    } else if ((a === "--api-key" || a === "-k") && argv[i + 1]) {
      out.apiKey = argv[++i];
    } else if (a.startsWith("--api-key=")) {
      out.apiKey = a.slice(10);
    }
  }
  return out;
}

const config = parseArgs(process.argv);
let sessionId = null;
let sseAbort = null;
let closing = false;

function buildHeaders(extra = {}) {
  const h = {
    Accept: "application/json, text/event-stream",
    ...extra,
  };
  if (config.apiKey) h.Authorization = `Bearer ${config.apiKey}`;
  if (sessionId) h["Mcp-Session-Id"] = sessionId;
  return h;
}

function writeStdout(obj) {
  try {
    process.stdout.write(`${typeof obj === "string" ? obj : JSON.stringify(obj)}\n`);
  } catch {
    /* ignore broken pipe */
  }
}

async function startSseListener() {
  if (!sessionId || sseAbort || closing) return;
  sseAbort = new AbortController();
  try {
    const res = await fetch(config.url, {
      method: "GET",
      headers: buildHeaders({ Accept: "text/event-stream" }),
      signal: sseAbort.signal,
    });
    if (!res.ok || !res.body) return;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (!closing) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.startsWith("data:")) {
          const payload = line.slice(5).trim();
          if (payload) writeStdout(payload);
        }
      }
    }
  } catch {
    /* reconnect not required unless active */
  } finally {
    sseAbort = null;
  }
}

async function forwardMessage(rawLine) {
  let msg;
  try {
    msg = JSON.parse(rawLine);
  } catch {
    writeStdout({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }

  try {
    const res = await fetch(config.url, {
      method: "POST",
      headers: buildHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(msg),
    });

    const newSid = res.headers.get("mcp-session-id");
    if (newSid && newSid !== sessionId) {
      sessionId = newSid;
      startSseListener().catch(() => {});
    }

    if (res.status === 202) return;

    const ct = res.headers.get("content-type") || "";
    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      if (msg?.id !== undefined) {
        writeStdout({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32000, message: `HTTP ${res.status}: ${errText}` },
        });
      }
      return;
    }

    if (ct.includes("text/event-stream")) {
      const text = await res.text();
      for (const line of text.split("\n")) {
        if (line.startsWith("data:")) {
          const data = line.slice(5).trim();
          if (data) writeStdout(data);
        }
      }
    } else {
      const text = await res.text();
      if (text.trim()) writeStdout(text.trim());
    }
  } catch (err) {
    if (msg?.id !== undefined) {
      writeStdout({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32000, message: `9Router MCP Hub unreachable (${config.url}): ${err.message}` },
      });
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const pending = new Set();

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const p = forwardMessage(trimmed).finally(() => pending.delete(p));
  pending.add(p);
});

async function shutdown() {
  if (closing) return;
  closing = true;
  if (sseAbort) sseAbort.abort();
  await Promise.allSettled([...pending]);
  if (sessionId) {
    await fetch(config.url, { method: "DELETE", headers: buildHeaders() }).catch(() => {});
  }
  process.exit(0);
}

rl.on("close", () => {
  shutdown().catch(() => process.exit(0));
});
process.on("SIGINT", () => shutdown().catch(() => process.exit(0)));
process.on("SIGTERM", () => shutdown().catch(() => process.exit(0)));
