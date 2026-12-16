import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  recordCachedResponse,
  getCachedResponseAsync,
  clearResponseCacheAsync,
  extractPromptText,
  extractSystemHash,
  computeTextEmbedding,
  cosineSimilarity,
  installResponseCacheStore,
} from "../../open-sse/services/responseCache.js";
import {
  setResponseCacheOverride,
  clearResponseCacheOverride,
} from "../../open-sse/config/responseCacheConfig.js";

describe("Semantic cache safety & accuracy (019)", () => {
  beforeEach(async () => {
    clearResponseCacheOverride();
    installResponseCacheStore(null);
    await clearResponseCacheAsync();
  });

  afterEach(async () => {
    clearResponseCacheOverride();
    installResponseCacheStore(null);
    await clearResponseCacheAsync();
    delete process.env.DATA_DIR;
  });

  it("excludes system prompt from extractPromptText and preserves latest user turn", () => {
    const longSystem = "You are a coding assistant. ".repeat(500); // > 13,000 chars
    const body = {
      messages: [
        { role: "system", content: longSystem },
        { role: "user", content: "hi" },
      ],
    };
    const promptText = extractPromptText(body);
    expect(promptText).toBe("user:hi");
    expect(extractSystemHash(body)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("prevents incident false-hit: Pi 'hi' must not match 'skill selector' '[]' under global scope", async () => {
    setResponseCacheOverride({
      enabled: true,
      l2Enabled: false,
      semanticEnabled: true,
      semanticThreshold: 0.92,
      cacheScope: "global",
      allowToolRequests: true,
    });

    const skillSelectorBody = {
      messages: [
        {
          role: "system",
          content: "You are a skill selector. Pick up to 5 most relevant skill names for the task. Reply ONLY with a JSON array. " + "skill-a: description. ".repeat(200),
        },
        { role: "user", content: "List skills for editing files" },
      ],
    };

    recordCachedResponse("key-skill-selector", {
      body: { choices: [{ message: { role: "assistant", content: "[]" } }] },
      status: 200,
      provider: "opencode",
      model: "deepseek-v4.1-flash-free",
      sourceFormat: "openai",
      promptText: extractPromptText(skillSelectorBody),
      systemHash: extractSystemHash(skillSelectorBody),
    });

    const piBody = {
      messages: [
        {
          role: "system",
          content: "You are a coding assistant running inside pi. Help users inspect files, run commands, and modify code. " + "rule-x: always verify. ".repeat(500),
        },
        { role: "user", content: "hi" },
      ],
    };

    const hit = await getCachedResponseAsync("key-pi-hi", {
      provider: "commandcode",
      model: "deepseek/deepseek-v4.1-flash",
      sourceFormat: "openai",
      tenantId: "anon",
      body: piBody,
      systemHash: extractSystemHash(piBody),
    });

    expect(hit).toBeNull();
  });

  it("prevents unrelated long prompts from colliding in 2048-dim embedding space", () => {
    const textA = Array.from({ length: 400 }, (_, i) => `alpha${i} database migration schema index`).join(" ");
    const textB = Array.from({ length: 400 }, (_, i) => `zephyr${i} rendering shader canvas geometry`).join(" ");
    const vecA = computeTextEmbedding(textA);
    const vecB = computeTextEmbedding(textB);
    expect(vecA.length).toBe(2048);
    expect(cosineSimilarity(vecA, vecB)).toBeLessThan(0.75);
  });

  it("blocks semantic lookup when tools are present even if allowToolRequests is true", async () => {
    setResponseCacheOverride({
      enabled: true,
      l2Enabled: false,
      semanticEnabled: true,
      semanticThreshold: 0.5,
      cacheScope: "global",
      allowToolRequests: true,
    });

    const seedBody = {
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "What is the weather in Hanoi today?" },
      ],
    };
    recordCachedResponse("key-no-tools", {
      body: { choices: [{ message: { role: "assistant", content: "Sunny" } }] },
      sourceFormat: "openai",
      promptText: extractPromptText(seedBody),
      systemHash: extractSystemHash(seedBody),
    });

    const toolBody = {
      tools: [{ type: "function", function: { name: "bash", parameters: {} } }],
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "What is the weather in Hanoi right now?" },
      ],
    };
    const hit = await getCachedResponseAsync("key-with-tools", {
      sourceFormat: "openai",
      body: toolBody,
      systemHash: extractSystemHash(toolBody),
    });

    expect(hit).toBeNull();
  });

  it("blocks semantic lookup for multi-turn conversations (>2 non-system messages)", async () => {
    setResponseCacheOverride({
      enabled: true,
      l2Enabled: false,
      semanticEnabled: true,
      semanticThreshold: 0.5,
      cacheScope: "global",
    });

    const singleTurn = {
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "hi" },
      ],
    };
    recordCachedResponse("key-single", {
      body: { choices: [{ message: { role: "assistant", content: "Hello!" } }] },
      sourceFormat: "openai",
      promptText: extractPromptText(singleTurn),
      systemHash: extractSystemHash(singleTurn),
    });

    const multiTurn = {
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "hi" },
        { role: "assistant", content: "Hello!" },
        { role: "user", content: "hi" },
      ],
    };
    const hit = await getCachedResponseAsync("key-multi", {
      sourceFormat: "openai",
      body: multiTurn,
      systemHash: extractSystemHash(multiTurn),
    });

    expect(hit).toBeNull();
  });

  it("persists systemHash in SQLite L2, enforces it on semantic candidates, and returns key + semanticScore", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-sem-safety-"));
    const prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
    vi.resetModules();
    const { createResponseCacheStoreAdapter } = await import("../../src/lib/db/repos/responseCacheRepo.js");
    installResponseCacheStore(createResponseCacheStoreAdapter());

    setResponseCacheOverride({
      enabled: true,
      l2Enabled: true,
      semanticEnabled: true,
      semanticThreshold: 0.85,
      cacheScope: "global",
    });

    const seedBody = {
      messages: [
        { role: "system", content: "Translate English to Vietnamese." },
        { role: "user", content: "Please explain how database connection pooling works in Node.js backend applications" },
      ],
    };
    recordCachedResponse("key-l2-translate", {
      body: { choices: [{ message: { role: "assistant", content: "Connection pooling reuses connections." } }] },
      sourceFormat: "openai",
      provider: "openai",
      model: "gpt-4o",
      promptText: extractPromptText(seedBody),
      systemHash: extractSystemHash(seedBody),
    });

    await new Promise((r) => setTimeout(r, 50));

    // Different system prompt -> must miss
    const diffSysBody = {
      messages: [
        { role: "system", content: "Summarize this text." },
        { role: "user", content: "Please explain how database connection pooling works in Node.js backend applications" },
      ],
    };
    const missHit = await getCachedResponseAsync("key-l2-miss", {
      sourceFormat: "openai",
      model: "gpt-4o",
      body: diffSysBody,
      systemHash: extractSystemHash(diffSysBody),
    });
    expect(missHit).toBeNull();

    // Same system prompt, nearly identical user prompt -> must hit with key & semanticScore
    const sameSysBody = {
      messages: [
        { role: "system", content: "Translate English to Vietnamese." },
        { role: "user", content: "Please explain how database connection pooling works in Node.js server applications" },
      ],
    };
    const goodHit = await getCachedResponseAsync("key-l2-good", {
      sourceFormat: "openai",
      model: "gpt-4o",
      body: sameSysBody,
      systemHash: extractSystemHash(sameSysBody),
    });
    expect(goodHit).not.toBeNull();
    expect(goodHit.layer).toBe("semantic");
    expect(goodHit.key).toBe("key-l2-translate");
    expect(goodHit.semanticScore).toBeGreaterThanOrEqual(0.85);

    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("never serves a semantic hit across models, tenants, or an empty systemHash", async () => {
    setResponseCacheOverride({
      enabled: true,
      l2Enabled: false,
      semanticEnabled: true,
      semanticThreshold: 0.5,
      cacheScope: "global",
    });

    const seedBody = {
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "Explain database connection pooling in Node.js" },
      ],
    };
    recordCachedResponse("key-model-x", {
      body: { choices: [{ message: { role: "assistant", content: "pooled" } }] },
      sourceFormat: "openai",
      provider: "openai",
      model: "gpt-4o",
      tenantId: "tenant-A",
      promptText: extractPromptText(seedBody),
      systemHash: extractSystemHash(seedBody),
    });

    const query = (overrides = {}) => ({
      sourceFormat: "openai",
      provider: "openai",
      model: "gpt-4o",
      tenantId: "tenant-A",
      body: seedBody,
      systemHash: extractSystemHash(seedBody),
      ...overrides,
    });

    // Same everything -> hit (control).
    expect(await getCachedResponseAsync("q-same", query())).not.toBeNull();
    // Different model -> miss, even under global scope.
    expect(await getCachedResponseAsync("q-model", query({ model: "claude-sonnet" }))).toBeNull();
    // Different tenant -> miss.
    expect(await getCachedResponseAsync("q-tenant", query({ tenantId: "tenant-B" }))).toBeNull();
    // Empty systemHash on the query -> miss.
    expect(await getCachedResponseAsync("q-nosys", query({ systemHash: "" }))).toBeNull();
  });

  it("never serves a semantic hit from an entry stored without a systemHash", async () => {
    setResponseCacheOverride({
      enabled: true,
      l2Enabled: false,
      semanticEnabled: true,
      semanticThreshold: 0.5,
      cacheScope: "global",
    });

    const body = {
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "Summarize the release notes" },
      ],
    };
    recordCachedResponse("key-no-syshash", {
      body: { choices: [{ message: { role: "assistant", content: "summary" } }] },
      sourceFormat: "openai",
      model: "gpt-4o",
      tenantId: "tenant-A",
      promptText: extractPromptText(body),
    });

    const hit = await getCachedResponseAsync("q-no-syshash", {
      sourceFormat: "openai",
      model: "gpt-4o",
      tenantId: "tenant-A",
      body,
      systemHash: extractSystemHash(body),
    });
    expect(hit).toBeNull();
  });

  it("passes model/systemHash/tenant filters to the L2 semantic candidate lookup", async () => {
    const seen = [];
    installResponseCacheStore({
      get: async () => null,
      set: async () => {},
      listSemanticCandidates: async (opts) => { seen.push(opts); return []; },
      stats: async () => ({}),
    });
    setResponseCacheOverride({
      enabled: true,
      l2Enabled: true,
      semanticEnabled: true,
      semanticThreshold: 0.85,
      cacheScope: "global",
    });

    const body = {
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "What is a LOD pipeline?" },
      ],
    };
    await getCachedResponseAsync("q-l2-opts", {
      sourceFormat: "openai",
      provider: "openai",
      model: "gpt-4o",
      tenantId: "tenant-A",
      body,
      systemHash: extractSystemHash(body),
    });

    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toMatchObject({
      sourceFormat: "openai",
      model: "gpt-4o",
      systemHash: extractSystemHash(body),
      tenantId: "tenant-A",
    });
  });
});
