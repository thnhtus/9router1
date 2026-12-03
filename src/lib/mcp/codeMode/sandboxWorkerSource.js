// Worker source as a string: avoids Next/webpack/standalone tracing problems.
// NOTE: worker_threads + node:vm are NOT a security boundary (verified on
// Node v22.23.1: a worker can require('net') and reach the network). This
// backend is a fallback for localhost-only usage where isolated-vm cannot build.

export const SANDBOX_WORKER_SOURCE = String.raw`
const { parentPort } = require("node:worker_threads");
const vm = require("node:vm");

let nextCallId = 1;
const pending = new Map();
let callsMade = 0;
let limits = { maxCallsPerRun: 64, maxOutputChars: 50000 };

function fmt(v) {
  if (typeof v === "string") return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

parentPort.on("message", (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "callResult") {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else { const e = new Error(msg.error && msg.error.message || "tool call failed"); e.code = msg.error && msg.error.code || "TOOL_ERROR"; p.reject(e); }
    return;
  }
  if (msg.type !== "run") return;
  limits = msg.limits || limits;
  runCode(msg.code, msg.nsSpec || {}).then(
    (r) => parentPort.postMessage({ type: "done", output: r.output, calls: callsMade, truncated: r.truncated }),
    (e) => parentPort.postMessage({ type: "fail", output: "", calls: callsMade, error: { code: e && e.code || "RUNTIME_ERROR", message: String(e && e.message || e) } })
  );
});

function rpc(exposed, args) {
  return new Promise((resolve, reject) => {
    callsMade += 1;
    if (callsMade > limits.maxCallsPerRun) {
      const e = new Error("too many tool calls (max " + limits.maxCallsPerRun + ")");
      e.code = "LIMIT_CALLS";
      reject(e);
      return;
    }
    const id = nextCallId++;
    pending.set(id, { resolve, reject });
    parentPort.postMessage({ type: "call", id, exposed, args });
  });
}

function buildMcp(nsSpec) {
  const mcp = Object.create(null);
  for (const ns of Object.keys(nsSpec)) {
    const bucket = Object.create(null);
    for (const fn of Object.keys(nsSpec[ns])) {
      const exposed = nsSpec[ns][fn];
      bucket[fn] = (args) => rpc(exposed, args);
    }
    mcp[ns] = bucket;
  }
  mcp.call = (exposed, args) => rpc(exposed, args);
  mcp.listTools = async () => Object.values(nsSpec).flatMap((f) => Object.keys(f));
  return mcp;
}

async function runCode(code, nsSpec) {
  const logs = [];
  let logChars = 0;
  const console = {
    log: (...a) => { const line = a.map(fmt).join(" "); if (logChars + line.length > 200000) return; logChars += line.length; logs.push(line); },
    info: (...a) => console.log(...a),
    warn: (...a) => console.log(...a),
    error: (...a) => console.log(...a),
  };
  const text = (r) => {
    if (!r) return "";
    if (typeof r === "string") return r;
    if (Array.isArray(r.content)) return r.content.map((c) => (c && typeof c.text === "string" ? c.text : "")).filter(Boolean).join("\n");
    return fmt(r);
  };
  const sandbox = vm.createContext({ mcp: buildMcp(nsSpec), console, text, __proto__: null });

  let script;
  try {
    script = new vm.Script("(async () => { \"use strict\";\n" + code + "\n})()", { filename: "run_code.js" });
  } catch (e) {
    const err = new Error(String(e && e.message || e)); err.code = "SYNTAX_ERROR"; throw err;
  }
  const result = await script.runInContext(sandbox, { timeout: Math.max(1, Math.min(limits.timeoutMs || 30000, 1000)) });
  const ret = await result;
  const combined = [ret === undefined || ret === null ? "" : (typeof ret === "string" ? ret : fmt(ret)), logs.join("\n")].filter(Boolean).join("\n");
  if (combined.length > limits.maxOutputChars) {
    return { output: combined.slice(0, limits.maxOutputChars) + "\n[truncated]", truncated: true };
  }
  return { output: combined, truncated: false };
}
`;
