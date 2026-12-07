/**
 * Response cache config (opt-in). Fail-open, in-memory + optional SQLite L2.
 * Runtime overrides live on globalThis so all route bundles share them;
 * env vars remain the fallback when no runtime override is set.
 */
const OVERRIDE_KEY = "__9routerResponseCacheOverride";

const DEFAULT_IGNORE_FIELDS = ["user", "metadata", "prompt_cache_key"];

const LIMITS = {
  ttlMs: { def: 5 * 60 * 1000, min: 1000, max: 24 * 60 * 60 * 1000 },
  maxEntries: { def: 200, min: 1, max: 10000 },
  maxBodyBytes: { def: 2 * 1024 * 1024, min: 1024, max: 50 * 1024 * 1024 },
  maxDiskBytes: { def: 50 * 1024 * 1024, min: 1024 * 1024, max: 512 * 1024 * 1024 },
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

function parseIgnoreFields(v, def = DEFAULT_IGNORE_FIELDS) {
  if (Array.isArray(v)) {
    return v.map((s) => String(s || "").trim()).filter(Boolean);
  }
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map((s) => String(s || "").trim()).filter(Boolean);
      } catch { /* fall through to comma split */ }
    }
    return trimmed.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return [...def];
}

export function setResponseCacheOverride(partial) {
  if (!partial || typeof partial !== "object") return getResponseCachePolicy();
  const next = { ...(globalThis[OVERRIDE_KEY] || {}) };
  if (partial.enabled !== undefined) next.enabled = parseBool(partial.enabled, false);
  if (partial.ttlMs !== undefined) next.ttlMs = parseIntClamped(partial.ttlMs, LIMITS.ttlMs.def, LIMITS.ttlMs.min, LIMITS.ttlMs.max);
  if (partial.maxEntries !== undefined) next.maxEntries = parseIntClamped(partial.maxEntries, LIMITS.maxEntries.def, LIMITS.maxEntries.min, LIMITS.maxEntries.max);
  if (partial.maxBodyBytes !== undefined) next.maxBodyBytes = parseIntClamped(partial.maxBodyBytes, LIMITS.maxBodyBytes.def, LIMITS.maxBodyBytes.min, LIMITS.maxBodyBytes.max);
  if (partial.streamEnabled !== undefined) next.streamEnabled = parseBool(partial.streamEnabled, true);
  if (partial.singleflightEnabled !== undefined) next.singleflightEnabled = parseBool(partial.singleflightEnabled, true);
  if (partial.l2Enabled !== undefined) next.l2Enabled = parseBool(partial.l2Enabled, true);
  if (partial.maxDiskBytes !== undefined) next.maxDiskBytes = parseIntClamped(partial.maxDiskBytes, LIMITS.maxDiskBytes.def, LIMITS.maxDiskBytes.min, LIMITS.maxDiskBytes.max);
  if (partial.ignoreFields !== undefined) next.ignoreFields = parseIgnoreFields(partial.ignoreFields);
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
  if (settings.responseCacheStreamEnabled !== undefined) partial.streamEnabled = settings.responseCacheStreamEnabled;
  if (settings.responseCacheSingleflightEnabled !== undefined) partial.singleflightEnabled = settings.responseCacheSingleflightEnabled;
  if (settings.responseCacheL2Enabled !== undefined) partial.l2Enabled = settings.responseCacheL2Enabled;
  if (settings.responseCacheMaxDiskBytes !== undefined) partial.maxDiskBytes = settings.responseCacheMaxDiskBytes;
  if (settings.responseCacheIgnoreFields !== undefined) partial.ignoreFields = settings.responseCacheIgnoreFields;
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
    streamEnabled: ov?.streamEnabled !== undefined ? ov.streamEnabled : parseBool(process.env.RESPONSE_CACHE_STREAM_ENABLED, true),
    singleflightEnabled: ov?.singleflightEnabled !== undefined ? ov.singleflightEnabled : parseBool(process.env.RESPONSE_CACHE_SINGLEFLIGHT_ENABLED, true),
    l2Enabled: ov?.l2Enabled !== undefined ? ov.l2Enabled : parseBool(process.env.RESPONSE_CACHE_L2_ENABLED, true),
    maxDiskBytes: ov?.maxDiskBytes !== undefined ? ov.maxDiskBytes : parseIntClamped(process.env.RESPONSE_CACHE_MAX_DISK_BYTES, LIMITS.maxDiskBytes.def, LIMITS.maxDiskBytes.min, LIMITS.maxDiskBytes.max),
    ignoreFields: ov?.ignoreFields !== undefined ? [...ov.ignoreFields] : parseIgnoreFields(process.env.RESPONSE_CACHE_IGNORE_FIELDS),
  };
}
