/**
 * Response cache config (opt-in). Fail-open, in-memory + optional SQLite L2.
 * Runtime overrides live on globalThis so all route bundles share them;
 * env vars remain the fallback when no runtime override is set.
 */
import { getCacheCapability } from "../providers/capabilities.js";
import { resolveProviderAlias } from "../services/model.js";

const OVERRIDE_KEY = "__9routerResponseCacheOverride";

const DEFAULT_IGNORE_FIELDS = ["user", "metadata", "prompt_cache_key"];
const VALID_CACHE_SCOPES = new Set(["per-identity", "per-model", "cross-provider", "global"]);
const VALID_L2_BACKENDS = new Set(["sqlite", "redis"]);

// Envelope version of the response cache key. The active scope is appended so
// entries written under one scope can never be served under another.
export const KEY_ENVELOPE_VERSION = 2;
export function cacheKeyVersion(scope) {
  return `${KEY_ENVELOPE_VERSION}:${scope || "per-identity"}`;
}

function parseCacheScope(v, def = "per-identity") {
  if (typeof v !== "string") return def;
  const s = v.trim().toLowerCase();
  return VALID_CACHE_SCOPES.has(s) ? s : def;
}

function parseL2Backend(v, def = "sqlite") {
  if (typeof v !== "string") return def;
  const s = v.trim().toLowerCase();
  return VALID_L2_BACKENDS.has(s) ? s : def;
}

function parseFloatClamped(v, def, min, max) {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v ?? ""));
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function parseRouteRules(v) {
  let list = v;
  if (typeof v === "string") {
    try { list = JSON.parse(v); } catch { return []; }
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    const match = r.match && typeof r.match === "object"
      ? {
          ...(r.match.provider ? { provider: String(r.match.provider).trim() } : {}),
          ...(r.match.model ? { model: String(r.match.model).trim() } : {}),
          ...(r.match.endpoint ? { endpoint: String(r.match.endpoint).trim() } : {}),
        }
      : {};
    const action = r.action === "bypass" ? "bypass" : "cache";
    const rule = {
      id: r.id ? String(r.id) : `rule-${out.length + 1}`,
      match,
      action,
    };
    if (r.scope !== undefined) rule.scope = parseCacheScope(r.scope);
    if (r.ttlMs !== undefined) rule.ttlMs = parseIntClamped(r.ttlMs, LIMITS.ttlMs.def, LIMITS.ttlMs.min, LIMITS.ttlMs.max);
    if (r.allowToolRequests !== undefined) rule.allowToolRequests = parseBool(r.allowToolRequests, false);
    out.push(rule);
  }
  return out;
}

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

