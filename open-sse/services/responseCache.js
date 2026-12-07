import crypto from "crypto";
import { getResponseCachePolicy } from "../config/responseCacheConfig.js";
import { FORMATS } from "../translator/formats.js";

const STATE_KEY = "__9routerResponseCacheState";
const STORE_KEY = "__9routerResponseCacheStore";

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
      stats: createInitialStats(),
      l2Snapshot: { size: 0, totalBytes: 0 },
    };
  }
  if (!globalThis[STATE_KEY].inflight) globalThis[STATE_KEY].inflight = new Map();
  if (!globalThis[STATE_KEY].l2Snapshot) globalThis[STATE_KEY].l2Snapshot = { size: 0, totalBytes: 0 };
  return globalThis[STATE_KEY];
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

function normalizeBody(body, ignoreFields = []) {
  if (!body || typeof body !== "object") return body;
  const clone = { ...body };
  // volatile / client-hint fields that must not fragment the cache key
  delete clone.stream;
  delete clone.stream_options;
  if (Array.isArray(ignoreFields)) {
    for (const field of ignoreFields) {
      if (field && typeof field === "string") delete clone[field];
    }
  }
  return stableNormalize(clone);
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

export function buildResponseCacheKey({ provider, model, sourceFormat, credentials, body }) {
  try {
    const policy = getResponseCachePolicy();
    if (!policy.enabled) return null;
    const identity = resolveCacheIdentity(credentials);
    if (!identity) return null;
    const envelope = {
      v: 2,
      provider: provider || "",
      model: model || "",
      sourceFormat: sourceFormat || "",
      identity,
      body: normalizeBody(body, policy.ignoreFields),
    };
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

function requestHasToolSignals(body) {
  if (!body || typeof body !== "object") return false;
  if (Array.isArray(body.tools) && body.tools.length > 0) return true;
  if (body.tool_choice && body.tool_choice !== "none") return true;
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

export function shouldBypassResponseCache({ clientRequestedStreaming, body, headers }) {
  try {
    const policy = getResponseCachePolicy();
    if (!policy.enabled) return { bypass: true, reason: "disabled" };
    if (hasResponseCacheBypassHeader(headers)) return { bypass: true, reason: "header_bypass" };
    if (clientRequestedStreaming && !policy.streamEnabled) return { bypass: true, reason: "streaming" };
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

function recordHitTelemetry(entry, layer) {
  const { stats } = getState();
  stats.hits++;
  if (layer === "l2") stats.l2Hits++;
  else stats.l1Hits++;
  const u = entry?.usage;
  if (u && typeof u === "object") {
    const promptTok = Number(u.prompt_tokens ?? u.input_tokens) || 0;
    const compTok = Number(u.completion_tokens ?? u.output_tokens) || 0;
    stats.savedPromptTokens += promptTok;
    stats.savedCompletionTokens += compTok;
  }
  if (Number.isFinite(Number(entry?.savedCost)) && Number(entry.savedCost) > 0) {
    stats.savedCost += Number(entry.savedCost);
  }
}

function lookupL1(key, { countMiss = true } = {}) {
  const { store, stats } = getState();
  const policy = getResponseCachePolicy();
  if (!policy.enabled || !key) return null;
  const v = store.get(key);
  if (!v) {
    if (countMiss) stats.misses++;
    return null;
  }
  if (v.expiresAt <= now()) {
    store.delete(key);
    stats.evictions++;
    if (countMiss) stats.misses++;
    return null;
  }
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
    getState().stats.misses++;
    return null; // fail-open
  }
}

export async function getCachedResponseAsync(key) {
  const state = getState();
  try {
    const policy = getResponseCachePolicy();
    if (!policy.enabled || !key) return null;

    const l1 = lookupL1(key, { countMiss: false });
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
            createdAt: l2Entry.createdAt || now(),
            expiresAt: l2Entry.expiresAt,
            provider: l2Entry.provider || "",
            model: l2Entry.model || "",
            sourceFormat: l2Entry.sourceFormat || "",
            tenantId: l2Entry.tenantId || "anon",
          });
          prune(policy);
          const hit = { ...l2Entry, layer: "l2" };
          recordHitTelemetry(hit, "l2");
          return hit;
        }
      } catch { /* fail-open */ }
    }

    state.stats.misses++;
    return null;
  } catch {
    state.stats.misses++;
    return null;
  }
}

export function recordCachedResponse(key, { body, status = 200, headers = {}, usage = null, savedCost = 0, provider = "", model = "", sourceFormat = "", tenantId = "anon" } = {}) {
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
    const safeHeaders = {};
    for (const [hk, hv] of Object.entries(headers || {})) {
      const lk = String(hk).toLowerCase();
      if (lk === "content-type") safeHeaders[hk] = hv;
    }
    const cleanUsage = usage && typeof usage === "object"
      ? {
          prompt_tokens: Number(usage.prompt_tokens ?? usage.input_tokens) || 0,
          completion_tokens: Number(usage.completion_tokens ?? usage.output_tokens) || 0,
        }
      : null;
    const entry = {
      body,
      status,
      headers: safeHeaders,
      usage: cleanUsage,
      savedCost: Number.isFinite(Number(savedCost)) ? Number(savedCost) : 0,
      bytes,
      createdAt: t,
      expiresAt: t + policy.ttlMs,
      provider: provider || "",
      model: model || "",
      sourceFormat: sourceFormat || "",
      tenantId: tenantId || "anon",
    };
    store.set(key, entry);
    prune(policy);

    const l2Store = getResponseCacheStore();
    if (policy.l2Enabled && l2Store?.set) {
      Promise.resolve(l2Store.set(key, entry, policy.maxDiskBytes)).catch(() => {});
    }
    return true;
  } catch {
    return false; // fail-open
  }
}

export function noteCacheBypass(reason) {
  try { getState().stats.bypasses++; } catch { /* noop */ }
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
  };
}

export async function getResponseCacheStatsAsync() {
  const state = getState();
  const l2Store = getResponseCacheStore();
  if (l2Store?.stats) {
    try {
      const s = await l2Store.stats();
      if (s && typeof s === "object") {
        state.l2Snapshot = { size: Number(s.size) || 0, totalBytes: Number(s.totalBytes) || 0 };
      }
    } catch { /* fail-open */ }
  }
  return getResponseCacheStats();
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
  return {
    "x-9router-cache": "hit",
    "x-9router-cache-layer": cached?.layer || "l1",
    "x-9router-cache-age": String(ageSec),
  };
}

export function buildCachedJsonResponse(cached) {
  return new Response(JSON.stringify(cached.body), {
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

export function buildCachedStreamResponse(cached, sourceFormat = FORMATS.OPENAI) {
  const encoder = new TextEncoder();
  const { text, thinking, model, usage, raw } = extractReplayParts(cached?.body || {}, sourceFormat);
  const created = Math.floor(Date.now() / 1000);
  const id = raw?.id || `chatcmpl-cache-${Date.now()}`;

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
