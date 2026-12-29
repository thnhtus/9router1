import crypto from "crypto";
import { getResponseCachePolicy, cacheKeyVersion } from "../config/responseCacheConfig.js";
import { FORMATS } from "../translator/formats.js";

const STATE_KEY = "__9routerResponseCacheState";
const STORE_KEY = "__9routerResponseCacheStore";
const EMBEDDER_KEY = "__9routerResponseCacheEmbedder";

const MASK_PRESETS = {
  iso_timestamp: /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g,
  uuid: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  hex_id: /\b[0-9a-f]{16,64}\b/gi,
};

function compileMaskPatterns(patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return [];
  const compiled = [];
  for (const p of patterns) {
    if (!p || typeof p !== "string") continue;
    const trimmed = p.trim();
    if (!trimmed) continue;
    if (MASK_PRESETS[trimmed]) {
      compiled.push({ re: MASK_PRESETS[trimmed], tag: `<${trimmed.toUpperCase()}>` });
    } else {
      try {
        compiled.push({ re: new RegExp(trimmed, "g"), tag: "<MASK>" });
      } catch { /* fail-open on invalid regex */ }
    }
  }
  return compiled;
}

export function applyMaskPatterns(value, compiledMasks) {
  if (!compiledMasks || compiledMasks.length === 0) return value;
  if (typeof value === "string") {
    let s = value;
    for (const { re, tag } of compiledMasks) {
      s = s.replace(re, tag);
    }
    return s;
  }
  if (Array.isArray(value)) return value.map((v) => applyMaskPatterns(v, compiledMasks));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = applyMaskPatterns(v, compiledMasks);
    }
    return out;
  }
  return value;
}

function wildcardMatch(pattern, value) {
  if (!pattern) return true;
  const p = String(pattern).trim().toLowerCase();
  const v = String(value || "").trim().toLowerCase();
  if (!p || p === "*") return true;
  if (!p.includes("*")) return p === v;
  const escaped = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  try {
    return new RegExp(`^${escaped}$`).test(v);
  } catch {
    return false;
  }
}

export function resolveEffectiveCachePolicy({ provider = "", model = "", endpoint = "" } = {}) {
  const base = getResponseCachePolicy();
  const rules = Array.isArray(base.routeRules) ? base.routeRules : [];
  for (const rule of rules) {
    const m = rule?.match || {};
    if (m.provider && !wildcardMatch(m.provider, provider)) continue;
    if (m.model && !wildcardMatch(m.model, model)) continue;
    if (m.endpoint && !wildcardMatch(m.endpoint, endpoint)) continue;
    if (rule.action === "bypass") {
      return { ...base, enabled: false, routeBypassed: true, matchedRuleId: rule.id || null };
    }
    return {
      ...base,
      enabled: true,
      routeBypassed: false,
      matchedRuleId: rule.id || null,
      cacheScope: rule.scope !== undefined ? rule.scope : base.cacheScope,
      ttlMs: rule.ttlMs !== undefined ? rule.ttlMs : base.ttlMs,
      allowToolRequests: rule.allowToolRequests !== undefined ? rule.allowToolRequests : base.allowToolRequests,
    };
  }
  return { ...base, routeBypassed: false, matchedRuleId: null };
}

export function installSemanticEmbedder(fn) {
  globalThis[EMBEDDER_KEY] = typeof fn === "function" ? fn : null;
}

const SEMANTIC_DIMS = 2048;

function fnv1aHash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function computeTextEmbedding(text) {
  if (!text || typeof text !== "string") return null;
  const norm = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  if (!norm) return null;
  const vec = new Array(SEMANTIC_DIMS).fill(0);
  const words = norm.split(" ");
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w) continue;
    vec[fnv1aHash(`w:${w}`) % SEMANTIC_DIMS] += 2.0;
    if (i + 1 < words.length) {
      vec[fnv1aHash(`b:${w}_${words[i + 1]}`) % SEMANTIC_DIMS] += 1.5;
    }
  }
  let mag = 0;
  for (let i = 0; i < SEMANTIC_DIMS; i++) mag += vec[i] * vec[i];
  if (mag <= 0) return null;
  const inv = 1 / Math.sqrt(mag);
  for (let i = 0; i < SEMANTIC_DIMS; i++) vec[i] = Math.round(vec[i] * inv * 1e6) / 1e6;
  return vec;
}

