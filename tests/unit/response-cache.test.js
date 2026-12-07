import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  buildResponseCacheKey,
  shouldBypassResponseCache,
  responseHasToolCalls,
  getCachedResponse,
  recordCachedResponse,
  noteCacheBypass,
  getResponseCacheStats,
  clearResponseCache,
  buildCachedJsonResponse,
} from "../../open-sse/services/responseCache.js";
import {
  setResponseCacheOverride,
  clearResponseCacheOverride,
  applyResponseCacheSettings,
  getResponseCachePolicy,
} from "../../open-sse/config/responseCacheConfig.js";

const ENV_KEYS = [
  "RESPONSE_CACHE_ENABLED",
  "RESPONSE_CACHE_TTL_MS",
  "RESPONSE_CACHE_MAX_ENTRIES",
  "RESPONSE_CACHE_MAX_BODY_BYTES",
];

let savedEnv = {};

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.RESPONSE_CACHE_ENABLED = "true";
  process.env.RESPONSE_CACHE_TTL_MS = "5000";
  process.env.RESPONSE_CACHE_MAX_ENTRIES = "3";
  process.env.RESPONSE_CACHE_MAX_BODY_BYTES = "4096";
  clearResponseCache();
});

afterEach(() => {
  vi.useRealTimers();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  clearResponseCacheOverride();
  clearResponseCache();
});

describe("responseCache key stability & tenant isolation", () => {
  const baseBody = { model: "gpt-4o", messages: [{ role: "user", content: "hello" }], temperature: 0.2 };

  it("produces identical keys regardless of key order or stream flags", () => {
    const k1 = buildResponseCacheKey({
      provider: "openai",
      model: "gpt-4o",
      sourceFormat: "openai",
      credentials: { connectionId: "conn-a" },
      body: { ...baseBody, stream: true, stream_options: { include_usage: true }, meta: { b: 2, a: 1 } },
    });
    const k2 = buildResponseCacheKey({
      provider: "openai",
      model: "gpt-4o",
      sourceFormat: "openai",
      credentials: { connectionId: "conn-a" },
      body: { temperature: 0.2, messages: [{ content: "hello", role: "user" }], model: "gpt-4o", meta: { a: 1, b: 2 } },
    });
    expect(k1).toMatch(/^[a-f0-9]{64}$/);
    expect(k1).toBe(k2);
  });

  it("isolates keys across providers, models, formats, params, and tenant identities", () => {
    const base = { provider: "openai", model: "gpt-4o", sourceFormat: "openai", credentials: { connectionId: "c1" }, body: baseBody };
    const kBase = buildResponseCacheKey(base);
    expect(buildResponseCacheKey({ ...base, provider: "anthropic" })).not.toBe(kBase);
    expect(buildResponseCacheKey({ ...base, model: "gpt-4.1" })).not.toBe(kBase);
    expect(buildResponseCacheKey({ ...base, sourceFormat: "claude" })).not.toBe(kBase);
    expect(buildResponseCacheKey({ ...base, credentials: { connectionId: "c2" } })).not.toBe(kBase);
    expect(buildResponseCacheKey({ ...base, body: { ...baseBody, temperature: 0.7 } })).not.toBe(kBase);
  });

  it("hashes raw secrets instead of leaking them and bypasses when auth requires identity", () => {
    const kRaw = buildResponseCacheKey({
      provider: "openai",
      model: "gpt-4o",
      sourceFormat: "openai",
      credentials: { apiKey: "sk-super-secret-value" },
      body: baseBody,
    });
    expect(kRaw).toMatch(/^[a-f0-9]{64}$/);
    expect(buildResponseCacheKey({
      provider: "openai",
      model: "gpt-4o",
      sourceFormat: "openai",
      credentials: { requireIdentity: true },
      body: baseBody,
    })).toBeNull();
  });

  it("returns null when cache is disabled or body has circular refs (fail-open)", () => {
    process.env.RESPONSE_CACHE_ENABLED = "false";
    expect(buildResponseCacheKey({ provider: "openai", model: "gpt-4o", body: baseBody })).toBeNull();

    process.env.RESPONSE_CACHE_ENABLED = "true";
    const circular = { messages: [] };
    circular.self = circular;
    expect(buildResponseCacheKey({ provider: "openai", model: "gpt-4o", body: circular })).toBeNull();
  });
});

