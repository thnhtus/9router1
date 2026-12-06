// Self-check for open-sse/services/responseCache.js (plain node, no framework).
// Run: node tests/unit/response-cache.selfcheck.mjs  (env forced below for determinism)
import assert from "node:assert/strict";

process.env.RESPONSE_CACHE_ENABLED = process.env.RESPONSE_CACHE_ENABLED ?? "1";
process.env.RESPONSE_CACHE_MAX_ENTRIES = process.env.RESPONSE_CACHE_MAX_ENTRIES ?? "2";

const {
  buildResponseCacheKey,
  shouldBypassResponseCache,
  getCachedResponse,
  recordCachedResponse,
  buildCachedJsonResponse,
  getResponseCacheStats,
  clearResponseCache,
} = await import("../../open-sse/services/responseCache.js");

const cred = { connectionId: "conn-1" };
const base = { model: "gpt-4o", messages: [{ role: "user", content: "hi" }] };

// 1. key stable across key order / stream flags, differs on real content
const k1 = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", credentials: cred, body: { ...base, stream: true, extra: { a: 1, b: 2 } } });
const k2 = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", credentials: cred, body: { ...base, extra: { b: 2, a: 1 } } });
const k3 = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", credentials: cred, body: { ...base, messages: [{ role: "user", content: "hi2" }] } });
assert.equal(k1, k2, "stream/stream_options + key order must not fragment the key");
assert.notEqual(k1, k3, "different body must produce a different key");

// 2. bypass rules
assert.equal(shouldBypassResponseCache({ clientRequestedStreaming: true, body: base }).reason, "streaming");
assert.equal(shouldBypassResponseCache({ clientRequestedStreaming: false, body: { ...base, tools: [{ type: "function" }] } }).reason, "tool_request");
assert.deepEqual(shouldBypassResponseCache({ clientRequestedStreaming: false, body: base }), { bypass: false, reason: null });

// 3. store -> hit roundtrip
clearResponseCache();
const okBody = { choices: [{ message: { role: "assistant", content: "hello" }, finish_reason: "stop" }] };
assert.equal(recordCachedResponse(k1, { body: okBody, headers: { "Content-Type": "application/json", "x-secret": "no" } }), true);
assert.deepEqual(getCachedResponse(k1).body, okBody);
assert.equal(getCachedResponse(k1).headers["x-secret"], undefined, "only content-type headers are kept");
const hit = buildCachedJsonResponse(getCachedResponse(k1));
assert.equal(hit.headers.get("x-9router-cache"), "hit");
assert.equal(await hit.json().then((b) => b.choices[0].message.content), "hello");

// 4. tool-call responses and non-2xx are never stored
assert.equal(recordCachedResponse("k-tool", { body: { choices: [{ message: { tool_calls: [{ id: "1" }] }, finish_reason: "tool_calls" }] } }), false);
assert.equal(recordCachedResponse("k-500", { body: okBody, status: 500 }), false);
assert.equal(getCachedResponse("k-tool"), null);

// 5. LRU eviction honors RESPONSE_CACHE_MAX_ENTRIES=2
recordCachedResponse("a", { body: okBody });
recordCachedResponse("b", { body: okBody });
recordCachedResponse("c", { body: okBody });
const stats = getResponseCacheStats();
assert.equal(stats.size, 2, "size must stay at maxEntries");
assert.equal(getCachedResponse("a"), null, "oldest entry evicted");

console.log("response-cache selfcheck OK", JSON.stringify(getResponseCacheStats()));