export async function computeEmbeddingAsync(text) {
  const custom = globalThis[EMBEDDER_KEY];
  if (custom) {
    try {
      const vec = await custom(text);
      if (Array.isArray(vec) && vec.length > 0) return vec;
    } catch { /* fall back to local sparse embedding */ }
  }
  return computeTextEmbedding(text);
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = Number(a[i]) || 0;
    const vb = Number(b[i]) || 0;
    dot += va * vb;
    magA += va * va;
    magB += vb * vb;
  }
  if (magA <= 0 || magB <= 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

export function extractSystemHash(body) {
  if (!body || typeof body !== "object") return "";
  const sysParts = [];
  if (typeof body.system === "string") sysParts.push(body.system);
  else if (Array.isArray(body.system)) {
    for (const s of body.system) if (typeof s?.text === "string") sysParts.push(s.text);
  }
  if (typeof body.instructions === "string") sysParts.push(body.instructions);
  if (Array.isArray(body.messages)) {
    for (const m of body.messages) {
      if (m?.role !== "system" && m?.role !== "developer") continue;
      if (typeof m?.content === "string") sysParts.push(m.content);
      else if (Array.isArray(m?.content)) {
        for (const c of m.content) if (typeof c?.text === "string") sysParts.push(c.text);
      }
    }
  }
  const norm = sysParts.join("\n").replace(/\s+/g, " ").trim();
  if (!norm) return "";
  return crypto.createHash("sha256").update(norm).digest("hex");
}

export function extractPromptText(body) {
  if (!body || typeof body !== "object") return "";
  const parts = [];
  if (Array.isArray(body.messages)) {
    for (const m of body.messages) {
      if (m?.role === "system" || m?.role === "developer") continue;
      if (typeof m?.content === "string") parts.push(`${m.role || "user"}:${m.content}`);
      else if (Array.isArray(m?.content)) {
        for (const c of m.content) if (typeof c?.text === "string") parts.push(`${m.role || "user"}:${c.text}`);
      }
    }
  } else if (typeof body.input === "string") {
    parts.push(body.input);
  } else if (Array.isArray(body.input)) {
    for (const item of body.input) {
      if (item?.role === "system" || item?.role === "developer") continue;
      if (typeof item?.content === "string") parts.push(item.content);
      else if (Array.isArray(item?.content)) {
        for (const c of item.content) if (typeof c?.text === "string") parts.push(c.text);
      }
    }
  } else if (typeof body.prompt === "string") {
    parts.push(body.prompt);
  }
  const joined = parts.join("\n");
  return joined.length > 8000 ? joined.slice(-8000) : joined;
}

function createInitialStats() {
  return {
    hits: 0,
    l1Hits: 0,
    l2Hits: 0,
    misses: 0,
    bypasses: 0,
    evictions: 0,
    singleflightJoined: 0,
    savedPromptTokens: 0,
    savedCompletionTokens: 0,
    savedCost: 0,
  };
}

function getState() {
  if (!globalThis[STATE_KEY]) {
    globalThis[STATE_KEY] = {
      store: new Map(), // key -> ResponseCacheEntryV2
      inflight: new Map(), // key -> Promise<{ entry, body, status, headers, usage, savedCost }>
      streamInflight: new Map(), // key -> { subscribers: Set<ReadableStreamDefaultController> }
      stats: createInitialStats(),
      l2Snapshot: { size: 0, totalBytes: 0, rawBytes: 0 },
    };
  }
  if (!globalThis[STATE_KEY].inflight) globalThis[STATE_KEY].inflight = new Map();
  if (!globalThis[STATE_KEY].streamInflight) globalThis[STATE_KEY].streamInflight = new Map();
  if (!globalThis[STATE_KEY].l2Snapshot) globalThis[STATE_KEY].l2Snapshot = { size: 0, totalBytes: 0, rawBytes: 0 };
  return globalThis[STATE_KEY];
}

function emitTelemetryDelta(delta) {
  try {
    const store = getResponseCacheStore();
    if (store?.recordTelemetry) {
      Promise.resolve(store.recordTelemetry(delta)).catch(() => {});
    }
  } catch { /* fail-open */ }
}

export function installResponseCacheStore(adapter) {
  globalThis[STORE_KEY] = adapter || null;
}

export function getResponseCacheStore() {
  return globalThis[STORE_KEY] || null;
}

function now() { return Date.now(); }

function safeJson(value) {
  try { return JSON.stringify(value); } catch { return null; }
}

function stableNormalize(value) {
  if (Array.isArray(value)) return value.map(stableNormalize);
  if (value && typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = stableNormalize(value[k]);
    return out;
  }
  return value;
}

function normalizeBody(body, ignoreFields = [], { stripModel = false, maskPatterns = [] } = {}) {
  if (!body || typeof body !== "object") return body;
  const clone = { ...body };
  // volatile / client-hint fields that must not fragment the cache key
  delete clone.stream;
  delete clone.stream_options;
  if (stripModel) delete clone.model;
  if (Array.isArray(ignoreFields)) {
    for (const field of ignoreFields) {
      if (field && typeof field === "string") delete clone[field];
    }
  }
  const compiledMasks = compileMaskPatterns(maskPatterns);
  const masked = compiledMasks.length > 0 ? applyMaskPatterns(clone, compiledMasks) : clone;
  return stableNormalize(masked);
}

export function resolveCacheIdentity(credentials) {
  if (!credentials || typeof credentials !== "object") return "anon";
  const explicitId =
    credentials.connectionId ||
    credentials.id ||
    credentials.accountId ||
    credentials.apiKeyId ||
    credentials.name;
  if (explicitId) return String(explicitId);
  const rawSecret = credentials.apiKey || credentials.accessToken || credentials.token;
  if (rawSecret) {
    return "cred:" + crypto.createHash("sha256").update(String(rawSecret)).digest("hex").slice(0, 16);
  }
  if (credentials.requireIdentity || credentials.apiKeyPresent) return null;
  return "anon";
}

export const COMBO_THINKING_META = Symbol.for("9router.comboThinkingMeta");

// Normalized per-member combo thinking hash for cache keys (spec 047 FR-007).
// Null/empty map (or all inherit) -> "thinking_inherit" marker; otherwise MD5 over
// entries sorted by member model string.
export function comboThinkingCacheHash(comboThinking) {
  try {
    const map = comboThinking && typeof comboThinking === "object" && !Array.isArray(comboThinking) ? comboThinking : null;
    if (!map) return "thinking_inherit";
    const normalized = new Map();
    for (const [k, v] of Object.entries(map)) {
      if (typeof v !== "string" || v === "auto" || v === "Auto" || v === "") continue;
      // A thinking suffix embedded in the model id is overridden by the per-member
      // config (EC-002), so it must not fragment the cache key.
      const normKey = String(k).replace(/\([^()]+\)\s*$/, "").trim();
      if (normKey) normalized.set(normKey, v);
    }
    const keys = [...normalized.keys()].sort();
    if (!keys.length) return "thinking_inherit";
    const entries = keys.map((k) => ({ [k]: normalized.get(k) }));
    return crypto.createHash("md5").update(JSON.stringify(entries)).digest("hex");
  } catch {
    return "thinking_inherit";
  }
}

function buildKeyEnvelope({ scope, provider, model, sourceFormat, identity, body, sessionId, ignoreFields, maskPatterns, comboThinking }) {
  const isCrossProvider = scope === "cross-provider" || scope === "global";
  const isGlobal = scope === "global";
  const envelope = {
    v: cacheKeyVersion(scope),
    provider: isCrossProvider ? "" : (provider || ""),
    model: isGlobal ? "" : (model || ""),
    sourceFormat: sourceFormat || "",
    identity,
    body: normalizeBody(body, ignoreFields, { stripModel: isGlobal, maskPatterns }),
  };
  if (sessionId) envelope.session = String(sessionId);
  if (comboThinking !== undefined) envelope.thinking = comboThinkingCacheHash(comboThinking);
  return envelope;
}

export function buildResponseCacheKey({ provider, model, sourceFormat, credentials, body, endpoint = "", sessionId = "", comboThinking = undefined }) {
  try {
    const policy = resolveEffectiveCachePolicy({ provider, model, endpoint });
    if (!policy.enabled) return null;
    const scope = policy.cacheScope || "per-identity";
    const isSharedIdentity = scope === "per-model" || scope === "cross-provider" || scope === "global";
    const identity = isSharedIdentity ? "shared" : resolveCacheIdentity(credentials);
    if (!identity) return null;
    const envelope = buildKeyEnvelope({
      scope,
      provider,
      model,
      sourceFormat,
      identity,
      body,
      sessionId,
      ignoreFields: policy.ignoreFields,
      maskPatterns: policy.maskPatterns,
      comboThinking,
    });
    const json = safeJson(envelope);
    if (!json) return null;
    return crypto.createHash("sha256").update(json).digest("hex");
  } catch {
    return null; // fail-open
  }
}

function readHeader(headers, name) {
  if (!headers) return null;
  const target = name.toLowerCase();
  if (typeof headers.get === "function") {
    return headers.get(target) ?? headers.get(name) ?? null;
  }
  if (typeof headers === "object") {
    for (const [k, v] of Object.entries(headers)) {
      if (String(k).toLowerCase() === target) return v;
    }
  }
  return null;
}

export function hasResponseCacheBypassHeader(headers) {
  try {
    const cc = readHeader(headers, "cache-control");
    if (typeof cc === "string") {
      const lower = cc.toLowerCase();
      if (lower.includes("no-cache") || lower.includes("no-store")) return true;
    }
    const bypass = readHeader(headers, "x-9router-cache-bypass");
    if (bypass !== null && bypass !== undefined) {
      const s = String(bypass).trim().toLowerCase();
      if (s === "1" || s === "true" || s === "yes") return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isForcedToolChoice(toolChoice) {
  if (!toolChoice) return false;
  if (typeof toolChoice === "string") {
    const s = toolChoice.trim().toLowerCase();
    return s !== "none" && s !== "auto";
  }
  return typeof toolChoice === "object";
}

function requestHasToolSignals(body, { allowToolRequests = false } = {}) {
  if (!body || typeof body !== "object") return false;
  if (!allowToolRequests) {
    if (Array.isArray(body.tools) && body.tools.length > 0) return true;
    if (body.tool_choice && body.tool_choice !== "none") return true;
  } else if (isForcedToolChoice(body.tool_choice)) {
    return true;
  }
  if (Array.isArray(body.input)) {
    for (const item of body.input) {
      const t = item?.type;
      if (t === "tool_call" || t === "tool_result" || t === "function_call" || t === "function_call_output" || t === "tool_use") return true;
      if (item?.role === "tool") return true;
    }
  }
  if (Array.isArray(body.messages)) {
    for (const m of body.messages) {
      if (m?.role === "tool") return true;
      if (Array.isArray(m?.tool_calls) && m.tool_calls.length > 0) return true;
      if (Array.isArray(m?.content)) {
        for (const p of m.content) {
          if (p?.type === "tool_use" || p?.type === "tool_result") return true;
        }
      }
    }
  }
  return false;
}

export function responseHasToolCalls(bodyObj) {
  try {
    if (!bodyObj || typeof bodyObj !== "object") return false;
    const choice = bodyObj?.choices?.[0];
    const msg = choice?.message;
    if (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0) return true;
    if (choice?.finish_reason === "tool_calls") return true;
    if (Array.isArray(bodyObj?.output)) {
      for (const item of bodyObj.output) {
        if (item?.type === "function_call" || item?.type === "tool_call" || item?.type === "custom_tool_call") return true;
      }
    }
    if (Array.isArray(bodyObj?.content)) {
      for (const b of bodyObj.content) { if (b?.type === "tool_use") return true; }
    }
    if (bodyObj?.stop_reason === "tool_use") return true;
  } catch { /* fail-open: treat as no tool call */ }
  return false;
}

export const SKIP_RESPONSE_CACHE = Symbol.for("9router.skipResponseCache");

export function shouldBypassResponseCache({ clientRequestedStreaming, body, headers, provider = "", model = "", endpoint = "", skipCache = false }) {
  try {
    if (skipCache || body?.[SKIP_RESPONSE_CACHE]) return { bypass: true, reason: "internal_bypass" };
    const policy = resolveEffectiveCachePolicy({ provider, model, endpoint });
    if (policy.routeBypassed) return { bypass: true, reason: "route_rule" };
    if (!policy.enabled) return { bypass: true, reason: "disabled" };
    if (hasResponseCacheBypassHeader(headers)) return { bypass: true, reason: "header_bypass" };
    if (clientRequestedStreaming && !policy.streamEnabled) return { bypass: true, reason: "streaming" };
    if (requestHasToolSignals(body, { allowToolRequests: Boolean(policy.allowToolRequests) })) {
      return { bypass: true, reason: "tool_request" };
    }
    return { bypass: false, reason: null };
  } catch {
    return { bypass: true, reason: "error" }; // fail-open
  }
}

function prune(policy) {
  const { store, stats } = getState();
  const t = now();
  for (const [k, v] of store) {
    if (v.expiresAt <= t) { store.delete(k); stats.evictions++; }
  }
  while (store.size > policy.maxEntries) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest); stats.evictions++;
  }
}

function recordHitTelemetry(entry, layer) {
  const { stats } = getState();
  const isL2 = layer === "l2";
  stats.hits++;
  if (isL2) stats.l2Hits++;
  else stats.l1Hits++;
  let promptTok = 0;
  let compTok = 0;
  const u = entry?.usage;
  if (u && typeof u === "object") {
    promptTok = Number(u.prompt_tokens ?? u.input_tokens) || 0;
    compTok = Number(u.completion_tokens ?? u.output_tokens) || 0;
    stats.savedPromptTokens += promptTok;
    stats.savedCompletionTokens += compTok;
  }
  const cost = Number.isFinite(Number(entry?.savedCost)) && Number(entry.savedCost) > 0
    ? Number(entry.savedCost)
    : 0;
  if (cost > 0) {
    stats.savedCost += cost;
  }
  emitTelemetryDelta({
    hits: 1,
    l1Hits: isL2 ? 0 : 1,
    l2Hits: isL2 ? 1 : 0,
    savedPromptTokens: promptTok,
    savedCompletionTokens: compTok,
    savedCost: cost,
  });
}

function recordMissTelemetry() {
  getState().stats.misses++;
  emitTelemetryDelta({ misses: 1 });
}

function countNonSystemTurns(body) {
  if (Array.isArray(body.messages)) {
    return body.messages.filter((m) => m?.role !== "system" && m?.role !== "developer").length;
  }
  if (Array.isArray(body.input)) {
    return body.input.filter((item) => item?.role !== "system" && item?.role !== "developer").length;
  }
  return 1;
}

function isSemanticEligible(body, policy) {
  if (!policy?.semanticEnabled || !body || typeof body !== "object") return false;
  // Tool-bearing or multi-turn agentic requests depend on full state and must not match semantic cache.
  if (requestHasToolSignals(body, { allowToolRequests: false })) return false;
  if (countNonSystemTurns(body) > 2) return false;
  if (body.temperature !== undefined && Number(body.temperature) > 0.3) return false;
  return true;
}

function matchesSemanticScope(entry, ctx, policy) {
  if (!entry || !ctx) return false;
  if ((entry.sourceFormat || "") !== (ctx.sourceFormat || "")) return false;
  // A semantic hit must never cross the system prompt, the model or the caller
  // identity; only the provider may be relaxed by broader scopes.
  if (!entry.systemHash || !ctx.systemHash || entry.systemHash !== ctx.systemHash) return false;
  if ((entry.model || "") !== (ctx.model || "")) return false;
  if ((entry.tenantId || "anon") !== (ctx.tenantId || "anon")) return false;
  const scope = policy.cacheScope || "per-identity";
  if (scope === "global" || scope === "cross-provider") return true;
  if ((entry.provider || "") !== (ctx.provider || "")) return false;
  return true;
}

function lookupL1(key, { countMiss = true, policy = null } = {}) {
  const { store, stats } = getState();
  const effective = policy || getResponseCachePolicy();
  if (!effective.enabled || !key) return null;
  const v = store.get(key);
  if (!v) {
    if (countMiss) recordMissTelemetry();
    return null;
  }
  if (v.expiresAt <= now()) {
    store.delete(key);
    stats.evictions++;
    if (countMiss) recordMissTelemetry();
    return null;
  }
  v.hitCount = (v.hitCount || 0) + 1;
  v.lastAccessedAt = now();
  store.delete(key);
  store.set(key, v);
  const hit = { ...v, layer: "l1" };
  recordHitTelemetry(hit, "l1");
  return hit;
}

export function getCachedResponse(key) {
  try {
    return lookupL1(key, { countMiss: true });
  } catch {
    recordMissTelemetry();
    return null; // fail-open
  }
}

export async function getCachedResponseAsync(key, semanticCtx = null) {
  const state = getState();
  try {
    const policy = semanticCtx
      ? resolveEffectiveCachePolicy({
          provider: semanticCtx.provider,
          model: semanticCtx.model,
          endpoint: semanticCtx.endpoint,
        })
      : getResponseCachePolicy();
    if (!policy.enabled || !key) return null;

    const l1 = lookupL1(key, { countMiss: false, policy });
    if (l1) return l1;

    const l2Store = getResponseCacheStore();
    if (policy.l2Enabled && l2Store?.get) {
      try {
        const l2Entry = await l2Store.get(key);
        if (l2Entry && l2Entry.body && l2Entry.expiresAt > now()) {
          prune(policy);
          state.store.set(key, {
            body: l2Entry.body,
            status: l2Entry.status || 200,
            headers: l2Entry.headers || {},
            usage: l2Entry.usage || null,
            savedCost: Number(l2Entry.savedCost) || 0,
            bytes: Number(l2Entry.bytes) || 0,
            rawBytes: Number(l2Entry.rawBytes) || Number(l2Entry.bytes) || 0,
            hitCount: Number(l2Entry.hitCount) || 1,
            createdAt: l2Entry.createdAt || now(),
            expiresAt: l2Entry.expiresAt,
            lastAccessedAt: now(),
            provider: l2Entry.provider || "",
            model: l2Entry.model || "",
            sourceFormat: l2Entry.sourceFormat || "",
            tenantId: l2Entry.tenantId || "anon",
            promptText: l2Entry.promptText || "",
            embedding: l2Entry.embedding || null,
            systemHash: l2Entry.systemHash || "",
          });
          prune(policy);
          const hit = { ...l2Entry, layer: "l2" };
          recordHitTelemetry(hit, "l2");
          return hit;
        }
      } catch { /* fail-open */ }
    }

    if (semanticCtx && isSemanticEligible(semanticCtx.body, policy)) {
      try {
        const queryText = extractPromptText(semanticCtx.body);
        const queryVec = await computeEmbeddingAsync(queryText);
        if (queryVec) {
          const ctxWithSystem = semanticCtx.systemHash !== undefined
            ? semanticCtx
            : { ...semanticCtx, systemHash: extractSystemHash(semanticCtx.body) };
          const t = now();
          let best = null;
          let bestKey = "";
          let bestScore = 0;

          for (const [k, v] of state.store.entries()) {
            if (!v || v.expiresAt <= t || !v.embedding) continue;
            if (!matchesSemanticScope(v, ctxWithSystem, policy)) continue;
            const score = cosineSimilarity(queryVec, v.embedding);
            if (score >= policy.semanticThreshold && score > bestScore) {
              bestScore = score;
              best = v;
              bestKey = k;
            }
          }

          if (!best && policy.l2Enabled && l2Store?.listSemanticCandidates) {
            const candidates = await l2Store.listSemanticCandidates({
              sourceFormat: semanticCtx.sourceFormat || "",
              model: semanticCtx.model || "",
              systemHash: ctxWithSystem.systemHash || "",
              tenantId: semanticCtx.tenantId || "anon",
              limit: 100,
            });
            for (const c of candidates || []) {
              if (!c || !c.embedding || c.expiresAt <= t) continue;
              if (!matchesSemanticScope(c, ctxWithSystem, policy)) continue;
              const score = cosineSimilarity(queryVec, c.embedding);
              if (score >= policy.semanticThreshold && score > bestScore) {
                bestScore = score;
                const full = await l2Store.get(c.key);
                if (full?.body) {
                  best = full;
                  bestKey = c.key;
                }
              }
            }
          }

          if (best) {
            const hit = { ...best, key: bestKey || best.key || "", layer: "semantic", semanticScore: bestScore };
            recordHitTelemetry(hit, "l1");
            return hit;
          }
        }
      } catch { /* fail-open */ }
    }

    recordMissTelemetry();
    return null;
  } catch {
    recordMissTelemetry();
    return null;
  }
}

export function recordCachedResponse(key, { body, status = 200, headers = {}, usage = null, savedCost = 0, provider = "", model = "", sourceFormat = "", tenantId = "anon", endpoint = "", promptText = "", embedding = null, systemHash = "" } = {}) {
  try {
    const { store } = getState();
    const policy = resolveEffectiveCachePolicy({ provider, model, endpoint });
    if (!policy.enabled || !key) return false;
    if (!body || typeof body !== "object") return false;
    if (status < 200 || status >= 300) return false;
    if (responseHasToolCalls(body)) return false;
    const json = safeJson(body);
    if (!json) return false;
    const bytes = Buffer.byteLength(json, "utf8");
    if (bytes > policy.maxBodyBytes) return false;
    prune(policy);
    const t = now();
    const safeHeaders = {};
    for (const [hk, hv] of Object.entries(headers || {})) {
      const lk = String(hk).toLowerCase();
      if (lk === "content-type") safeHeaders[hk] = hv;
    }
    // Keep the cache counters: a replayed hit must report the same prompt split
    // (cached vs fresh) as the original response, or cost/savings stats drift.
    const cleanUsage = usage && typeof usage === "object"
      ? {
          prompt_tokens: Number(usage.prompt_tokens ?? usage.input_tokens) || 0,
          completion_tokens: Number(usage.completion_tokens ?? usage.output_tokens) || 0,
          ...(Number(usage.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens) > 0
            ? { cached_tokens: Number(usage.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens) }
            : {}),
          ...(Number(usage.cache_creation_input_tokens ?? usage.prompt_tokens_details?.cache_creation_tokens) > 0
            ? { cache_creation_input_tokens: Number(usage.cache_creation_input_tokens ?? usage.prompt_tokens_details?.cache_creation_tokens) }
            : {}),
        }
      : null;
    const finalPromptText = typeof promptText === "string" ? promptText.slice(0, 8000) : "";
    const finalEmbedding = Array.isArray(embedding)
      ? embedding
      : (policy.semanticEnabled && finalPromptText ? computeTextEmbedding(finalPromptText) : null);
    const entry = {
      body,
      status,
      headers: safeHeaders,
      usage: cleanUsage,
      savedCost: Number.isFinite(Number(savedCost)) ? Number(savedCost) : 0,
      bytes,
      rawBytes: bytes,
      hitCount: 0,
      createdAt: t,
      expiresAt: t + policy.ttlMs,
      lastAccessedAt: t,
      provider: provider || "",
      model: model || "",
      sourceFormat: sourceFormat || "",
      tenantId: tenantId || "anon",
      promptText: finalPromptText,
      embedding: finalEmbedding,
      systemHash: typeof systemHash === "string" ? systemHash : "",
    };
    store.set(key, entry);
    prune(policy);

    const l2Store = getResponseCacheStore();
    if (policy.l2Enabled && l2Store?.set) {
      Promise.resolve(l2Store.set(key, entry, policy.maxDiskBytes, { compress: policy.compressL2 })).catch(() => {});
    }
    return true;
  } catch {
    return false; // fail-open
  }
}

export function noteCacheBypass(reason) {
  try {
    getState().stats.bypasses++;
    if (reason && reason !== "disabled") emitTelemetryDelta({ bypasses: 1 });
  } catch { /* noop */ }
  return reason;
}

export async function runWithSingleflight(key, fn) {
  const state = getState();
  const policy = getResponseCachePolicy();
  if (!policy.enabled || !policy.singleflightEnabled || !key) {
    return { shared: false, result: await fn() };
  }

  const existing = state.inflight.get(key);
  if (existing) {
    state.stats.singleflightJoined++;
    emitTelemetryDelta({ singleflightJoined: 1 });
    try {
      const shared = await existing;
      if (shared && shared.ok && shared.body) {
        recordHitTelemetry({ usage: shared.usage, savedCost: shared.savedCost }, "l1");
        return { shared: true, result: shared };
      }
      return { shared: false, result: await fn() };
    } catch {
      return { shared: false, result: await fn() };
    }
  }

  const leaderPromise = (async () => await fn())();
  state.inflight.set(key, leaderPromise);
  try {
    const result = await leaderPromise;
    return { shared: false, result };
  } finally {
    state.inflight.delete(key);
  }
}

/**
 * Coalesce concurrent identical streaming cache misses.
 * Leader fans out raw SSE chunks to any active followers in real time.
 */
export async function runStreamingWithSingleflight(key, leaderFn) {
  const state = getState();
  const policy = getResponseCachePolicy();
  if (!policy.enabled || !policy.singleflightEnabled || !policy.streamEnabled || !key) {
    return { shared: false, outcome: await leaderFn() };
  }

  const existing = state.streamInflight.get(key);
  if (existing) {
    state.stats.singleflightJoined++;
    emitTelemetryDelta({ singleflightJoined: 1 });
    let controllerRef = null;
    const followerStream = new ReadableStream({
      start(controller) {
        controllerRef = controller;
        for (const chunk of existing.buffer) {
          try { controller.enqueue(chunk); } catch { break; }
        }
        if (existing.closed) {
          try { controller.close(); } catch {}
        } else {
          existing.subscribers.add(controller);
        }
      },
      cancel() {
        if (controllerRef) existing.subscribers.delete(controllerRef);
      },
    });
    recordHitTelemetry({ usage: null, savedCost: 0 }, "l1");
    return {
      shared: true,
      outcome: {
        success: true,
        response: new Response(followerStream, {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            "Access-Control-Allow-Origin": "*",
            "x-9router-cache": "hit",
            "x-9router-cache-layer": "l1",
            "x-9router-cache-age": "0",
          },
        }),
      },
    };
  }

  const entry = { subscribers: new Set(), buffer: [], closed: false };
  state.streamInflight.set(key, entry);

  try {
    const outcome = await leaderFn();
    if (!outcome?.success || !outcome?.response?.body) {
      entry.closed = true;
      for (const sub of entry.subscribers) {
        try { sub.close(); } catch {}
      }
      state.streamInflight.delete(key);
      return { shared: false, outcome };
    }

    const reader = outcome.response.body.getReader();
    const teeStream = new ReadableStream({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            entry.closed = true;
            for (const sub of entry.subscribers) {
              try { sub.close(); } catch {}
            }
            entry.subscribers.clear();
            state.streamInflight.delete(key);
            controller.close();
            return;
          }
          if (entry.buffer.length < 512) entry.buffer.push(value);
          controller.enqueue(value);
          for (const sub of entry.subscribers) {
            try { sub.enqueue(value); } catch { entry.subscribers.delete(sub); }
          }
        } catch (err) {
          entry.closed = true;
          for (const sub of entry.subscribers) {
            try { sub.error(err); } catch {}
          }
          entry.subscribers.clear();
          state.streamInflight.delete(key);
          controller.error(err);
        }
      },
      cancel() {
        entry.closed = true;
        for (const sub of entry.subscribers) {
          try { sub.close(); } catch {}
        }
        entry.subscribers.clear();
        state.streamInflight.delete(key);
        reader.cancel().catch(() => {});
      },
    });

    const headers = new Headers(outcome.response.headers);
    return {
      shared: false,
      outcome: {
        ...outcome,
        response: new Response(teeStream, {
          status: outcome.response.status || 200,
          headers,
        }),
      },
    };
  } catch (err) {
    entry.closed = true;
    for (const sub of entry.subscribers) {
      try { sub.error(err); } catch {}
    }
    state.streamInflight.delete(key);
    throw err;
  }
}

