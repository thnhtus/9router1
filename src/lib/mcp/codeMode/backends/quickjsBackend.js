// Primary cross-platform backend: QuickJS-WASM inside an isolated Node child process.
// Zero native C++ addons, clean env (no host secrets), OS process isolation, hard SIGKILL timeout.

import { spawn } from "node:child_process";
import nodeModule from "node:module";
import path from "node:path";
import { CHILD_HEAP_MB, MAX_CODE_CHARS, QUICKJS_MEMORY_MB } from "../limits.js";
import { FRAME_PREFIX, QUICKJS_CHILD_SOURCE } from "../quickjsChildSource.js";

function resolvePackagePaths() {
  const makeRequire = nodeModule["createRequire"];
  const candidates = [];
  if (process.argv[1]) candidates.push(path.resolve(process.argv[1]));
  candidates.push(path.join(process.cwd(), "package.json"));
  for (const anchor of candidates) {
    try {
      const req = makeRequire(anchor);
      return {
        corePath: req.resolve("quickjs-emscripten-core"),
        wasmPath: req.resolve("@jitl/quickjs-wasmfile-release-sync"),
      };
    } catch {
      // try next anchor
    }
  }
  return null;
}

let availability = null;

/** Verify QuickJS-WASM packages are installed and resolvable at runtime. */
export async function checkQuickjsAvailable() {
  if (availability) return availability;
  try {
    // Static imports allow Next.js standalone tracing (@vercel/nft) to include both packages.
    await import("quickjs-emscripten-core");
    await import("@jitl/quickjs-wasmfile-release-sync");
    const paths = resolvePackagePaths();
    if (!paths) throw new Error("Unable to resolve QuickJS package paths");
    availability = { available: true, ...paths };
  } catch (e) {
    availability = { available: false, error: String(e?.message || e) };
  }
  return availability;
}

export async function runQuickjs({ code, nsSpec, limits, callTool }) {
  const t0 = Date.now();
  if (typeof code !== "string" || code.length === 0) {
    return { ok: false, output: "", calls: 0, durationMs: Date.now() - t0, truncated: false, error: { code: "INVALID_ARGS", message: "code must be a non-empty string" } };
  }
  if (code.length > MAX_CODE_CHARS) {
    return { ok: false, output: "", calls: 0, durationMs: Date.now() - t0, truncated: false, error: { code: "INVALID_ARGS", message: `code exceeds ${MAX_CODE_CHARS} characters` } };
  }

  const avail = await checkQuickjsAvailable();
  if (!avail.available) {
    return { ok: false, output: "", calls: 0, durationMs: Date.now() - t0, truncated: false, error: { code: "SANDBOX_UNAVAILABLE", message: avail.error } };
  }

  const childEnv = process.platform === "win32" && process.env.SystemRoot
    ? { SystemRoot: process.env.SystemRoot }
    : {};

  const child = spawn(
    process.execPath,
    [`--max-old-space-size=${CHILD_HEAP_MB}`, "-e", QUICKJS_CHILD_SOURCE],
    { stdio: ["pipe", "pipe", "pipe"], env: childEnv, windowsHide: true }
  );

  let calls = 0;
  let settled = false;
  let timer = null;
  let stdoutBuf = "";
  let stderrBuf = "";

  const writeLine = (obj) => {
    if (!child.stdin || child.stdin.destroyed || child.stdin.writableEnded) return;
    try { child.stdin.write(JSON.stringify(obj) + "\n"); } catch { /* child gone */ }
  };

  return new Promise((resolve) => {
    const finish = (res) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      } catch { /* already gone */ }
      try { child.stdin?.destroy(); } catch {}
      try { child.stdout?.destroy(); } catch {}
      try { child.stderr?.destroy(); } catch {}
      resolve({ ...res, calls: res.calls ?? calls, durationMs: Date.now() - t0 });
    };

    timer = setTimeout(() => {
      finish({
        ok: false,
        output: "",
        truncated: false,
        error: { code: "TIMEOUT", message: `execution timed out after ${limits.timeoutMs}ms` },
      });
    }, limits.timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk;
      let nl;
      while ((nl = stdoutBuf.indexOf("\n")) !== -1) {
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (!line.startsWith(FRAME_PREFIX)) continue;
        let m;
        try { m = JSON.parse(line.slice(FRAME_PREFIX.length)); } catch { continue; }

        if (m.type === "call") {
          calls += 1;
          Promise.resolve(callTool(m.exposed, m.args)).then(
            (result) => writeLine({ type: "callResult", id: m.id, ok: true, result }),
            (e) => writeLine({
              type: "callResult",
              id: m.id,
              ok: false,
              error: { code: e?.code || "TOOL_ERROR", message: String(e?.message || e) },
            })
          );
        } else if (m.type === "done") {
          finish({ ok: true, output: m.output || "", calls: m.calls ?? calls, truncated: !!m.truncated });
          return;
        } else if (m.type === "fail") {
          finish({
            ok: false,
            output: m.output || "",
            calls: m.calls ?? calls,
            truncated: !!m.truncated,
            error: m.error || { code: "RUNTIME_ERROR", message: "execution failed" },
          });
          return;
        }
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      if (stderrBuf.length < 4096) stderrBuf += chunk.slice(0, 4096 - stderrBuf.length);
    });

    child.on("error", (err) => {
      finish({ ok: false, output: "", truncated: false, error: { code: "RUNTIME_ERROR", message: String(err?.message || err) } });
    });

    child.on("exit", (exitCode, signal) => {
      if (settled) return;
      const oom = /out of memory|heap|Allocation failed/i.test(stderrBuf) || signal === "SIGABRT";
      const msg = stderrBuf.trim() || `sandbox process exited (${signal || exitCode})`;
      finish({
        ok: false,
        output: "",
        truncated: false,
        error: { code: oom ? "SANDBOX_OOM" : "RUNTIME_ERROR", message: msg },
      });
    });

    writeLine({
      type: "run",
      code,
      nsSpec,
      limits,
      corePath: avail.corePath,
      wasmPath: avail.wasmPath,
      memoryMb: QUICKJS_MEMORY_MB,
    });
  });
}
