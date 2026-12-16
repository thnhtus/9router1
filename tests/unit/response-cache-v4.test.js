import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildResponseCacheKey,
  shouldBypassResponseCache,
  resolveEffectiveCachePolicy,
  recordCachedResponse,
  getCachedResponseAsync,
  clearResponseCacheAsync,
  installResponseCacheStore,
  extractPromptText,
  extractSystemHash,
  computeTextEmbedding,
} from "../../open-sse/services/responseCache.js";
import {
  setResponseCacheOverride,
  clearResponseCacheOverride,
} from "../../open-sse/config/responseCacheConfig.js";
import { createRedisResponseCacheStoreAdapter } from "../../src/lib/cache/redisResponseCacheStore.js";

describe("Response Cache v4 upgrades", () => {
  let tmpDir;
  let prevDataDir;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-cache-v4-"));
    prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
    vi.resetModules();
    const db = await import("@/lib/db/index.js");
    await db.initDb();
    installResponseCacheStore(db.createResponseCacheStoreAdapter());
    clearResponseCacheOverride();
    setResponseCacheOverride({
      enabled: true,
      ttlMs: 60000,
      maxEntries: 50,
      maxBodyBytes: 1024 * 1024,
      l2Enabled: true,
      compressL2: true,
      cacheScope: "global",
    });
    await clearResponseCacheAsync();
  });

  afterEach(() => {
    installResponseCacheStore(null);
    clearResponseCacheOverride();
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("masks volatile timestamps, UUIDs, and custom regexes in cache key without mutating input", () => {
    setResponseCacheOverride({
      maskPatterns: ["iso_timestamp", "uuid", "req_\\d+", "[unclosed("],
    });
    const body1 = {
      model: "gpt-4o",
      messages: [{ role: "user", content: "Time 2026-12-08T16:10:00Z id 550e8400-e29b-41d4-a716-446655440000 req_123: summarize" }],
    };
    const body2 = {
      model: "gpt-4o",
      messages: [{ role: "user", content: "Time 2026-12-09T09:00:00+07:00 id 123e4567-e89b-12d3-a456-426614174000 req_999: summarize" }],
    };
    const k1 = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", body: body1 });
    const k2 = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", body: body2 });
    expect(k1).toBe(k2);
    expect(body1.messages[0].content).toContain("req_123");
  });

  it("evaluates per-route cache rules for wildcard bypass and scope/ttl overrides", () => {
    setResponseCacheOverride({
      enabled: true,
      cacheScope: "per-identity",
      ttlMs: 60000,
      routeRules: [
        { id: "skip-reasoning", match: { model: "o3*" }, action: "bypass" },
        { id: "mini-global", match: { model: "gpt-4o-mini", provider: "openai" }, action: "cache", scope: "global", ttlMs: 300000 },
      ],
    });

    const bypassCheck = shouldBypassResponseCache({
      clientRequestedStreaming: false,
      body: { model: "o3-mini", messages: [{ role: "user", content: "hi" }] },
      headers: {},
      provider: "openai",
      model: "o3-mini",
    });
    expect(bypassCheck).toEqual({ bypass: true, reason: "route_rule" });

    const miniPolicy = resolveEffectiveCachePolicy({ provider: "openai", model: "gpt-4o-mini" });
    expect(miniPolicy.cacheScope).toBe("global");
    expect(miniPolicy.ttlMs).toBe(300000);
    expect(miniPolicy.matchedRuleId).toBe("mini-global");
  });

  it("matches paraphrased queries via semantic cache when enabled and skips high temperature", async () => {
    setResponseCacheOverride({
      semanticEnabled: true,
      semanticThreshold: 0.7,
      cacheScope: "global",
    });

    const origBody = {
      model: "gpt-4o",
      system: "You are a helpful assistant.",
      messages: [{ role: "user", content: "Explain how response cache works in 9Router proxy" }],
    };
    const origKey = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", body: origBody });
    const promptText = extractPromptText(origBody);
    recordCachedResponse(origKey, {
      body: { id: "sem-1", choices: [{ message: { role: "assistant", content: "Semantic cached reply" } }] },
      provider: "openai",
      model: "gpt-4o",
      sourceFormat: "openai",
      promptText,
      systemHash: extractSystemHash(origBody),
      embedding: computeTextEmbedding(promptText),
    });

    const similarBody = {
      model: "claude-sonnet-4-6",
      system: "You are a helpful assistant.",
      messages: [{ role: "user", content: "Please explain how response cache works in 9Router proxy?" }],
    };
    const similarKey = buildResponseCacheKey({ provider: "anthropic", model: "gpt-4o", sourceFormat: "openai", body: similarBody });
    expect(similarKey).not.toBe(origKey);

    const hit = await getCachedResponseAsync(similarKey, {
      provider: "anthropic",
      model: "gpt-4o",
      sourceFormat: "openai",
      body: similarBody,
      systemHash: extractSystemHash(similarBody),
    });
    expect(hit).not.toBeNull();
    expect(hit.layer).toBe("semantic");
    expect(hit.body.choices[0].message.content).toBe("Semantic cached reply");

    // High temperature skips semantic matching
    const creativeBody = { ...similarBody, temperature: 0.9 };
    const miss = await getCachedResponseAsync(similarKey, {
      provider: "anthropic",
      model: "gpt-4o",
      sourceFormat: "openai",
      body: creativeBody,
      systemHash: extractSystemHash(creativeBody),
    });
    expect(miss).toBeNull();
  });

  it("does not serve a semantic hit to a different model in global scope", async () => {
    setResponseCacheOverride({
      semanticEnabled: true,
      semanticThreshold: 0.7,
      cacheScope: "global",
    });

    const origBody = {
      model: "gpt-4o",
      system: "You are a helpful assistant.",
      messages: [{ role: "user", content: "Explain how response cache works in 9Router proxy" }],
    };
    const origKey = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", body: origBody });
    const promptText = extractPromptText(origBody);
    recordCachedResponse(origKey, {
      body: { id: "sem-2", choices: [{ message: { role: "assistant", content: "Semantic cached reply" } }] },
      provider: "openai",
      model: "gpt-4o",
      sourceFormat: "openai",
      promptText,
      systemHash: extractSystemHash(origBody),
      embedding: computeTextEmbedding(promptText),
    });

    const otherModelBody = {
      model: "claude-sonnet-4-6",
      system: "You are a helpful assistant.",
      messages: [{ role: "user", content: "Please explain how response cache works in 9Router proxy?" }],
    };
    const hit = await getCachedResponseAsync("key-other-model", {
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      sourceFormat: "openai",
      body: otherModelBody,
      systemHash: extractSystemHash(otherModelBody),
    });
    expect(hit).toBeNull();
  });

  it("fails open cleanly in Redis L2 store adapter when Redis is unreachable", async () => {
    const adapter = createRedisResponseCacheStoreAdapter("redis://127.0.0.1:63999");
    expect(await adapter.get("missing-k")).toBeNull();
    expect(await adapter.set("k1", { body: { ok: true }, expiresAt: Date.now() + 60000 })).toBe(true);
    const hit = await adapter.get("k1");
    expect(hit?.body).toEqual({ ok: true });
    expect(await adapter.del("k1")).toBe(true);
  });
});