export function getResponseCacheStats() {
  const { store, stats, l2Snapshot } = getState();
  const policy = getResponseCachePolicy();
  let totalBytes = 0;
  for (const v of store.values()) totalBytes += v?.bytes || 0;
  const lookUps = stats.hits + stats.misses;
  const hitRate = lookUps > 0 ? stats.hits / lookUps : 0;
  return {
    ...stats,
    size: store.size,
    totalBytes,
    l2Size: l2Snapshot.size || 0,
    l2Bytes: l2Snapshot.totalBytes || 0,
    l2RawBytes: l2Snapshot.rawBytes || l2Snapshot.totalBytes || 0,
    hitRate,
    enabled: policy.enabled,
    ttlMs: policy.ttlMs,
    maxEntries: policy.maxEntries,
    maxBodyBytes: policy.maxBodyBytes,
    streamEnabled: policy.streamEnabled,
    singleflightEnabled: policy.singleflightEnabled,
    l2Enabled: policy.l2Enabled,
    maxDiskBytes: policy.maxDiskBytes,
    ignoreFields: policy.ignoreFields,
    cacheScope: policy.cacheScope,
    compressL2: policy.compressL2,
    allowToolRequests: policy.allowToolRequests,
    autoPromptCache: policy.autoPromptCache,
    promptCacheProviderOverrides: policy.promptCacheProviderOverrides || {},
    maskPatterns: policy.maskPatterns,
    routeRules: policy.routeRules,
    semanticEnabled: policy.semanticEnabled,
    semanticThreshold: policy.semanticThreshold,
    l2Backend: policy.l2Backend,
    redisUrl: policy.redisUrl ? "***" : "",
  };
}

