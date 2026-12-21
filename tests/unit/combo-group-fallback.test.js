/**
 * US1 tests (spec 037 T002/T014): combo group-fallback decision logic.
 * resolveFallback must pick the same-group peer for a failed model and emit
 * a "group-fallback" trace note with from/to/reason/fromGroup/toGroup/score.
 */
import { describe, it, expect, vi } from "vitest";

const CAPS = {
  "openai/gpt-4o": { vision: true, reasoning: true, tools: true, search: true, contextWindow: 128000, maxOutput: 4096 },
  "openai/gpt-4o-twin": { vision: true, reasoning: true, tools: true, search: true, contextWindow: 128000, maxOutput: 4096 }
};

vi.mock("open-sse/providers/capabilities.js", () => ({
  getCapabilitiesForModel: vi.fn((provider, model) => CAPS[`${provider}/${model}`] || { vision: false, reasoning: false, tools: false, search: false, contextWindow: 128000, maxOutput: 1024 })
}));

vi.mock("../../src/lib/llmStats.js", () => ({
  readCatalog: vi.fn(() => ({ models: [] })),
  matchCatalog: vi.fn(() => null),
  costTier: vi.fn(() => "unknown")
}));

import { resolveFallback } from "../../src/lib/modelGroups.js";

describe("US1 - combo group fallback", () => {
  it("picks the same-group peer for a failed model", async () => {
    const models = ["openai/gpt-4o", "openai/gpt-4o-twin"];
    const trace = { note: vi.fn() };
    const res = await resolveFallback(models, "openai/gpt-4o", trace);
    expect(res).toBe("openai/gpt-4o-twin");
  });

  it("trace gets group-fallback note with from/to/reason/fromGroup/toGroup/score", async () => {
    const models = ["openai/gpt-4o", "openai/gpt-4o-twin"];
    const trace = { note: vi.fn() };
    await resolveFallback(models, "openai/gpt-4o", trace);
    expect(trace.note).toHaveBeenCalledWith("group-fallback", expect.objectContaining({
      from: "openai/gpt-4o",
      to: "openai/gpt-4o-twin",
      reason: "same-group",
      fromGroup: expect.any(String),
      toGroup: expect.any(String),
      score: 100
    }));
  });

  it("returns null when the failed model is the only candidate", async () => {
    const trace = { note: vi.fn() };
    const res = await resolveFallback(["openai/gpt-4o"], "openai/gpt-4o", trace);
    expect(res).toBeNull();
    expect(trace.note).not.toHaveBeenCalled();
  });
  it("works without a trace (no throw, still returns the peer)", async () => {
    const models = ["openai/gpt-4o", "openai/gpt-4o-twin"];
    const res = await resolveFallback(models, "openai/gpt-4o", null);
    expect(res).toBe("openai/gpt-4o-twin");
    const res2 = await resolveFallback(models, "openai/gpt-4o", {});
    expect(res2).toBe("openai/gpt-4o-twin");
  });
});