describe("responseCache bypass matrix", () => {
  const baseBody = { model: "gpt-4o", messages: [{ role: "user", content: "hi" }] };

  it("bypasses disabled, streaming, and all tool/agentic request shapes", () => {
    process.env.RESPONSE_CACHE_ENABLED = "false";
    expect(shouldBypassResponseCache({ clientRequestedStreaming: false, body: baseBody })).toEqual({ bypass: true, reason: "disabled" });

    process.env.RESPONSE_CACHE_ENABLED = "true";
    expect(shouldBypassResponseCache({ clientRequestedStreaming: true, body: baseBody })).toEqual({ bypass: true, reason: "streaming" });
    expect(shouldBypassResponseCache({ clientRequestedStreaming: false, body: { ...baseBody, tools: [{ type: "function" }] } })).toEqual({ bypass: true, reason: "tool_request" });
    expect(shouldBypassResponseCache({ clientRequestedStreaming: false, body: { ...baseBody, tool_choice: "auto" } })).toEqual({ bypass: true, reason: "tool_request" });
    expect(shouldBypassResponseCache({
      clientRequestedStreaming: false,
      body: { messages: [{ role: "tool", content: "{}" }] },
    })).toEqual({ bypass: true, reason: "tool_request" });
    expect(shouldBypassResponseCache({
      clientRequestedStreaming: false,
      body: { messages: [{ role: "user", content: [{ type: "tool_result", content: "ok" }] }] },
    })).toEqual({ bypass: true, reason: "tool_request" });
    expect(shouldBypassResponseCache({
      clientRequestedStreaming: false,
      body: { input: [{ type: "function_call_output", output: "1" }] },
    })).toEqual({ bypass: true, reason: "tool_request" });
  });

  it("allows multi-turn text-only conversations without tool signals", () => {
    const multiTurn = {
      messages: [
        { role: "system", content: "Be concise" },
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi!" },
        { role: "user", content: "Summarize" },
      ],
    };
    expect(shouldBypassResponseCache({ clientRequestedStreaming: false, body: multiTurn })).toEqual({ bypass: false, reason: null });
  });

  it("detects tool calls across OpenAI, Responses, and Claude response shapes", () => {
    expect(responseHasToolCalls({ choices: [{ message: { tool_calls: [{ id: "1" }] } }] })).toBe(true);
    expect(responseHasToolCalls({ choices: [{ finish_reason: "tool_calls" }] })).toBe(true);
    expect(responseHasToolCalls({ output: [{ type: "function_call" }] })).toBe(true);
    expect(responseHasToolCalls({ content: [{ type: "tool_use" }] })).toBe(true);
    expect(responseHasToolCalls({ choices: [{ message: { content: "plain" }, finish_reason: "stop" }] })).toBe(false);
  });
});

describe("responseCache store, TTL, LRU eviction & stats", () => {
  const okBody = { choices: [{ message: { role: "assistant", content: "cached reply" }, finish_reason: "stop" }] };

  it("stores, hits, expires after TTL, and tracks stats", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));

    expect(getCachedResponse("missing-key")).toBeNull();
    expect(recordCachedResponse("k1", { body: okBody, status: 200, headers: { "Content-Type": "application/json", "x-auth": "drop" } })).toBe(true);

    const hit = getCachedResponse("k1");
    expect(hit?.body).toEqual(okBody);
    expect(hit?.headers["x-auth"]).toBeUndefined();

    const resp = buildCachedJsonResponse(hit);
    expect(resp.headers.get("x-9router-cache")).toBe("hit");

    vi.advanceTimersByTime(5001);
    expect(getCachedResponse("k1")).toBeNull();

    noteCacheBypass("streaming");
    const stats = getResponseCacheStats();
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(2);
    expect(stats.bypasses).toBe(1);
    expect(stats.evictions).toBe(1);
  });

  it("evicts least-recently-used entry when exceeding maxEntries and rejects oversized/error bodies", () => {
    recordCachedResponse("a", { body: okBody });
    recordCachedResponse("b", { body: okBody });
    recordCachedResponse("c", { body: okBody });
    // Touch "a" so "b" becomes LRU
    expect(getCachedResponse("a")).not.toBeNull();
    recordCachedResponse("d", { body: okBody });
    expect(getCachedResponse("b")).toBeNull();
    expect(getCachedResponse("a")).not.toBeNull();

    // Non-2xx & oversized bodies are never stored
    expect(recordCachedResponse("err", { body: okBody, status: 500 })).toBe(false);
    expect(recordCachedResponse("big", { body: { text: "x".repeat(5000) }, status: 200 })).toBe(false);
  });

  it("returns null on toggle-off even if entries existed", () => {
    recordCachedResponse("k1", { body: okBody });
    process.env.RESPONSE_CACHE_ENABLED = "false";
    expect(getCachedResponse("k1")).toBeNull();
    expect(recordCachedResponse("k2", { body: okBody })).toBe(false);
  });

  it("tracks totalBytes, hitRate, and supports runtime overrides over env vars", () => {
    process.env.RESPONSE_CACHE_ENABLED = "false";
    expect(getResponseCachePolicy().enabled).toBe(false);

    applyResponseCacheSettings({
      responseCacheEnabled: true,
      responseCacheTtlMs: 15000,
      responseCacheMaxEntries: 10,
      responseCacheMaxBodyBytes: 8192,
    });
    expect(getResponseCachePolicy()).toEqual({
      enabled: true,
      ttlMs: 15000,
      maxEntries: 10,
      maxBodyBytes: 8192,
    });

    expect(recordCachedResponse("k-rt", { body: okBody })).toBe(true);
    expect(getCachedResponse("k-rt")?.body).toEqual(okBody);
    expect(getCachedResponse("k-miss")).toBeNull();

    const stats = getResponseCacheStats();
    expect(stats.totalBytes).toBeGreaterThan(0);
    expect(stats.hitRate).toBeCloseTo(0.5, 5);

    clearResponseCache();
    expect(getResponseCacheStats().totalBytes).toBe(0);
    expect(getResponseCacheStats().hitRate).toBe(0);

    setResponseCacheOverride({ enabled: false });
    expect(getResponseCachePolicy().enabled).toBe(false);
    clearResponseCacheOverride();
    expect(getResponseCachePolicy().enabled).toBe(false);
  });
});