export async function getResponseCacheStatsAsync({ period = "all" } = {}) {
  const state = getState();
  const l2Store = getResponseCacheStore();
  if (l2Store?.stats) {
    try {
      const s = await l2Store.stats();
      if (s && typeof s === "object") {
        state.l2Snapshot = {
          size: Number(s.size) || 0,
          totalBytes: Number(s.totalBytes) || 0,
          rawBytes: Number(s.rawBytes) || Number(s.totalBytes) || 0,
        };
      }
    } catch { /* fail-open */ }
  }
  const base = getResponseCacheStats();
  if (l2Store?.getTelemetry) {
    try {
      const persisted = await l2Store.getTelemetry(period);
      if (persisted && typeof persisted === "object") {
        const hits = Number(persisted.hits) || 0;
        const misses = Number(persisted.misses) || 0;
        const lookUps = hits + misses;
        return {
          ...base,
          period,
          hits,
          l1Hits: Number(persisted.l1Hits) || 0,
          l2Hits: Number(persisted.l2Hits) || 0,
          misses,
          bypasses: Number(persisted.bypasses) || 0,
          singleflightJoined: Number(persisted.singleflightJoined) || 0,
          savedPromptTokens: Number(persisted.savedPromptTokens) || 0,
          savedCompletionTokens: Number(persisted.savedCompletionTokens) || 0,
          savedCost: Number(persisted.savedCost) || 0,
          hitRate: lookUps > 0 ? hits / lookUps : 0,
        };
      }
    } catch { /* fail-open to in-memory stats */ }
  }
  return { ...base, period };
}

