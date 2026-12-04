// Runs Code Mode snippets inside the harness process using node:vm.
// Isolated-vm / worker isolation is the harness's job: this runtime only gives
// call-count, output, and wall-clock limits so a stray snippet cannot run forever.

import vm from "node:vm";

export const DEFAULT_RUNTIME_LIMITS = {
  timeoutMs: 30000,
  maxOutputChars: 50000,
  maxCalls: 64,
};

class CodeModeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CodeModeError";
    this.code = code;
  }
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function errorCode(err) {
  const c = err?.code;
  if (c === "LIMIT_CALLS" || c === "TIMEOUT") return c;
  return "RUNTIME_ERROR";
}

export function normalizeRuntimeLimits(raw = {}) {
  return {
    timeoutMs: clampInt(raw.timeoutMs, DEFAULT_RUNTIME_LIMITS.timeoutMs, 1000, 300000),
    maxOutputChars: clampInt(raw.maxOutputChars, DEFAULT_RUNTIME_LIMITS.maxOutputChars, 2000, 500000),
    maxCalls: clampInt(raw.maxCalls, DEFAULT_RUNTIME_LIMITS.maxCalls, 1, 500),
  };
}

export function buildMcpProxy({ nsSpec = {}, callTool, onCall }) {
  const proxy = {};
  for (const [ns, fns] of Object.entries(nsSpec || {})) {
    const bucket = {};
    for (const [fn, exposedName] of Object.entries(fns || {})) {
      bucket[fn] = async (args) => {
        onCall?.();
        return callTool(exposedName, args ?? {});
      };
    }
    proxy[ns] = bucket;
  }
  proxy.call = async (exposedName, args) => {
    onCall?.();
    return callTool(exposedName, args ?? {});
  };
  proxy.listTools = () => {
    const flat = [];
    for (const [ns, fns] of Object.entries(nsSpec || {})) {
      for (const [fn, exposedName] of Object.entries(fns || {})) flat.push({ name: exposedName, ns, fn });
    }
    return flat;
  };
  return proxy;
}

export function text(result) {
  const blocks = Array.isArray(result?.content) ? result.content : [];
  const joined = blocks
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
  return joined || (result === undefined ? "" : JSON.stringify(result));
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new CodeModeError("TIMEOUT", `run exceeded ${ms}ms`)), ms);
    timer.unref?.();
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

/**
 * @returns {{run: (code: string) => Promise<{ok:boolean, output:string, error:string|null, calls:number, durationMs:number}>}}
 */
export function createCodeModeRuntime({ callTool, nsSpec = {}, limits = {} } = {}) {
  if (typeof callTool !== "function") throw new TypeError("createCodeModeRuntime requires callTool");
  const cfg = normalizeRuntimeLimits(limits);

  async function run(code) {
    const source = typeof code === "string" ? code : "";
    if (!source.trim()) {
      return { ok: false, output: "", error: "INVALID_ARGS: code is empty", calls: 0, durationMs: 0 };
    }

    const logs = [];
    let calls = 0;
    const started = Date.now();

    const sandbox = {
      mcp: buildMcpProxy({
        nsSpec,
        callTool,
        onCall: () => {
          calls += 1;
          if (calls > cfg.maxCalls) throw new CodeModeError("LIMIT_CALLS", `too many tool calls (max ${cfg.maxCalls})`);
        },
      }),
      text,
      console: {
        log: (...args) => logs.push(args.map(String).join(" ")),
        info: (...args) => logs.push(args.map(String).join(" ")),
        warn: (...args) => logs.push(args.map(String).join(" ")),
        error: (...args) => logs.push(args.map(String).join(" ")),
      },
      setTimeout,
      clearTimeout,
      Promise,
      JSON,
      Math,
      Date,
    };

    let value;
    try {
      const script = new vm.Script(`(async () => { "use strict";\n${source}\n})()`, { filename: "run_code.js" });
      const executing = script.runInNewContext(sandbox, { timeout: cfg.timeoutMs });
      value = await withTimeout(Promise.resolve(executing), cfg.timeoutMs);
    } catch (err) {
      const durationMs = Date.now() - started;
      const code2 = errorCode(err);
      const message = String(err?.message || err);
      return { ok: false, output: "", error: `${code2}: ${message}`.slice(0, 2000), calls, durationMs };
    }

    const body = [value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value, null, 2), ...logs]
      .filter(Boolean)
      .join("\n");
    const truncated = body.length > cfg.maxOutputChars;
    return {
      ok: true,
      output: truncated ? `${body.slice(0, cfg.maxOutputChars)}\n…[truncated]` : body,
      error: null,
      calls,
      durationMs: Date.now() - started,
    };
  }

  return { run, limits: cfg };
}
