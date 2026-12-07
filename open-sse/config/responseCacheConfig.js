/**
 * Response cache config (opt-in). Fail-open, in-memory only.
 * Runtime overrides live on globalThis so all route bundles share them;
 * env vars remain the fallback when no runtime override is set.
 */
const OVERRIDE_KEY = "__9routerResponseCacheOverride";

const LIMITS = {
  ttlMs: { def: 5 * 60 * 1000, min: 1000, max: 24 * 60 * 60 * 1000 },
  maxEntries: { def: 200, min: 1, max: 10000 },
  maxBodyBytes: { def: 2 * 1024 * 1024, min: 1024, max: 50 * 1024 * 1024 },
};

function parseBool(v, def = false) {
  if (typeof v === "boolean") return v;
  if (v === undefined || v === null || v === "") return def;
  const s = String(v).trim().toLowerCase();
  if (s === "1" || s === "true" || s === "yes" || s === "on") return true;
  if (s === "0" || s === "false" || s === "no" || s === "off") return false;
  return def;
}

function parseIntClamped(v, def, min, max) {
  const n = typeof v === "number" ? Math.trunc(v) : Number.parseInt(String(v ?? ""), 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

export function setResponseCacheOverride(partial) {
  if (!partial || typeof partial !== "object") return getResponseCachePolicy();
  const next = { ...(globalThis[OVERRIDE_KEY] || {}) };
  if (partial.enabled !== undefined) next.enabled = parseBool(partial.enabled, false);
  if (partial.ttlMs !== undefined) next.ttlMs = parseIntClamped(partial.ttlMs, LIMITS.ttlMs.def, LIMITS.ttlMs.min, LIMITS.ttlMs.max);
  if (partial.maxEntries !== undefined) next.maxEntries = parseIntClamped(partial.maxEntries, LIMITS.maxEntries.def, LIMITS.maxEntries.min, LIMITS.maxEntries.max);
  if (partial.maxBodyBytes !== undefined) next.maxBodyBytes = parseIntClamped(partial.maxBodyBytes, LIMITS.maxBodyBytes.def, LIMITS.maxBodyBytes.min, LIMITS.maxBodyBytes.max);
  globalThis[OVERRIDE_KEY] = next;
  return getResponseCachePolicy();
}

export function clearResponseCacheOverride() {
  globalThis[OVERRIDE_KEY] = null;
}

export function applyResponseCacheSettings(settings) {
  if (!settings || typeof settings !== "object") return null;
  const partial = {};
  if (settings.responseCacheEnabled !== undefined) partial.enabled = settings.responseCacheEnabled;
  if (settings.responseCacheTtlMs !== undefined) partial.ttlMs = settings.responseCacheTtlMs;
  if (settings.responseCacheMaxEntries !== undefined) partial.maxEntries = settings.responseCacheMaxEntries;
  if (settings.responseCacheMaxBodyBytes !== undefined) partial.maxBodyBytes = settings.responseCacheMaxBodyBytes;
  if (Object.keys(partial).length === 0) return null;
  return setResponseCacheOverride(partial);
}

export function getResponseCachePolicy() {
  const ov = globalThis[OVERRIDE_KEY];
  return {
    enabled: ov?.enabled !== undefined ? ov.enabled : parseBool(process.env.RESPONSE_CACHE_ENABLED, false),
    ttlMs: ov?.ttlMs !== undefined ? ov.ttlMs : parseIntClamped(process.env.RESPONSE_CACHE_TTL_MS, LIMITS.ttlMs.def, LIMITS.ttlMs.min, LIMITS.ttlMs.max),
    maxEntries: ov?.maxEntries !== undefined ? ov.maxEntries : parseIntClamped(process.env.RESPONSE_CACHE_MAX_ENTRIES, LIMITS.maxEntries.def, LIMITS.maxEntries.min, LIMITS.maxEntries.max),
    maxBodyBytes: ov?.maxBodyBytes !== undefined ? ov.maxBodyBytes : parseIntClamped(process.env.RESPONSE_CACHE_MAX_BODY_BYTES, LIMITS.maxBodyBytes.def, LIMITS.maxBodyBytes.min, LIMITS.maxBodyBytes.max),
  };
}
