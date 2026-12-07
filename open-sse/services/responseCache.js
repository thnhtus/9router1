import crypto from "crypto";
import { getResponseCachePolicy } from "../config/responseCacheConfig.js";

const STATE_KEY = "__9routerResponseCacheState";

function getState() {
  if (!globalThis[STATE_KEY]) {
    globalThis[STATE_KEY] = {
      store: new Map(), // key -> { body, status, headers, createdAt, expiresAt, bytes }
      stats: { hits: 0, misses: 0, bypasses: 0, evictions: 0 },
    };
  }
  return globalThis[STATE_KEY];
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

function normalizeBody(body) {
  if (!body || typeof body !== "object") return body;
  const clone = { ...body };
  // volatile / client-hint fields that must not fragment the cache key
  delete clone.stream;
  delete clone.stream_options;
  return stableNormalize(clone);
}

function identityOf(credentials) {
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

export function buildResponseCacheKey({ provider, model, sourceFormat, credentials, body }) {
  try {
    const policy = getResponseCachePolicy();
    if (!policy.enabled) return null;
    const identity = identityOf(credentials);
    if (!identity) return null;
    const envelope = {
      v: 1,
      provider: provider || "",
      model: model || "",
      sourceFormat: sourceFormat || "",
      identity,
      body: normalizeBody(body),
    };
    const json = safeJson(envelope);
    if (!json) return null;
    return crypto.createHash("sha256").update(json).digest("hex");
  } catch {
    return null; // fail-open
  }
}

function requestHasToolSignals(body) {
  if (!body || typeof body !== "object") return false;
  if (Array.isArray(body.tools) && body.tools.length > 0) return true;
  if (body.tool_choice && body.tool_choice !== "none") return true;
  // Responses/assistants style tool outputs in input
  if (Array.isArray(body.input)) {
    for (const item of body.input) {
      const t = item?.type;
      if (t === "tool_call" || t === "tool_result" || t === "function_call" || t === "function_call_output" || t === "tool_use" || t === "tool_result") return true;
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
    // OpenAI chat completions
    const choice = bodyObj?.choices?.[0];
    const msg = choice?.message;
    if (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0) return true;
    if (choice?.finish_reason === "tool_calls") return true;
    // Responses API
    if (Array.isArray(bodyObj?.output)) {
      for (const item of bodyObj.output) {
        if (item?.type === "function_call" || item?.type === "tool_call" || item?.type === "custom_tool_call") return true;
      }
    }
    // Claude
    if (Array.isArray(bodyObj?.content)) {
      for (const b of bodyObj.content) { if (b?.type === "tool_use") return true; }
    }
    if (bodyObj?.stop_reason === "tool_use") return true;
  } catch { /* fail-open: treat as no tool call */ }
  return false;
}

export function shouldBypassResponseCache({ clientRequestedStreaming, body }) {
  try {
    const policy = getResponseCachePolicy();
    if (!policy.enabled) return { bypass: true, reason: "disabled" };
    if (clientRequestedStreaming) return { bypass: true, reason: "streaming" };
    // only cache standard chat completions / responses single-turn (no tool/agentic)
    if (requestHasToolSignals(body)) return { bypass: true, reason: "tool_request" };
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

export function getCachedResponse(key) {
  const { store, stats } = getState();
  try {
    const policy = getResponseCachePolicy();
    if (!policy.enabled || !key) return null;
    const v = store.get(key);
    if (!v) { stats.misses++; return null; }
    if (v.expiresAt <= now()) { store.delete(key); stats.evictions++; stats.misses++; return null; }
    // LRU touch
    store.delete(key); store.set(key, v);
    stats.hits++;
    return v;
  } catch {
    stats.misses++;
    return null; // fail-open
  }
}

export function recordCachedResponse(key, { body, status = 200, headers = {} }) {
  try {
    const { store } = getState();
    const policy = getResponseCachePolicy();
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
    // keep only safe, small headers
    const safeHeaders = {};
    for (const [hk, hv] of Object.entries(headers || {})) {
      const lk = String(hk).toLowerCase();
      if (lk === "content-type") safeHeaders[hk] = hv;
    }
    store.set(key, { body, status, headers: safeHeaders, createdAt: t, expiresAt: t + policy.ttlMs, bytes });
    prune(policy);
    return true;
  } catch {
    return false; // fail-open
  }
}

export function noteCacheBypass(reason) {
  try { getState().stats.bypasses++; } catch { /* noop */ }
  return reason;
}

export function getResponseCacheStats() {
  const { store, stats } = getState();
  const policy = getResponseCachePolicy();
  let totalBytes = 0;
  for (const v of store.values()) totalBytes += v?.bytes || 0;
  const lookUps = stats.hits + stats.misses;
  const hitRate = lookUps > 0 ? stats.hits / lookUps : 0;
  return {
    ...stats,
    size: store.size,
    totalBytes,
    hitRate,
    enabled: policy.enabled,
    ttlMs: policy.ttlMs,
    maxEntries: policy.maxEntries,
    maxBodyBytes: policy.maxBodyBytes,
  };
}

export function clearResponseCache() {
  const state = getState();
  state.store.clear();
  state.stats = { hits: 0, misses: 0, bypasses: 0, evictions: 0 };
}

export function buildCachedJsonResponse(cached) {
  return new Response(JSON.stringify(cached.body), {
    status: cached.status || 200,
    headers: {
      "Content-Type": cached.headers?.["content-type"] || cached.headers?.["Content-Type"] || "application/json",
      "Access-Control-Allow-Origin": "*",
      "x-9router-cache": "hit",
    },
  });
}
