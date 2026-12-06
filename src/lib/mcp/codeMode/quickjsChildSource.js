// Child-process runner source (executed via `node -e`) for QuickJS-WASM sandbox.
// Embedded as a string so Next.js standalone / webpack tracing never drops it.

export const FRAME_PREFIX = "__9R_CM__";

export const QUICKJS_CHILD_SOURCE = String.raw`
const { pathToFileURL } = require("node:url");

const FRAME_PREFIX = "__9R_CM__";
const send = (obj) => {
  process.stdout.write(FRAME_PREFIX + JSON.stringify(obj) + "\n");
};

let settled = false;
let runtime = null;
let vm = null;
let calls = 0;
let nextCallId = 1;
const pending = new Map();
let activeLimits = { timeoutMs: 30000, maxOutputChars: 50000, maxCallsPerRun: 64 };

function finishExit() {
  settled = true;
  for (const d of pending.values()) {
    try { d.dispose(); } catch {}
  }
  pending.clear();
  process.exitCode = 0;
  setImmediate(() => process.exit(0));
}

function capOutput(s, maxChars) {
  const str = typeof s === "string" ? s : String(s ?? "");
  if (str.length <= maxChars) return { text: str, truncated: false };
  return { text: str.slice(0, maxChars) + "\n[truncated]", truncated: true };
}

function classifyError(err) {
  const raw = err && typeof err === "object" ? err : { message: String(err) };
  const name = String(raw.name || "");
  const msg = String(raw.message || raw);
  if (name === "SyntaxError" || /^SyntaxError:/i.test(msg)) {
    return { code: "SYNTAX_ERROR", message: msg };
  }
  if (/interrupted/i.test(msg)) {
    return { code: "TIMEOUT", message: "execution timed out after " + activeLimits.timeoutMs + "ms" };
  }
  if (/out of memory/i.test(msg)) {
    return { code: "SANDBOX_OOM", message: msg };
  }
  return { code: raw.code || "RUNTIME_ERROR", message: msg };
}

function readGuestLogs() {
  if (!vm) return "";
  try {
    const res = vm.evalCode("Array.isArray(globalThis.__logs) ? globalThis.__logs.join('\\n') : ''");
    if (res.error) { res.error.dispose(); return ""; }
    const s = vm.getString(res.value);
    res.value.dispose();
    return s;
  } catch {
    return "";
  }
}

function drainJobs() {
  if (!runtime || settled) return;
  try {
    while (!settled && runtime.hasPendingJob()) {
      const r = runtime.executePendingJobs(16);
      if (r.error) {
        const dumped = vm.dump(r.error);
        r.error.dispose();
        const mapped = classifyError(dumped);
        const logs = capOutput(readGuestLogs(), activeLimits.maxOutputChars);
        send({ type: "fail", output: logs.text, truncated: logs.truncated, calls, error: mapped });
        finishExit();
        return;
      }
    }
  } catch (e) {
    const mapped = classifyError(e);
    const logs = capOutput(readGuestLogs(), activeLimits.maxOutputChars);
    send({ type: "fail", output: logs.text, truncated: logs.truncated, calls, error: mapped });
    finishExit();
  }
}

function bootstrapScript(nsSpec) {
  return [
    "globalThis.__logs = [];",
    "globalThis.__logChars = 0;",
    "const __fmt = (v) => {",
    "  if (typeof v === 'string') return v;",
    "  try { return JSON.stringify(v); } catch { return String(v); }",
    "};",
    "globalThis.__renderVal = (v) => {",
    "  if (v === undefined || v === null) return '';",
    "  if (typeof v === 'string') return v;",
    "  try { return JSON.stringify(v, null, 2); } catch { return String(v); }",
    "};",
    "globalThis.console = {",
    "  log: (...a) => {",
    "    const line = a.map(__fmt).join(' ');",
    "    if (globalThis.__logChars + line.length > 200000) return;",
    "    globalThis.__logChars += line.length;",
    "    globalThis.__logs.push(line);",
    "  },",
    "};",
    "globalThis.console.info = globalThis.console.log;",
    "globalThis.console.warn = globalThis.console.log;",
    "globalThis.console.error = globalThis.console.log;",
    "globalThis.text = (r) => {",
    "  if (!r) return '';",
    "  if (typeof r === 'string') return r;",
    "  if (Array.isArray(r.content)) {",
    "    return r.content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).filter(Boolean).join('\\n');",
    "  }",
    "  return __fmt(r);",
    "};",
    "const __spec = " + JSON.stringify(nsSpec || {}) + ";",
    "globalThis.mcp = { __proto__: null };",
    "const __call = (exposed, args) => {",
    "  const payload = JSON.stringify(args === undefined ? {} : args);",
    "  return globalThis.__hostCall(String(exposed), payload).then((raw) => {",
    "    const r = JSON.parse(raw);",
    "    if (r && r.ok) return r.result;",
    "    const e = new Error((r && r.message) || 'tool call failed');",
    "    e.code = (r && r.code) || 'TOOL_ERROR';",
    "    throw e;",
    "  });",
    "};",
    "for (const [ns, fns] of Object.entries(__spec)) {",
    "  const bucket = { __proto__: null };",
    "  for (const [fn, exposed] of Object.entries(fns)) {",
    "    bucket[fn] = (args) => __call(exposed, args);",
    "  }",
    "  globalThis.mcp[ns] = bucket;",
    "}",
    "globalThis.mcp.call = (exposed, args) => __call(exposed, args);",
    "globalThis.mcp.listTools = async () => Object.values(__spec).flatMap((fns) => Object.keys(fns));",
  ].join("\n");
}

async function handleRun(msg) {
  activeLimits = msg.limits || activeLimits;
  const coreMod = await import(pathToFileURL(msg.corePath).href);
  const wasmMod = await import(pathToFileURL(msg.wasmPath).href);
  const newModule = coreMod.newQuickJSWASMModuleFromVariant || coreMod.default?.newQuickJSWASMModuleFromVariant;
  const variant = wasmMod.default || wasmMod;
  const QuickJS = await newModule(variant);

  runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit((msg.memoryMb || 128) * 1024 * 1024);
  runtime.setMaxStackSize(1024 * 1024);
  const deadline = Date.now() + (activeLimits.timeoutMs || 30000);
  runtime.setInterruptHandler(() => Date.now() > deadline);

  vm = runtime.newContext();

  const hostCallFn = vm.newFunction("__hostCall", (exposedHandle, argsJsonHandle) => {
    const exposed = vm.getString(exposedHandle);
    const argsJson = vm.getString(argsJsonHandle);
    let args = {};
    try { args = JSON.parse(argsJson); } catch {}

    calls += 1;
    if (calls > activeLimits.maxCallsPerRun) {
      const deferred = vm.newPromise();
      const s = vm.newString(JSON.stringify({
        ok: false,
        code: "LIMIT_CALLS",
        message: "too many tool calls (max " + activeLimits.maxCallsPerRun + ")",
      }));
      deferred.resolve(s);
      s.dispose();
      const handle = deferred.handle.dup();
      deferred.dispose();
      setImmediate(drainJobs);
      return handle;
    }

    const id = nextCallId++;
    const deferred = vm.newPromise();
    pending.set(id, deferred);
    send({ type: "call", id, exposed, args });
    return deferred.handle.dup();
  });
  vm.setProp(vm.global, "__hostCall", hostCallFn);
  hostCallFn.dispose();

  const hostFinishFn = vm.newFunction("__hostFinish", (payloadHandle) => {
    if (settled) return;
    let payload = {};
    try { payload = JSON.parse(vm.getString(payloadHandle)); } catch {}
    const logsText = Array.isArray(payload.logs) ? payload.logs.join("\n") : "";
    if (payload.ok) {
      const combined = [payload.value || "", logsText].filter(Boolean).join("\n");
      const capped = capOutput(combined, activeLimits.maxOutputChars);
      send({ type: "done", output: capped.text, calls, truncated: capped.truncated });
    } else {
      const capped = capOutput(logsText, activeLimits.maxOutputChars);
      send({
        type: "fail",
        output: capped.text,
        truncated: capped.truncated,
        calls,
        error: { code: payload.code || "RUNTIME_ERROR", message: payload.message || "execution failed" },
      });
    }
    finishExit();
  });
  vm.setProp(vm.global, "__hostFinish", hostFinishFn);
  hostFinishFn.dispose();

  const bootRes = vm.evalCode(bootstrapScript(msg.nsSpec), "bootstrap.js");
  if (bootRes.error) {
    const dumped = vm.dump(bootRes.error);
    bootRes.error.dispose();
    send({ type: "fail", output: "", truncated: false, calls, error: classifyError(dumped) });
    finishExit();
    return;
  }
  bootRes.value.dispose();

  const wrapped =
    "(async () => { \"use strict\";\n" +
    msg.code +
    "\n})().then(" +
    "(val) => __hostFinish(JSON.stringify({ ok: true, value: globalThis.__renderVal(val), logs: globalThis.__logs })), " +
    "(err) => __hostFinish(JSON.stringify({ ok: false, code: (err && err.code) || 'RUNTIME_ERROR', message: (err && (err.message || String(err))) || 'execution failed', logs: globalThis.__logs }))" +
    ");";

  const evalRes = vm.evalCode(wrapped, "run_code.js");
  if (evalRes.error) {
    const dumped = vm.dump(evalRes.error);
    evalRes.error.dispose();
    const mapped = classifyError(dumped);
    const logs = capOutput(readGuestLogs(), activeLimits.maxOutputChars);
    send({ type: "fail", output: logs.text, truncated: logs.truncated, calls, error: mapped });
    finishExit();
    return;
  }
  evalRes.value.dispose();
  drainJobs();
}

function handleCallResult(m) {
  if (settled || !vm) return;
  const deferred = pending.get(m.id);
  if (!deferred) return;
  pending.delete(m.id);

  const json = m.ok
    ? JSON.stringify({ ok: true, result: m.result })
    : JSON.stringify({
        ok: false,
        code: (m.error && m.error.code) || "TOOL_ERROR",
        message: (m.error && m.error.message) || "tool call failed",
      });
  const s = vm.newString(json);
  deferred.resolve(s);
  s.dispose();
  deferred.dispose();
  drainJobs();
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === "run") {
      handleRun(msg).catch((e) => {
        if (!settled) {
          send({ type: "fail", output: "", truncated: false, calls, error: classifyError(e) });
          finishExit();
        }
      });
    } else if (msg.type === "callResult") {
      handleCallResult(msg);
    }
  }
});
`;
