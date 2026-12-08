import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildResponseCacheKey,
  recordCachedResponse,
  getCachedResponseAsync,
  getResponseCacheStatsAsync,
  listResponseCacheEntriesAsync,
  invalidateResponseCacheAsync,
  clearResponseCacheAsync,
  installResponseCacheStore,
  runStreamingWithSingleflight,
} from "../../open-sse/services/responseCache.js";
import {
  setResponseCacheOverride,
  clearResponseCacheOverride,
} from "../../open-sse/config/responseCacheConfig.js";

function makeTempDbEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-cache-v3-"));
  return { dir };
}

describe("Response Cache v3 upgrades", () => {
  let tmp;
  let prevDataDir;

  beforeEach(async () => {
    tmp = makeTempDbEnv();
    prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmp.dir;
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
      streamEnabled: true,
      singleflightEnabled: true,
      l2Enabled: true,
      compressL2: true,
      cacheScope: "per-identity",
    });
    await clearResponseCacheAsync();
  });

  afterEach(async () => {
    installResponseCacheStore(null);
    clearResponseCacheOverride();
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  });

  it("supports per-model shared cache scope vs per-identity isolation", () => {
    const req = { model: "gpt-4o", messages: [{ role: "user", content: "hello" }] };
    const k1 = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", credentials: { connectionId: "acc-1" }, body: req });
    const k2 = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", credentials: { connectionId: "acc-2" }, body: req });
    expect(k1).not.toBe(k2);

    setResponseCacheOverride({ cacheScope: "per-model" });
    const s1 = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", credentials: { connectionId: "acc-1" }, body: req });
    const s2 = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", credentials: { connectionId: "acc-2" }, body: req });
    expect(s1).toBe(s2);

    // cross-provider: same model across different providers matches; different models differ
    setResponseCacheOverride({ cacheScope: "cross-provider" });
    const cp1 = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", credentials: { connectionId: "acc-1" }, body: req });
    const cp2 = buildResponseCacheKey({ provider: "openrouter", model: "gpt-4o", sourceFormat: "openai", credentials: { connectionId: "acc-2" }, body: req });
    const cpDiffModel = buildResponseCacheKey({ provider: "anthropic", model: "claude-sonnet-4-6", sourceFormat: "openai", credentials: { connectionId: "acc-1" }, body: req });
    expect(cp1).toBe(cp2);
    expect(cp1).not.toBe(cpDiffModel);

    // global: different provider & different model match when sourceFormat & prompt match, while preserving sourceFormat isolation
    setResponseCacheOverride({ cacheScope: "global" });
    const g1 = buildResponseCacheKey({ provider: "openai", model: "gpt-4o", sourceFormat: "openai", credentials: { connectionId: "acc-1" }, body: { model: "gpt-4o", messages: req.messages } });
    const g2 = buildResponseCacheKey({ provider: "anthropic", model: "claude-sonnet-4-6", sourceFormat: "openai", credentials: { connectionId: "acc-2" }, body: { model: "claude-sonnet-4-6", messages: req.messages } });
    const gDiffFmt = buildResponseCacheKey({ provider: "anthropic", model: "claude-sonnet-4-6", sourceFormat: "claude", credentials: { connectionId: "acc-2" }, body: { model: "claude-sonnet-4-6", messages: req.messages } });
    expect(g1).toBe(g2);
    expect(g1).not.toBe(gDiffFmt);
  });

  it("compresses L2 bodies with gzip and remains backward-compatible with uncompressed rows", async () => {
    const longText = "Hello world! ".repeat(200);
    const key = buildResponseCacheKey({
      provider: "openai",
      model: "gpt-4o",
      sourceFormat: "openai",
      credentials: { connectionId: "acc-1" },
      body: { model: "gpt-4o", messages: [{ role: "user", content: "compress test" }] },
    });

    recordCachedResponse(key, {
      body: { id: "1", choices: [{ message: { role: "assistant", content: longText } }] },
      usage: { prompt_tokens: 10, completion_tokens: 400 },
      savedCost: 0.0123,
      provider: "openai",
      model: "gpt-4o",
      sourceFormat: "openai",
    });

    await new Promise((r) => setTimeout(r, 100));

    const stats = await getResponseCacheStatsAsync({ period: "all" });
    expect(stats.l2Size).toBe(1);
    expect(stats.l2RawBytes).toBeGreaterThan(stats.l2Bytes);

    const listed = await listResponseCacheEntriesAsync({ q: "gpt-4o" });
    expect(listed.total).toBe(1);
    expect(listed.entries[0].model).toBe("gpt-4o");
    expect(listed.entries[0].rawBytes).toBeGreaterThan(listed.entries[0].bytes);
  });

  it("persists telemetry across L1 clears and supports selective invalidation by model", async () => {
    const kA = buildResponseCacheKey({
      provider: "openai",
      model: "gpt-4o",
      sourceFormat: "openai",
      credentials: { connectionId: "acc-1" },
      body: { model: "gpt-4o", messages: [{ role: "user", content: "A" }] },
    });
    const kB = buildResponseCacheKey({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      sourceFormat: "claude",
      credentials: { connectionId: "acc-1" },
      body: { model: "claude-sonnet-4-6", messages: [{ role: "user", content: "B" }] },
    });

    recordCachedResponse(kA, {
      body: { choices: [{ message: { content: "resp A" } }] },
      usage: { prompt_tokens: 100, completion_tokens: 50 },
      savedCost: 0.005,
      provider: "openai",
      model: "gpt-4o",
    });
    recordCachedResponse(kB, {
      body: { content: [{ type: "text", text: "resp B" }] },
      usage: { input_tokens: 200, output_tokens: 80 },
      savedCost: 0.01,
      provider: "anthropic",
      model: "claude-sonnet-4-6",
    });

    await new Promise((r) => setTimeout(r, 80));
    const hitA = await getCachedResponseAsync(kA);
    expect(hitA).not.toBeNull();
    await new Promise((r) => setTimeout(r, 80));

    const stats = await getResponseCacheStatsAsync({ period: "today" });
    expect(stats.hits).toBeGreaterThanOrEqual(1);
    expect(stats.savedPromptTokens).toBeGreaterThanOrEqual(100);
    expect(stats.savedCost).toBeGreaterThanOrEqual(0.005);

    const inv = await invalidateResponseCacheAsync({ model: "gpt-4o" });
    expect(inv.deleted).toBeGreaterThanOrEqual(1);

    const afterA = await getCachedResponseAsync(kA);
    const afterB = await getCachedResponseAsync(kB);
    expect(afterA).toBeNull();
    expect(afterB).not.toBeNull();
  });

  it("coalesces concurrent identical streaming misses via runStreamingWithSingleflight", async () => {
    const key = "stream-sf-key-1";
    let upstreamCalls = 0;

    const makeLeader = () =>
      runStreamingWithSingleflight(key, async () => {
        upstreamCalls++;
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          async start(controller) {
            controller.enqueue(encoder.encode("data: {\"chunk\":1}\n\n"));
            await new Promise((r) => setTimeout(r, 40));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return {
          success: true,
          response: new Response(stream, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          }),
        };
      });

    const [r1, r2] = await Promise.all([makeLeader(), makeLeader()]);
    expect(upstreamCalls).toBe(1);
    expect(r1.shared).toBe(false);
    expect(r2.shared).toBe(true);

    const [t1, t2] = await Promise.all([r1.outcome.response.text(), r2.outcome.response.text()]);
    expect(t1).toContain("data: [DONE]");
    expect(t2).toContain("data: [DONE]");
  });

  it("reads legacy uncompressed L2 rows and fails open on corrupted gzip L2 payloads", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    const now = Date.now();
    db.run(
      `INSERT INTO responseCache(key, tenantId, provider, model, sourceFormat, body, bodyEncoding, rawBytes, hitCount, status, headers, usage, savedCost, bytes, createdAt, expiresAt, lastAccessedAt)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["legacy-uncompressed-k", "anon", "openai", "gpt-4o", "openai", JSON.stringify({ ok: "legacy" }), "none", 15, 0, 200, "{}", null, 0, 15, now, now + 60000, now]
    );
    db.run(
      `INSERT INTO responseCache(key, tenantId, provider, model, sourceFormat, body, bodyEncoding, rawBytes, hitCount, status, headers, usage, savedCost, bytes, createdAt, expiresAt, lastAccessedAt)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["corrupted-gzip-k", "anon", "openai", "gpt-4o", "openai", "not-valid-gzip-base64!!!", "gzip", 24, 0, 200, "{}", null, 0, 24, now, now + 60000, now]
    );

    const legacyHit = await getCachedResponseAsync("legacy-uncompressed-k");
    expect(legacyHit?.body).toEqual({ ok: "legacy" });
    expect(legacyHit?.layer).toBe("l2");

    const corruptHit = await getCachedResponseAsync("corrupted-gzip-k");
    expect(corruptHit).toBeNull();
  });

  it("still bypasses tool calls and explicit bypass headers even in global scope", async () => {
    const { shouldBypassResponseCache } = await import("../../open-sse/services/responseCache.js");
    setResponseCacheOverride({ cacheScope: "global" });

    expect(
      shouldBypassResponseCache({
        clientRequestedStreaming: false,
        body: { model: "gpt-4o", messages: [{ role: "user", content: "hi" }], tools: [{ type: "function", function: { name: "f" } }] },
        headers: {},
      })
    ).toEqual({ bypass: true, reason: "tool_request" });

    expect(
      shouldBypassResponseCache({
        clientRequestedStreaming: false,
        body: { model: "gpt-4o", messages: [{ role: "user", content: "hi" }] },
        headers: { "x-9router-cache-bypass": "1" },
      })
    ).toEqual({ bypass: true, reason: "header_bypass" });

    expect(
      shouldBypassResponseCache({
        clientRequestedStreaming: false,
        body: { model: "gpt-4o", messages: [{ role: "user", content: "hi" }] },
        headers: { "cache-control": "no-cache" },
      })
    ).toEqual({ bypass: true, reason: "header_bypass" });
  });

  it("fails open cleanly when streaming singleflight leader fails upstream", async () => {
    const res = await runStreamingWithSingleflight("stream-sf-fail-1", async () => ({
      success: false,
      response: new Response("upstream error", { status: 502 }),
    }));
    expect(res.shared).toBe(false);
    expect(res.outcome.success).toBe(false);
    expect(res.outcome.response.status).toBe(502);
  });
});
