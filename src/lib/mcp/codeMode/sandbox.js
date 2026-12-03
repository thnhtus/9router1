// Sandbox selector + concurrency control + output/error redaction wrapper.
// Backends: isolated-vm (default), vm (fallback, explicit opt-in), docker (P2).

import { MAX_CONCURRENCY } from "./limits.js";

let active = 0;
const queue = [];

async function acquire() {
  if (active < MAX_CONCURRENCY) { active += 1; return; }
  await new Promise((resolve) => queue.push(resolve));
  active += 1;
}

function release() {
  active -= 1;
  const next = queue.shift();
  if (next) next();
}

function fail(code, message) {
  return { ok: false, output: "", calls: 0, durationMs: 0, truncated: false, error: { code, message } };
}

let isolatedVm = null; // { available, run }
async function loadIsolatedVm() {
  if (isolatedVm) return isolatedVm;
  try {
    const mod = await import("./backends/isolatedVmBackend.js");
    isolatedVm = { available: true, run: mod.runIsolatedVm };
  } catch (e) {
    isolatedVm = { available: false, error: String(e?.message || e) };
  }
  return isolatedVm;
}

let vmMod = null;
async function loadVm() {
  if (vmMod) return vmMod;
  try {
    const mod = await import("./backends/vmBackend.js");
    vmMod = { available: true, run: mod.runVm };
  } catch (e) {
    vmMod = { available: false, error: String(e?.message || e) };
  }
  return vmMod;
}

/**
 * @param {object} opts
 * @param {string} opts.code
 * @param {object} opts.nsSpec
 * @param {{timeoutMs:number,maxOutputChars:number,maxCallsPerRun:number}} opts.limits
 * @param {(exposed:string,args:any)=>Promise<any>} opts.callTool
 * @param {"isolated-vm"|"vm"|"docker"} [opts.backend]
 * @param {boolean} [opts.allowVm]  explicit opt-in for the vm fallback
 * @param {(text:string)=>string} [opts.redact]
 */
export async function runInSandbox({ code, nsSpec, limits, callTool, backend = "isolated-vm", allowVm = true, redact = null }) {
  const redactFn = typeof redact === "function" ? redact : (s) => s;

  if (backend === "docker") {
    return fail("SANDBOX_UNAVAILABLE", "docker backend is not implemented yet");
  }
  if (backend === "vm" && !allowVm) {
    return fail("SANDBOX_INSECURE_FOR_REMOTE", "vm backend is not allowed for remote clients; use isolated-vm");
  }

  let runner;
  if (backend === "vm") {
    const vm = await loadVm();
    if (!vm.available) return fail("SANDBOX_UNAVAILABLE", `vm backend unavailable: ${vm.error}`);
    runner = vm.run;
  } else if (backend === "isolated-vm") {
    const ivm = await loadIsolatedVm();
    if (ivm.available) {
      runner = ivm.run;
    } else if (allowVm) {
      const vm = await loadVm();
      if (!vm.available) return fail("SANDBOX_UNAVAILABLE", `isolated-vm unavailable (${ivm.error}) and vm unavailable (${vm.error})`);
      runner = vm.run;
    } else {
      return fail("SANDBOX_UNAVAILABLE", `isolated-vm unavailable: ${ivm.error}`);
    }
  } else {
    return fail("INVALID_ARGS", `unknown sandbox backend: ${backend}`);
  }

  await acquire();
  try {
    const raw = await runner({ code, nsSpec, limits, callTool });
    const out = { ...raw };
    if (typeof out.output === "string") out.output = redactFn(out.output);
    if (out.error?.message) out.error = { ...out.error, message: redactFn(String(out.error.message)) };
    return out;
  } catch (e) {
    return fail("RUNTIME_ERROR", redactFn(String(e?.message || e)));
  } finally {
    release();
  }
}

export async function sandboxAvailability() {
  const ivm = await loadIsolatedVm();
  return { "isolated-vm": { available: ivm.available, error: ivm.error || null }, vm: { available: true } };
}

export function sandboxCapacity() {
  return { active, queued: queue.length, max: MAX_CONCURRENCY };
}
