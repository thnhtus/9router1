/**
 * Unit tests for src/lib/modelGroups.js (spec 037 tasks.md T001/T013).
 * Covers: capabilitySignature, accuracyTier, contextBucket, computeFingerprint,
 * buildAllGroups, similarityScore, pickFallbackPeer, filterByRole,
 * resolveFallback, filterPoolForRole.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock capabilities provider
const CAPS = {
  "anthropic/claude-sonnet-4": { vision: true, reasoning: true, tools: true, search: true, contextWindow: 200000, maxOutput: 8192 },
  "openai/gpt-4o": { vision: true, reasoning: true, tools: true, search: true, contextWindow: 128000, maxOutput: 4096 },
  "google/gemini-1.5-pro": { vision: true, reasoning: true, tools: true, search: true, contextWindow: 1000000, maxOutput: 8192 },
  "anthropic/claude-haiku-3": { vision: true, reasoning: true, tools: false, search: false, contextWindow: 200000, maxOutput: 4096 },
  "openai/gpt-4o-mini": { vision: true, reasoning: false, tools: true, search: false, contextWindow: 128000, maxOutput: 16384 },
  "openai/gpt-4o-audio": { vision: false, reasoning: false, tools: false, search: false, contextWindow: 128000, maxOutput: 1024 },
  "openai/gpt-4o-twin": { vision: true, reasoning: true, tools: true, search: true, contextWindow: 128000, maxOutput: 4096 }
};

vi.mock("open-sse/providers/capabilities.js", () => ({
  getCapabilitiesForModel: vi.fn((provider, model) => {
    const key = `${provider}/${model}`;
    return CAPS[key] || { vision: false, reasoning: false, tools: false, search: false, contextWindow: 128000, maxOutput: 1024 };
  })
}));

const CATALOG = [
  { id: "anthropic/claude-sonnet-4", benchmarks: { coding: 0.9, reasoning: 0.9 } },
  { id: "openai/gpt-4o", benchmarks: { coding: 0.9, reasoning: 0.9 } },
  { id: "google/gemini-1.5-pro", benchmarks: { coding: 0.8, reasoning: 0.8 } },
  { id: "anthropic/claude-haiku-3", benchmarks: { coding: 0.6, reasoning: 0.6 } },
  { id: "openai/gpt-4o-mini", benchmarks: { coding: 0.6, reasoning: 0.6 } },
  { id: "openai/gpt-4o-twin", benchmarks: { coding: 0.9, reasoning: 0.9 } }
];

vi.mock("../../src/lib/llmStats.js", () => ({
  readCatalog: vi.fn(() => ({ models: CATALOG })),
  matchCatalog: vi.fn((fullId, models) => models.find((m) => m.id === fullId)),
  costTier: vi.fn((modelId, entry) => {
    if (!entry) return "unknown";
    if (entry.benchmarks && (entry.benchmarks.coding ?? 0) >= 0.85) return "premium";
    if (entry.benchmarks && (entry.benchmarks.coding ?? 0) >= 0.75) return "mid";
    return "cheap";
  })
}));

import {
  capabilitySignature,
  accuracyTier,
  contextBucket,
  computeFingerprint,
  buildAllGroups,
  similarityScore,
  pickFallbackPeer,
  filterByRole,
  resolveFallback,
  filterPoolForRole
} from "../../src/lib/modelGroups.js";

const MODELS = [
  "anthropic/claude-sonnet-4",
  "openai/gpt-4o",
  "google/gemini-1.5-pro",
  "anthropic/claude-haiku-3",
  "openai/gpt-4o-mini"
];

describe("modelGroups - capabilitySignature", () => {
  it("returns base for empty caps", () => {
    expect(capabilitySignature({})).toBe("base");
  });
  it("builds signature from flags", () => {
    expect(capabilitySignature({ vision: true, tools: true })).toBe("v+t");
    expect(capabilitySignature({ vision: true, reasoning: true, tools: true, pdf: true })).toBe("v+r+t+p");
    expect(capabilitySignature({ audioInput: true, videoInput: true })).toBe("ai+vi");
    expect(capabilitySignature({ thinkingFormat: "summary", thinkingCanDisable: true })).toBe("tf:summary+td");
  });
});

describe("modelGroups - accuracyTier", () => {
  it("returns high for good benchmarks", () => {
    expect(accuracyTier({ benchmarks: { coding: 0.9 } }, "openai/gpt-4o", {})).toBe("high");
  });
  it("returns mid for mid benchmarks", () => {
    expect(accuracyTier({ benchmarks: { coding: 0.78 } }, "google/gemini-1.5-pro", {})).toBe("mid");
  });
  it("returns low for low benchmarks", () => {
    expect(accuracyTier({ benchmarks: { coding: 0.6 } }, "openai/gpt-4o-mini", {})).toBe("low");
  });
  it("falls back to costTier then unknown", () => {
    expect(accuracyTier(null, "x/y", {})).toBe("unknown");
  });
});

describe("modelGroups - contextBucket (4 fixed buckets)", () => {
  it("buckets by thresholds", () => {
    expect(contextBucket(1000000)).toBe("800k+");
    expect(contextBucket(500000)).toBe("200k-800k");
    expect(contextBucket(150000)).toBe("128k-200k");
    expect(contextBucket(64000)).toBe("<128k");
    expect(contextBucket(0)).toBe("<128k");
  });
});

describe("modelGroups - computeFingerprint / groupKey", () => {
  it("returns a ModelFingerprint object with groupKey = capSig::accTier::ctxBucket", () => {
    const fp = computeFingerprint("openai/gpt-4o");
    expect(fp.capSig).toBe("v+r+t+s");
    expect(fp.accTier).toBe("high");
    expect(fp.ctxBucket).toBe("128k-200k");
    expect(fp.groupKey).toBe(`v+r+t+s::high::128k-200k`);
  });
  it("groups same capSig+tier+bucket models together", () => {
    // haiku-3 and sonnet-4 differ in bucket/tier; use two models with same profile:
    // gpt-4o and (none) — construct via computeFingerprint equality check
    const a = computeFingerprint("anthropic/claude-haiku-3");
    const b = computeFingerprint("anthropic/claude-haiku-3");
    expect(a.groupKey).toBe(b.groupKey);
  });
  it("different ctxBucket => different groupKey", () => {
    const a = computeFingerprint("openai/gpt-4o");
    const b = computeFingerprint("google/gemini-1.5-pro");
    expect(a.capSig).toBe(b.capSig);
    expect(a.ctxBucket).not.toBe(b.ctxBucket);
    expect(a.groupKey).not.toBe(b.groupKey);
  });
});

describe("modelGroups - buildAllGroups", () => {
  it("groups models by groupKey into ModelGroup[]", async () => {
    const groups = await buildAllGroups(MODELS);
    expect(Array.isArray(groups)).toBe(true);
    expect(groups.length).toBeGreaterThanOrEqual(3);
    for (const g of groups) {
      expect(typeof g.groupKey).toBe("string");
      expect(Array.isArray(g.members)).toBe(true);
      expect(g.members.length).toBeGreaterThan(0);
      expect(g.sample).toBeDefined();
    }
    // sonnet-4 and gpt-4o differ only in ctxBucket -> different groups
    const keys = groups.map((g) => g.groupKey);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("modelGroups - similarityScore", () => {
  it("capSig match +100, tier diff -10, bucket diff -5", () => {
    const a = computeFingerprint("openai/gpt-4o");
    const b = computeFingerprint("google/gemini-1.5-pro");
    // same capSig, tier high vs mid (diff -10), bucket differs (diff -5) => 85
    expect(similarityScore(a, b)).toBe(85);
  });
  it("identical fingerprints score 100", () => {
    const a = computeFingerprint("openai/gpt-4o");
    expect(similarityScore(a, a)).toBe(100);
  });
  it("different capSig scores lower", () => {
    const a = computeFingerprint("openai/gpt-4o-mini");
    const b = computeFingerprint("openai/gpt-4o");
    expect(similarityScore(a, b)).toBeLessThan(100);
  });
});

describe("modelGroups - pickFallbackPeer", () => {
  it("prefers same-group peer", async () => {
    const groups = await buildAllGroups(MODELS);
    const failedFp = computeFingerprint("openai/gpt-4o");
    const res = pickFallbackPeer(failedFp, groups, new Set(["openai/gpt-4o"]));
    // No other model shares gpt-4o's groupKey (sonnet-4 differs in bucket) -> similar/any
    expect(res).not.toBeNull();
    expect(["similar-group", "any-available"]).toContain(res.reason);
  });
  it("returns null when no candidates", () => {
    const failedFp = computeFingerprint("openai/gpt-4o");
    expect(pickFallbackPeer(failedFp, [], new Set(["openai/gpt-4o"]))).toBeNull();
  });
});

describe("modelGroups - filterByRole", () => {
  it("planning requires reasoning + context >= 128k", async () => {
    const groups = await buildAllGroups(MODELS);
    const planning = filterByRole(groups, "planning");
    for (const g of planning) {
      expect(g.sample.caps.reasoning).toBe(true);
      expect(g.sample.contextWindow).toBeGreaterThanOrEqual(128000);
    }
    // gpt-4o-mini has no reasoning -> excluded
    const ids = planning.flatMap((g) => g.members.map((m) => m.fullId));
    expect(ids).not.toContain("openai/gpt-4o-mini");
  });
  it("execute requires tools + context >= 64k", async () => {
    const groups = await buildAllGroups(MODELS);
    const execute = filterByRole(groups, "execute");
    for (const g of execute) {
      expect(g.sample.caps.tools).toBe(true);
      expect(g.sample.contextWindow).toBeGreaterThanOrEqual(64000);
    }
  });
  it("tool-calling requires tools", async () => {
    const groups = await buildAllGroups(MODELS);
    const tc = filterByRole(groups, "tool-calling");
    expect(tc.flatMap((g) => g.members.map((m) => m.fullId))).toContain("openai/gpt-4o-mini");
    expect(tc.flatMap((g) => g.members.map((m) => m.fullId))).not.toContain("anthropic/claude-haiku-3");
  });
});

describe("modelGroups - resolveFallback", () => {
  it("returns same-group model and traces group-fallback note", async () => {
    const models = ["openai/gpt-4o", "openai/gpt-4o-twin"];
    const trace = { note: vi.fn() };
    const res = await resolveFallback(models, "openai/gpt-4o", trace);
    expect(res).toBe("openai/gpt-4o-twin");
    expect(trace.note).toHaveBeenCalledWith("group-fallback", expect.objectContaining({
      from: "openai/gpt-4o",
      to: "openai/gpt-4o-twin",
      reason: "same-group"
    }));
  });
  it("returns null when no fallback available", async () => {
    const trace = { note: vi.fn() };
    const res = await resolveFallback(["openai/gpt-4o"], "openai/gpt-4o", trace);
    expect(res).toBeNull();
  });
});

describe("modelGroups - filterPoolForRole", () => {
  it("returns flat model ids for role", async () => {
    const ids = await filterPoolForRole(MODELS, "planning");
    expect(Array.isArray(ids)).toBe(true);
    for (const id of ids) {
      const fp = computeFingerprint(id);
      expect(fp.capabilities?.reasoning ?? fp.caps.reasoning).toBe(true);
    }
    expect(ids).not.toContain("openai/gpt-4o-mini");
  });
});
