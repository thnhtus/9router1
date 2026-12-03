// Fallback backend: worker_threads + node:vm.
// Fault isolation only (loops/OOM/crash), NOT a security boundary — see
// docs/code-mode/03-sandbox-runtime.md §5.1 and 08-security-hardening.md.

import { Worker } from "node:worker_threads";
import { SANDBOX_WORKER_SOURCE } from "../sandboxWorkerSource.js";
import { WORKER_HEAP_MB } from "../limits.js";

export async function runVm({ code, nsSpec, limits, callTool }) {
  const t0 = Date.now();
  let calls = 0;
  const worker = new Worker(SANDBOX_WORKER_SOURCE, {
    eval: true,
    resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
  });

  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const finish = async (res) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { await worker.terminate(); } catch { /* already gone */ }
      resolve({ ...res, calls: res.calls ?? calls, durationMs: Date.now() - t0 });
    };

    timer = setTimeout(() => {
      finish({ ok: false, output: "", error: { code: "TIMEOUT", message: `execution timed out after ${limits.timeoutMs}ms` }, truncated: false });
    }, limits.timeoutMs);

    worker.on("message", async (m) => {
      if (!m || typeof m !== "object") return;
      if (m.type === "call") {
        calls += 1;
        try {
          const result = await callTool(m.exposed, m.args);
          worker.postMessage({ type: "callResult", id: m.id, ok: true, result });
        } catch (e) {
          worker.postMessage({ type: "callResult", id: m.id, ok: false, error: { code: e?.code || "TOOL_ERROR", message: String(e?.message || e) } });
        }
        return;
      }
      if (m.type === "done") {
        finish({ ok: true, output: m.output || "", calls: m.calls ?? calls, truncated: !!m.truncated });
        return;
      }
      if (m.type === "fail") {
        finish({ ok: false, output: m.output || "", error: m.error, calls: m.calls ?? calls, truncated: false });
      }
    });
    worker.on("error", (err) => {
      const msg = String(err?.message || err);
      const code = /memory|heap/i.test(msg) ? "SANDBOX_OOM" : "RUNTIME_ERROR";
      finish({ ok: false, output: "", error: { code, message: msg }, truncated: false });
    });
    worker.on("exit", (exitCode) => {
      if (exitCode !== 0) {
        finish({ ok: false, output: "", error: { code: "SANDBOX_OOM", message: `worker exited with code ${exitCode}` }, truncated: false });
      }
    });

    worker.postMessage({ type: "run", code, nsSpec, limits });
  });
}
