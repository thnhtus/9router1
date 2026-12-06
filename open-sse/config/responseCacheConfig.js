/**
 * Response cache config (opt-in). Fail-open, in-memory only.
 * Env vars are read once at module load (process restart applies changes).
 */
function parseBool(v, def = false) {
  if (v === undefined || v === null || v === "") return def;
  const s = String(v).trim().toLowerCase();
  if (s === "1" || s === "true" || s === "yes" || s === "on") return true;
  if (s === "0" || s === "false" || s === "no" || s === "off") return false;
  return def;
}

function parseIntClamped(v, def, min, max) {
  const n = Number.parseInt(String(v ?? ""), 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

export function getResponseCachePolicy() {
  return {
    enabled: parseBool(process.env.RESPONSE_CACHE_ENABLED, false),
    ttlMs: parseIntClamped(process.env.RESPONSE_CACHE_TTL_MS, 5 * 60 * 1000, 1000, 24 * 60 * 60 * 1000),
    maxEntries: parseIntClamped(process.env.RESPONSE_CACHE_MAX_ENTRIES, 200, 1, 10000),
    maxBodyBytes: parseIntClamped(process.env.RESPONSE_CACHE_MAX_BODY_BYTES, 2 * 1024 * 1024, 1024, 50 * 1024 * 1024),
  };
}
