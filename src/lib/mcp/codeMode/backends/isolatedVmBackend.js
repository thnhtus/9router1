// Primary backend: isolated-vm (true V8 isolate, no Node globals, no net).
// One isolate per run, disposed afterwards. All host interaction goes through a
// single Reference that the parent validates (whitelist + budget + timeout).

import ivm from "isolated-vm";
import { ISOLATE_MEMORY_MB, ISOLATE_TIMEOUT_MS, MAX_CODE_CHARS } from "../limits.js";

const BOOTSTRAP = `
  globalThis.__logs = [];
  globalThis.__logChars = 0;
  const __fmt = (v) => {
    if (typeof v === "string") return v;
    try { return JSON.stringify(v); } catch { return String(v); }
  };
  globalThis.console = {
    log: (...a) => {
      const line = a.map(__fmt).join(" ");
      if (globalThis.__logChars + line.length > 200000) return;
      globalThis.__logChars += line.length;
      globalThis.__logs.push(line);
    },
  };
  globalThis.console.info = globalThis.console.log;
  globalThis.console.warn = globalThis.console.log;
  globalThis.console.error = globalThis.console.log;
  globalThis.text = (r) => {
    if (!r) return "";
    if (typeof r === "string") return r;
    if (Array.isArray(r.content)) {
      return r.content.map((c) => (c && typeof c.text === "string" ? c.text : "")).filter(Boolean).join("\\n");
    }
    return __fmt(r);
  };
`;

export async function runIsolatedVm({ code, nsSpec, limits, callTool }) {
  const t0 = Date.now();
  const isolate = new ivm.Isolate({ memoryLimit: ISOLATE_MEMORY_MB });
  let calls = 0;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    try { isolate.dispose(); } catch { /* already gone */ }
  };

  try {
    const context = isolate.createContextSync();
    const jail = context.global;
    jail.setSync("global", jail.derefInto());

    // Never throw across the isolate boundary: only plain {ok,code,message} objects,
    // so the child side can rebuild an Error with the correct code.
    jail.setSync("__rpc", new ivm.Reference(async (exposed, args) => {
      if (typeof exposed !== "string") return { ok: false, code: "INVALID_ARGS", message: "invalid tool name" };
      calls += 1;
      if (calls > limits.maxCallsPerRun) {
        return { ok: false, code: "LIMIT_CALLS", message: `too many tool calls (max ${limits.maxCallsPerRun})` };
      }
      try {
        const result = await callTool(exposed, args);
        return { ok: true, result };
      } catch (e) {
        return { ok: false, code: e?.code || "TOOL_ERROR", message: String(e?.message || e) };
      }
    }));

    isolate.compileScriptSync(BOOTSTRAP).runSync(context);
    isolate.compileScriptSync(isolatedSetupScript(nsSpec)).runSync(context);

    if (typeof code !== "string" || code.length === 0) {
      return { ok: false, error: { code: "INVALID_ARGS", message: "code must be a non-empty string" }, calls, durationMs: Date.now() - t0, output: "", truncated: false };
    }
    if (code.length > MAX_CODE_CHARS) {
      return { ok: false, error: { code: "INVALID_ARGS", message: `code exceeds ${MAX_CODE_CHARS} chars` }, calls, durationMs: Date.now() - t0, output: "", truncated: false };
    }

    let script;
    try {
      script = isolate.compileScriptSync(`(async () => { "use strict";
/**
 * Same typed contract: {ok, result?, error?: {code, message}}
 */\n${code}\n})()`, { filename: "run_code.js" });
    } catch (e) {
      return { ok: false, error: { code: "SYNTAX_ERROR", message: String(e?.message || e) }, calls, durationMs: Date.now() - t0, output: "", truncated: false };
    }

    let result;
    try {
      const runPromise = script.run(context, { promise: true, timeout: Math.min(limits.timeoutMs, ISOLATE_TIMEOUT_MS), copy: true });
      result = await withTimeout(runPromise, limits.timeoutMs);
    } catch (e) {
      const mapped = mapIvmError(e, limits);
      const partial = readLogs(context, limits.maxOutputChars);
      return { ok: false, error: { code: mapped.code, message: mapped.message }, calls, durationMs: Date.now() - t0, output: partial.text, truncated: partial.truncated };
    }

    const logs = readLogs(context, limits.maxOutputChars);
    const combined = [renderReturnValue(result), logs.text].filter(Boolean).join("\n");
    const { text: output, truncated } = capOutput(combined, limits.maxOutputChars);
    return { ok: true, output, calls, durationMs: Date.now() - t0, truncated: truncated || logs.truncated };
  } finally {
    dispose();
  }
}

function isolatedSetupScript(nsSpec) {
  return `
    const __spec = ${JSON.stringify(nsSpec || {})};
    const __rpcRef = globalThis.__rpc;
    globalThis.mcp = { __proto__: null };
    const __call = (exposed, args) => __rpcRef
      .apply(undefined, [exposed, args], { arguments: { copy: true }, result: { promise: true, copy: true } })
      .then((r) => {
        if (r && r.ok) return r.result;
        const e = new Error((r && r.message) || "tool call failed");
        e.code = (r && r.code) || "TOOL_ERROR";
        throw e;
      });
    for (const [ns, fns] of Object.entries(__spec)) {
      const bucket = { __proto__: null };
      for (const [fn, exposed] of Object.entries(fns)) {
        bucket[fn] = (args) => __call(exposed, args);
      }
      globalThis.mcp[ns] = bucket;
    }
    globalThis.mcp.call = (exposed, args) => __call(exposed, args);
    globalThis.mcp.listTools = async () => Object.values(__spec).flatMap((fns) => Object.keys(fns));
  `;
}

function readLogs(context, maxChars) {
  try {
    const logs = context.global.getSync("__logs", { copy: true }) || [];
    const text = Array.isArray(logs) ? logs.join("\n") : String(logs);
    return capOutput(text, maxChars);
  } catch {
    return { text: "", truncated: false };
  }
}

function renderReturnValue(result) {
  if (result === undefined || result === null) return "";
  if (typeof result === "string") return result;
  try { return JSON.stringify(result, null, 2); } catch { return String(result); }
}

function capOutput(s, maxChars) {
  const str = typeof s === "string" ? s : String(s);
  if (str.length <= maxChars) return { text: str, truncated: false };
  return { text: str.slice(0, maxChars) + "\n[truncated]", truncated: true };
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const e = new Error(`execution timed out after ${ms}ms`);
        e.code = "TIMEOUT";
        reject(e);
      }, ms);
    }),
  ]);
}

function mapIvmError(e, limits) {
  const msg = String(e?.message || e);
  if (e?.code === "TIMEOUT" || /timed out|Script execution timed out/i.test(msg)) {
    return { code: "TIMEOUT", message: `execution timed out after ${limits.timeoutMs}ms` };
  }
  if (/exhausted|memory limit|Isolate has run out/i.test(msg)) {
    return { code: "SANDBOX_OOM", message: msg };
  }
  if (e?.code === "LIMIT_CALLS") return { code: "LIMIT_CALLS", message: msg };
  return { code: "RUNTIME_ERROR", message: msg };
}
