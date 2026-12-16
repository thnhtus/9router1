import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  buildResponseCacheKey,
  shouldBypassResponseCache,
  responseHasToolCalls,
  getCachedResponse,
  getCachedResponseAsync,
  recordCachedResponse,
  noteCacheBypass,
  getResponseCacheStats,
  getResponseCacheStatsAsync,
  clearResponseCache,
  clearResponseCacheAsync,
  buildCachedJsonResponse,
  buildCachedStreamResponse,
  assembleCachedBodyFromStream,
  installResponseCacheStore,
  runWithSingleflight,
} from "../../open-sse/services/responseCache.js";
import {
  setResponseCacheOverride,
  clearResponseCacheOverride,
  applyResponseCacheSettings,
  getResponseCachePolicy,
} from "../../open-sse/config/responseCacheConfig.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

  const ENV_KEYS = [
  "RESPONSE_CACHE_ENABLED",
  "RESPONSE_CACHE_TTL_MS",
  "RESPONSE_CACHE_MAX_ENTRIES",
  "RESPONSE_CACHE_MAX_BODY_BYTES",
  "RESPONSE_CACHE_STREAM_ENABLED",
  "RESPONSE_CACHE_SINGLEFLIGHT_ENABLED",
  "RESPONSE_CACHE_L2_ENABLED",
  "RESPONSE_CACHE_MAX_DISK_BYTES",
  "RESPONSE_CACHE_IGNORE_FIELDS",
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
  installResponseCacheStore(null);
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

  it("isolates keys by session id, omitting the field when absent", () => {
    const base = { provider: "openai", model: "gpt-4o", sourceFormat: "openai", credentials: { connectionId: "c1" }, body: baseBody };
    const kNoSession = buildResponseCacheKey(base);
    expect(buildResponseCacheKey({ ...base, sessionId: "" })).toBe(kNoSession);
    expect(buildResponseCacheKey({ ...base, sessionId: "session-A" })).not.toBe(kNoSession);
    expect(buildResponseCacheKey({ ...base, sessionId: "session-A" })).toBe(buildResponseCacheKey({ ...base, sessionId: "session-A" }));
    expect(buildResponseCacheKey({ ...base, sessionId: "session-A" })).not.toBe(buildResponseCacheKey({ ...base, sessionId: "session-B" }));
  });

  it("keeps keys distinct across a parameterized session × model × provider × system-prompt grid", () => {
    const sessions = ["", "s1", "s2", "s3", "s4"];
    const models = ["gpt-4o", "gpt-4.1", "o3", "claude-sonnet", "gemini-pro"];
    const providers = ["openai", "anthropic"];
    const systems = ["sys-A", "sys-B"];
    let cases = 0;
    for (const sessionId of sessions) {
      for (const model of models) {
        for (const provider of providers) {
          for (const system of systems) {
            const body = { model, messages: [{ role: "system", content: system }, { role: "user", content: "grid prompt" }] };
            const base = { provider, model, sourceFormat: "openai", credentials: { connectionId: "c1" }, body, sessionId };
            const key = buildResponseCacheKey(base);
            expect(key).toMatch(/^[a-f0-9]{64}$/);
            expect(buildResponseCacheKey({ ...base, sessionId: sessionId ? `${sessionId}-other` : "s-other" })).not.toBe(key);
            expect(buildResponseCacheKey({ ...base, model: `${model}-other` })).not.toBe(key);
            cases++;
          }
        }
      }
    }
    expect(cases).toBeGreaterThanOrEqual(100);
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

  it("versions the key by scope so entries from another scope never hit", () => {
    const base = { provider: "openai", model: "gpt-4o", sourceFormat: "openai", credentials: { connectionId: "c1" }, body: baseBody };
    setResponseCacheOverride({ enabled: true, cacheScope: "global" });
    const kGlobal = buildResponseCacheKey(base);
    setResponseCacheOverride({ enabled: true, cacheScope: "per-identity" });
    const kIdentity = buildResponseCacheKey(base);
    expect(kGlobal).not.toBe(kIdentity);
    expect(buildResponseCacheKey(base)).toBe(kIdentity);
    setResponseCacheOverride({ enabled: true, cacheScope: "global" });
    expect(buildResponseCacheKey(base)).toBe(kGlobal);
    clearResponseCacheOverride();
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
    process.env.RESPONSE_CACHE_STREAM_ENABLED = "false";
    expect(shouldBypassResponseCache({ clientRequestedStreaming: true, body: baseBody })).toEqual({ bypass: true, reason: "streaming" });
    process.env.RESPONSE_CACHE_STREAM_ENABLED = "true";
    expect(shouldBypassResponseCache({ clientRequestedStreaming: true, body: baseBody })).toEqual({ bypass: false, reason: null });
    expect(shouldBypassResponseCache({ clientRequestedStreaming: false, body: baseBody, headers: { "Cache-Control": "no-cache" } })).toEqual({ bypass: true, reason: "header_bypass" });
    expect(shouldBypassResponseCache({ clientRequestedStreaming: false, body: baseBody, headers: { "x-9router-cache-bypass": "1" } })).toEqual({ bypass: true, reason: "header_bypass" });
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
      streamEnabled: true,
      singleflightEnabled: true,
      l2Enabled: true,
      maxDiskBytes: 50 * 1024 * 1024,
      ignoreFields: ["user", "metadata", "prompt_cache_key"],
      cacheScope: "per-identity",
      compressL2: true,
      allowToolRequests: false,
      autoPromptCache: true,
      promptCacheProviderOverrides: {},
      maskPatterns: [],
      routeRules: [],
      semanticEnabled: false,
      semanticThreshold: 0.92,
      l2Backend: "sqlite",
      redisUrl: "",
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

  it("ignores configured volatile fields (user, metadata, prompt_cache_key) in cache key", () => {
    const k1 = buildResponseCacheKey({
      provider: "openai",
      model: "gpt-4o",
      sourceFormat: "openai",
      credentials: { connectionId: "c1" },
      body: { model: "gpt-4o", messages: [{ role: "user", content: "hi" }], user: "u1", prompt_cache_key: "pk1", metadata: { trace: 1 } },
    });
    const k2 = buildResponseCacheKey({
      provider: "openai",
      model: "gpt-4o",
      sourceFormat: "openai",
      credentials: { connectionId: "c1" },
      body: { model: "gpt-4o", messages: [{ role: "user", content: "hi" }], user: "u2", prompt_cache_key: "pk2", metadata: { trace: 2 } },
    });
    expect(k1).toBe(k2);
  });

  it("synthesizes SSE replay responses for openai, claude, and openai-responses", async () => {
    const body = assembleCachedBodyFromStream({
      content: "Hello world",
      thinking: "step 1",
      usage: { prompt_tokens: 10, completion_tokens: 5 },
      model: "gpt-4o",
      sourceFormat: "openai",
    });
    recordCachedResponse("stream-k", { body, status: 200, usage: { prompt_tokens: 10, completion_tokens: 5 }, savedCost: 0.005 });
    const hit = getCachedResponse("stream-k");

    const sseOpenAI = await buildCachedStreamResponse(hit, "openai").text();
    expect(sseOpenAI).toContain("Hello world");
    expect(sseOpenAI).toContain("data: [DONE]");

    const sseClaude = await buildCachedStreamResponse(hit, "claude").text();
    expect(sseClaude).toContain("event: message_start");
    expect(sseClaude).toContain("Hello world");
    expect(sseClaude).toContain("event: message_stop");

    const sseResp = await buildCachedStreamResponse(hit, "openai-responses").text();
    expect(sseResp).toContain("event: response.created");
    expect(sseResp).toContain("event: response.completed");
  });

  it("keeps cache counters in the stored usage so replayed hits report the real prompt split", () => {
    recordCachedResponse("usage-k", {
      body: okBody,
      status: 200,
      usage: {
        prompt_tokens: 1200,
        completion_tokens: 80,
        cached_tokens: 900,
        cache_creation_input_tokens: 100,
      },
    });
    const hit = getCachedResponse("usage-k");
    expect(hit.usage).toEqual({
      prompt_tokens: 1200,
      completion_tokens: 80,
      cached_tokens: 900,
      cache_creation_input_tokens: 100,
    });

    // Nested-only shape (buildUsage output) is normalized to the flat keys too.
    recordCachedResponse("usage-k2", {
      body: okBody,
      status: 200,
      usage: { prompt_tokens: 600, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 512 } },
    });
    expect(getCachedResponse("usage-k2").usage).toEqual({ prompt_tokens: 600, completion_tokens: 20, cached_tokens: 512 });

    // Zero cache counters stay omitted instead of being written as 0.
    recordCachedResponse("usage-k3", { body: okBody, status: 200, usage: { prompt_tokens: 10, completion_tokens: 5 } });
    expect(getCachedResponse("usage-k3").usage).toEqual({ prompt_tokens: 10, completion_tokens: 5 });
  });

  it("coalesces concurrent misses via runWithSingleflight and tracks savings telemetry", async () => {
    let calls = 0;
    const leaderFn = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 15));
      return { ok: true, body: okBody, status: 200, usage: { prompt_tokens: 100, completion_tokens: 20 }, savedCost: 0.01 };
    };
    const [r1, r2, r3] = await Promise.all([
      runWithSingleflight("sf-k", leaderFn),
      runWithSingleflight("sf-k", leaderFn),
      runWithSingleflight("sf-k", leaderFn),
    ]);
    expect(calls).toBe(1);
    expect(r1.shared).toBe(false);
    expect(r2.shared).toBe(true);
    expect(r3.shared).toBe(true);
    const stats = getResponseCacheStats();
    expect(stats.singleflightJoined).toBe(2);
    expect(stats.savedPromptTokens).toBe(200);
    expect(stats.savedCompletionTokens).toBe(40);
    expect(stats.savedCost).toBeCloseTo(0.02, 6);
  });

  it("persists to SQLite L2, promotes on L1 miss, and wipes both on clearResponseCacheAsync", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-l2-cache-"));
    const prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
    try {
      vi.resetModules();
      const db = await import("@/lib/db/index.js");
      await db.initDb();
      const adapter = db.createResponseCacheStoreAdapter();
      installResponseCacheStore(adapter);

      recordCachedResponse("l2-k", {
        body: okBody,
        status: 200,
        usage: { prompt_tokens: 500, completion_tokens: 50 },
        savedCost: 0.02,
        provider: "openai",
        model: "gpt-4o",
        sourceFormat: "openai",
        tenantId: "conn-1",
      });

      // Wait briefly for fire-and-forget L2 write
      await new Promise((r) => setTimeout(r, 40));

      // Clear only L1 store via getResponseCacheStats check after resetting L1 map via toggle or separate lookup
      const l2StatsBefore = await getResponseCacheStatsAsync();
      expect(l2StatsBefore.l2Size).toBe(1);

      // Wipe L1 manually by removing from L2? No, clear L1 only using clearResponseCache? clearResponseCache clears L2 too.
      // Instead test direct L2 read by deleting L1 via expired TTL? Better: verify adapter.get returns L2 entry,
      // and test clearResponseCacheAsync wipes L2 to 0.
      const directL2 = await adapter.get("l2-k");
      expect(directL2?.body).toEqual(okBody);
      expect(directL2?.layer).toBe("l2");

      // Simulate cold L1 by installing adapter on fresh state key, or testing getCachedResponseAsync with a second key stored via adapter.set
      await adapter.set("l2-cold", {
        body: okBody,
        status: 200,
        headers: {},
        usage: { prompt_tokens: 300, completion_tokens: 30 },
        savedCost: 0.01,
        bytes: 100,
        createdAt: Date.now() - 2000,
        expiresAt: Date.now() + 60000,
      });
      const promoted = await getCachedResponseAsync("l2-cold");
      expect(promoted?.layer).toBe("l2");
      expect(promoted?.body).toEqual(okBody);

      const st = await getResponseCacheStatsAsync();
      expect(st.l2Hits).toBe(1);
      expect(st.savedPromptTokens).toBe(300);

      await clearResponseCacheAsync();
      const stCleared = await getResponseCacheStatsAsync();
      expect(stCleared.size).toBe(0);
      expect(stCleared.l2Size).toBe(0);
    } finally {
      installResponseCacheStore(null);
      if (prevDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prevDataDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