export async function listResponseCacheEntriesAsync({ q = "", provider = "", model = "", layer = "all", limit = 50, offset = 0 } = {}) {
  const state = getState();
  const t = now();
  const needle = String(q || "").trim().toLowerCase();
  const provFilter = String(provider || "").trim();
  const modelFilter = String(model || "").trim();

  const l1Map = new Map();
  if (layer === "all" || layer === "l1") {
    for (const [key, v] of state.store.entries()) {
      if (!v || v.expiresAt <= t) continue;
      if (provFilter && v.provider !== provFilter) continue;
      if (modelFilter && v.model !== modelFilter) continue;
      if (needle) {
        const hay = `${key} ${v.provider || ""} ${v.model || ""}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      l1Map.set(key, {
        key,
        provider: v.provider || "",
        model: v.model || "",
        sourceFormat: v.sourceFormat || "",
        layer: "l1",
        bytes: Number(v.bytes) || 0,
        rawBytes: Number(v.rawBytes) || Number(v.bytes) || 0,
        hitCount: Number(v.hitCount) || 0,
        createdAt: Number(v.createdAt) || 0,
        expiresAt: Number(v.expiresAt) || 0,
        lastAccessedAt: Number(v.lastAccessedAt) || Number(v.createdAt) || 0,
      });
    }
  }

  let l2Entries = [];
  const l2Store = getResponseCacheStore();
  if ((layer === "all" || layer === "l2") && l2Store?.listEntries) {
    try {
      const res = await l2Store.listEntries({ q, provider: provFilter, model: modelFilter, limit: 200, offset: 0 });
      l2Entries = Array.isArray(res?.entries) ? res.entries : [];
    } catch { /* fail-open */ }
  }

  const merged = new Map(l1Map);
  for (const item of l2Entries) {
    if (!merged.has(item.key)) {
      merged.set(item.key, item);
    } else if (layer === "l2") {
      merged.set(item.key, item);
    } else {
      const existing = merged.get(item.key);
      merged.set(item.key, {
        ...existing,
        hitCount: Math.max(existing.hitCount || 0, item.hitCount || 0),
        bytes: item.bytes || existing.bytes,
        rawBytes: item.rawBytes || existing.rawBytes,
      });
    }
  }

  const sorted = Array.from(merged.values()).sort((a, b) => (b.lastAccessedAt || b.createdAt) - (a.lastAccessedAt || a.createdAt));
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 50)));
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
  return {
    entries: sorted.slice(safeOffset, safeOffset + safeLimit),
    total: sorted.length,
  };
}

export async function invalidateResponseCacheAsync({ key, provider, model } = {}) {
  if (!key && !provider && !model) return { deleted: 0 };
  const state = getState();
  let l1Deleted = 0;
  for (const [k, v] of state.store.entries()) {
    if (key && k !== key) continue;
    if (provider && v?.provider !== provider) continue;
    if (model && v?.model !== model) continue;
    state.store.delete(k);
    l1Deleted++;
  }
  let l2Deleted = 0;
  const l2Store = getResponseCacheStore();
  if (l2Store?.deleteByFilter) {
    try {
      l2Deleted = await l2Store.deleteByFilter({ key, provider, model });
    } catch { /* fail-open */ }
  } else if (key && l2Store?.del) {
    try {
      const ok = await l2Store.del(key);
      if (ok) l2Deleted = 1;
    } catch { /* fail-open */ }
  }
  return { deleted: Math.max(l1Deleted, l2Deleted) };
}

export function clearResponseCache() {
  const state = getState();
  state.store.clear();
  state.inflight.clear();
  state.stats = createInitialStats();
  state.l2Snapshot = { size: 0, totalBytes: 0 };
  const l2Store = getResponseCacheStore();
  if (l2Store?.clear) {
    Promise.resolve(l2Store.clear()).catch(() => {});
  }
}

export async function clearResponseCacheAsync() {
  const state = getState();
  state.store.clear();
  state.inflight.clear();
  state.stats = createInitialStats();
  state.l2Snapshot = { size: 0, totalBytes: 0 };
  const l2Store = getResponseCacheStore();
  if (l2Store?.clear) {
    try { await l2Store.clear(); } catch { /* fail-open */ }
  }
}

function cacheObservabilityHeaders(cached) {
  const ageSec = Math.max(0, Math.floor((now() - (cached?.createdAt || now())) / 1000));
  const headers = {
    "x-9router-cache": "hit",
    "x-9router-cache-layer": cached?.layer || "l1",
    "x-9router-cache-age": String(ageSec),
  };
  if (cached?.model) headers["x-9router-cache-model"] = String(cached.model);
  if (cached?.provider) headers["x-9router-cache-provider"] = String(cached.provider);
  return headers;
}

// A global/cross-provider cache HIT can replay an entry produced by a different
// upstream model. Detect that case from the stored producer identity vs the
// current request. Same-model hits and calls without a known requested model
// return null so the replay stays byte-identical.
function crossModelReplay(cached, requestedModel) {
  const producerModel = String(cached?.model || cached?.body?.model || "").trim();
  const requested = String(requestedModel || "").trim();
  if (!producerModel || !requested || producerModel === requested) return null;
  return { producerModel, requestedModel: requested };
}

function replayIdForFormat(sourceFormat) {
  const ts = Date.now();
  const rand = Math.random().toString(36).slice(2, 8);
  if (sourceFormat === FORMATS.CLAUDE) return `msg-cache-${ts}`;
  if (sourceFormat === FORMATS.OPENAI_RESPONSES) return `resp-cache-${ts}`;
  return `chatcmpl-cache-${ts}-${rand}`;
}

function rewriteReplayedJsonBody(body, replay, sourceFormat) {
  if (!replay || !body || typeof body !== "object" || Array.isArray(body)) return body;
  // Immutable shallow clone: only top-level envelope primitives are overwritten;
  // the shared stored cache entry (and its producer model/id) is never mutated.
  const clone = { ...body };
  if ("model" in clone) clone.model = replay.requestedModel;
  if ("id" in clone) clone.id = replayIdForFormat(sourceFormat);
  return clone;
}

export function buildCachedJsonResponse(cached, requestedModel = "") {
  const replay = crossModelReplay(cached, requestedModel);
  const outBody = replay
    ? rewriteReplayedJsonBody(cached?.body, replay, cached?.sourceFormat)
    : cached?.body;
  return new Response(JSON.stringify(outBody), {
    status: cached.status || 200,
    headers: {
      "Content-Type": cached.headers?.["content-type"] || cached.headers?.["Content-Type"] || "application/json",
      "Access-Control-Allow-Origin": "*",
      ...cacheObservabilityHeaders(cached),
    },
  });
}

export function assembleCachedBodyFromStream({ content = "", thinking = null, usage = null, model = "", sourceFormat = FORMATS.OPENAI }) {
  const id = `chatcmpl-cache-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  if (sourceFormat === FORMATS.CLAUDE) {
    const blocks = [];
    if (thinking) blocks.push({ type: "thinking", thinking });
    blocks.push({ type: "text", text: content || "" });
    return {
      id: `msg-cache-${Date.now()}`,
      type: "message",
      role: "assistant",
      model: model || "claude",
      content: blocks,
      stop_reason: "end_turn",
      usage: usage || { input_tokens: 0, output_tokens: 0 },
    };
  }
  if (sourceFormat === FORMATS.OPENAI_RESPONSES) {
    return {
      id: `resp-cache-${Date.now()}`,
      object: "response",
      created_at: created,
      status: "completed",
      model: model || "gpt-4o",
      output: [
        {
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: content || "" }],
        },
      ],
      usage: usage || { input_tokens: 0, output_tokens: 0 },
    };
  }
  const message = { role: "assistant", content: content || "" };
  if (thinking) message.reasoning_content = thinking;
  return {
    id,
    object: "chat.completion",
    created,
    model: model || "gpt-4o",
    choices: [{ index: 0, message, finish_reason: "stop" }],
    ...(usage ? { usage } : {}),
  };
}

function extractReplayParts(body) {
  if (body?.type === "message" || Array.isArray(body?.content)) {
    let text = "";
    let thinking = "";
    for (const b of body?.content || []) {
      if (b?.type === "thinking" && b.thinking) thinking += b.thinking;
      else if (b?.type === "text" && b.text) text += b.text;
    }
    return { text, thinking, model: body?.model || "claude", usage: body?.usage || null, raw: body };
  }
  if (body?.object === "response" || Array.isArray(body?.output)) {
    let text = "";
    for (const item of body?.output || []) {
      for (const c of item?.content || []) {
        if (c?.text) text += c.text;
      }
    }
    return { text, thinking: "", model: body?.model || "gpt-4o", usage: body?.usage || null, raw: body };
  }
  const msg = body?.choices?.[0]?.message || {};
  return {
    text: msg.content || "",
    thinking: msg.reasoning_content || "",
    model: body?.model || "gpt-4o",
    usage: body?.usage || null,
    raw: body,
  };
}

export function buildCachedStreamResponse(cached, sourceFormat = FORMATS.OPENAI, requestedModel = "") {
  const encoder = new TextEncoder();
  const extracted = extractReplayParts(cached?.body || {}, sourceFormat);
  const { text, thinking, usage, raw } = extracted;
  // Cross-model global/cross-provider replay: normalize the replayed SSE envelope
  // to the current request model and issue a fresh replay id so producer metadata
  // does not leak. Same-model hits (and calls without requestedModel) preserve the
  // original id/model for a byte-identical replay.
  const replay = crossModelReplay(cached, requestedModel);
  const model = replay ? replay.requestedModel : extracted.model;
  const id = replay ? replayIdForFormat(sourceFormat) : (raw?.id || `chatcmpl-cache-${Date.now()}`);
  const created = Math.floor(Date.now() / 1000);

  const frames = [];
  if (sourceFormat === FORMATS.CLAUDE) {
    frames.push(`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], usage: usage || { input_tokens: 0, output_tokens: 0 } } })}\n\n`);
    let idx = 0;
    if (thinking) {
      frames.push(`event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: idx, content_block: { type: "thinking", thinking: "" } })}\n\n`);
      frames.push(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: idx, delta: { type: "thinking_delta", thinking } })}\n\n`);
      frames.push(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: idx })}\n\n`);
      idx++;
    }
    frames.push(`event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: idx, content_block: { type: "text", text: "" } })}\n\n`);
    if (text) {
      frames.push(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: idx, delta: { type: "text_delta", text } })}\n\n`);
    }
    frames.push(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: idx })}\n\n`);
    frames.push(`event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: usage?.output_tokens || usage?.completion_tokens || 0 } })}\n\n`);
    frames.push(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
  } else if (sourceFormat === FORMATS.OPENAI_RESPONSES) {
    frames.push(`event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { id, object: "response", status: "in_progress", model } })}\n\n`);
    if (text) {
      frames.push(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text })}\n\n`);
    }
    frames.push(`event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: raw?.object === "response" ? raw : { id, object: "response", status: "completed", model, output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }], usage: usage || undefined } })}\n\n`);
  } else {
    const delta = { role: "assistant", content: text };
    if (thinking) delta.reasoning_content = thinking;
    frames.push(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
    frames.push(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], ...(usage ? { usage } : {}) })}\n\n`);
    frames.push("data: [DONE]\n\n");
  }

  const stream = new ReadableStream({
    start(controller) {
      for (const f of frames) controller.enqueue(encoder.encode(f));
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      "Access-Control-Allow-Origin": "*",
      ...cacheObservabilityHeaders(cached),
    },
  });
}