// Per-provider prompt-cache override: { <providerId>: boolean }. Only explicit
// booleans are kept; anything else falls back to the global autoPromptCache.
function parseProviderOverrides(v) {
  let src = v;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (!trimmed) return {};
    try { src = JSON.parse(trimmed); } catch { return {}; }
  }
  if (!src || typeof src !== "object" || Array.isArray(src)) return {};
  const out = {};
  for (const [k, val] of Object.entries(src)) {
    // Normalise to the canonical provider id so an override saved under an
    // alias ("cmc") still applies when the request names the id ("commandcode").
    const key = resolveProviderAlias(String(k || "").trim());
    if (!key) continue;
    if (typeof val === "boolean") out[key] = val;
    else if (val === "true" || val === "false") out[key] = val === "true";
  }
  return out;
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
  if (partial.cacheScope !== undefined) next.cacheScope = parseCacheScope(partial.cacheScope);
  if (partial.compressL2 !== undefined) next.compressL2 = parseBool(partial.compressL2, true);
  if (partial.allowToolRequests !== undefined) next.allowToolRequests = parseBool(partial.allowToolRequests, false);
  if (partial.autoPromptCache !== undefined) next.autoPromptCache = parseBool(partial.autoPromptCache, true);
  if (partial.promptCacheProviderOverrides !== undefined) next.promptCacheProviderOverrides = parseProviderOverrides(partial.promptCacheProviderOverrides);
  if (partial.maskPatterns !== undefined) next.maskPatterns = parseIgnoreFields(partial.maskPatterns, []);
  if (partial.routeRules !== undefined) next.routeRules = parseRouteRules(partial.routeRules);
  if (partial.semanticEnabled !== undefined) next.semanticEnabled = parseBool(partial.semanticEnabled, false);
  if (partial.semanticThreshold !== undefined) next.semanticThreshold = parseFloatClamped(partial.semanticThreshold, 0.92, 0.5, 0.99);
  if (partial.l2Backend !== undefined) next.l2Backend = parseL2Backend(partial.l2Backend, "sqlite");
  if (partial.redisUrl !== undefined) next.redisUrl = String(partial.redisUrl || "").trim();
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
  if (settings.responseCacheScope !== undefined) partial.cacheScope = settings.responseCacheScope;
  if (settings.responseCacheCompressL2 !== undefined) partial.compressL2 = settings.responseCacheCompressL2;
  if (settings.responseCacheToolsEnabled !== undefined) partial.allowToolRequests = settings.responseCacheToolsEnabled;
  if (settings.responseCacheAutoPromptCache !== undefined) partial.autoPromptCache = settings.responseCacheAutoPromptCache;
  if (settings.responseCachePromptCacheOverrides !== undefined) partial.promptCacheProviderOverrides = settings.responseCachePromptCacheOverrides;
  if (settings.responseCacheMaskPatterns !== undefined) partial.maskPatterns = settings.responseCacheMaskPatterns;
  if (settings.responseCacheRouteRules !== undefined) partial.routeRules = settings.responseCacheRouteRules;
  if (settings.responseCacheSemanticEnabled !== undefined) partial.semanticEnabled = settings.responseCacheSemanticEnabled;
  if (settings.responseCacheSemanticThreshold !== undefined) partial.semanticThreshold = settings.responseCacheSemanticThreshold;
  if (settings.responseCacheL2Backend !== undefined) partial.l2Backend = settings.responseCacheL2Backend;
  if (settings.responseCacheRedisUrl !== undefined) partial.redisUrl = settings.responseCacheRedisUrl;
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
    cacheScope: ov?.cacheScope !== undefined ? ov.cacheScope : parseCacheScope(process.env.RESPONSE_CACHE_SCOPE, "per-identity"),
    compressL2: ov?.compressL2 !== undefined ? ov.compressL2 : parseBool(process.env.RESPONSE_CACHE_COMPRESS_L2, true),
    allowToolRequests: ov?.allowToolRequests !== undefined ? ov.allowToolRequests : parseBool(process.env.RESPONSE_CACHE_TOOLS_ENABLED, false),
    autoPromptCache: ov?.autoPromptCache !== undefined ? ov.autoPromptCache : parseBool(process.env.RESPONSE_CACHE_AUTO_PROMPT_CACHE, true),
    promptCacheProviderOverrides: ov?.promptCacheProviderOverrides !== undefined
      ? { ...ov.promptCacheProviderOverrides }
      : parseProviderOverrides(process.env.RESPONSE_CACHE_PROMPT_CACHE_OVERRIDES),
    maskPatterns: ov?.maskPatterns !== undefined ? [...ov.maskPatterns] : parseIgnoreFields(process.env.RESPONSE_CACHE_MASK_PATTERNS, []),
    routeRules: ov?.routeRules !== undefined ? ov.routeRules.map((r) => ({ ...r, match: { ...r.match } })) : parseRouteRules(process.env.RESPONSE_CACHE_ROUTE_RULES),
    semanticEnabled: ov?.semanticEnabled !== undefined ? ov.semanticEnabled : parseBool(process.env.RESPONSE_CACHE_SEMANTIC_ENABLED, false),
    semanticThreshold: ov?.semanticThreshold !== undefined ? ov.semanticThreshold : parseFloatClamped(process.env.RESPONSE_CACHE_SEMANTIC_THRESHOLD, 0.92, 0.5, 0.99),
    l2Backend: ov?.l2Backend !== undefined ? ov.l2Backend : parseL2Backend(process.env.RESPONSE_CACHE_L2_BACKEND, "sqlite"),
    redisUrl: ov?.redisUrl !== undefined ? ov.redisUrl : String(process.env.RESPONSE_CACHE_REDIS_URL || "").trim(),
  };
}

/**
 * Prompt-cache policy for one request. Precedence (clarified 2026-12-15):
 *   per-provider override > global autoPromptCache > default (true)
 * The provider id is resolved through the registry alias map, so "cmc" and
 * "commandcode" share one override.
 */
export function resolvePromptCachePolicy({ provider } = {}) {
  const capability = getCacheCapability(provider);
  const policy = getResponseCachePolicy();
  const overrides = policy.promptCacheProviderOverrides || {};
  const id = resolveProviderAlias(provider);
  const override = overrides[provider] !== undefined ? overrides[provider] : overrides[id];

  let enabled;
  let source;
  if (override !== undefined) {
    enabled = override;
    source = "provider-override";
  } else if (policy.autoPromptCache !== undefined) {
    enabled = policy.autoPromptCache;
    source = "global";
  } else {
    enabled = true;
    source = "default";
  }
  return { enabled, capability, source };
}
