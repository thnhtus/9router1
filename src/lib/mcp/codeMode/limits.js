// Code Mode limits + constants shared by the generator, sandbox and hub wiring.
// Values are clamped once at import time so a bad env var can never disable a guard.

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

export const CODE_MODE_DEFAULTS = Object.freeze({
  enabled: false,
  expose: "both",
  sandbox: "quickjs",
  timeoutMs: 30000,
  maxOutputChars: 50000,
  maxCallsPerRun: 64,
  storeCode: false,
});

export const CODE_MODE_BOUNDS = Object.freeze({
  timeoutMs: [1000, 300000],
  maxOutputChars: [2000, 500000],
  maxCallsPerRun: [1, 500],
});

export const API_MAX_CHARS = clampInt(process.env.MCP_CODE_MODE_API_MAX_CHARS, 4000, 100000, 24000);
export const MAX_CONCURRENCY = clampInt(process.env.MCP_CODE_MODE_MAX_CONCURRENCY, 1, 32, 4);
export const WORKER_HEAP_MB = clampInt(process.env.MCP_CODE_MODE_WORKER_HEAP_MB, 32, 512, 128);
export const ISOLATE_MEMORY_MB = clampInt(process.env.MCP_CODE_MODE_ISOLATE_MEMORY_MB, 16, 1024, 128);
export const QUICKJS_MEMORY_MB = clampInt(process.env.MCP_CODE_MODE_QUICKJS_MEMORY_MB, 16, 512, 128);
export const CHILD_HEAP_MB = clampInt(process.env.MCP_CODE_MODE_CHILD_HEAP_MB, 64, 512, 192);
export const ISOLATE_TIMEOUT_MS = clampInt(process.env.MCP_CODE_MODE_ISOLATE_TIMEOUT_MS, 100, 300000, 1000);
export const MAX_CODE_CHARS = clampInt(process.env.MCP_CODE_MODE_MAX_CODE_CHARS, 1000, 200000, 200000);
export const RUNS_PER_MINUTE = clampInt(process.env.MCP_CODE_MODE_RUNS_PER_MIN, 1, 1000, 20);
export const STORE_CODE = process.env.MCP_CODE_MODE_STORE_CODE === "1";
export const TS_STRIP = process.env.MCP_CODE_MODE_TS_STRIP !== "0";
export const TRUST_LOCAL = process.env.MCP_CODE_MODE_TRUST_LOCAL === "1";

export const CODE_FENCE_MAX_BYTES = 200000;

/** Clamp a persisted codeMode config object (never throws). */
export function normalizeCodeModeConfig(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  const [tMin, tMax] = CODE_MODE_BOUNDS.timeoutMs;
  const [oMin, oMax] = CODE_MODE_BOUNDS.maxOutputChars;
  const [cMin, cMax] = CODE_MODE_BOUNDS.maxCallsPerRun;
  const sandbox = ["quickjs", "vm", "isolated-vm", "docker"].includes(o.sandbox) ? o.sandbox : CODE_MODE_DEFAULTS.sandbox;
  return {
    enabled: o.enabled === true,
    expose: o.expose === "code_only" ? "code_only" : "both",
    sandbox,
    timeoutMs: clampInt(o.timeoutMs, tMin, tMax, CODE_MODE_DEFAULTS.timeoutMs),
    maxOutputChars: clampInt(o.maxOutputChars, oMin, oMax, CODE_MODE_DEFAULTS.maxOutputChars),
    maxCallsPerRun: clampInt(o.maxCallsPerRun, cMin, cMax, CODE_MODE_DEFAULTS.maxCallsPerRun),
    storeCode: o.storeCode === true,
  };
}

export { clampInt };
