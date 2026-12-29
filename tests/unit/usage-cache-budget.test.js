// FR-006/FR-007/FR-012/FR-013: cache-budget diagnostics + unamortized flag.
import { describe, it, expect, vi, beforeEach } from "vitest";

// Stub DB so repo module loads.
vi.doMock("../../src/lib/db/repos/usageRepo.js", () => ({
  getUsageForApiKeyId: vi.fn(() => []),
  upsertUsage: vi.fn(),
}));
const repo = await import("../../src/lib/db/repos/usageRepo.js");

describe("cacheBudgetForApiKey (FR-012)", () => {
  beforeEach(() => repo.getUsageForApiKeyId.mockReset());
  it("sums cache tokens from mixed providers (claude + openai shapes)", () => {
    repo.getUsageForApiKeyId.mockReturnValue([
      { model: "claude-x", cached_tokens: 1_000, cache_creation_tokens: 2_000, input_tokens: 50 },
      { model: "gpt-x", cacheRead: 300, cacheCreation: 7, inputTokens: 10 },
    ]);
    const r = repo.cacheBudgetForApiKey("k1");
    expect(r.cachedTokens).toBe(1_300);
    expect(r.cacheCreationTokens).toBe(2_007);
    expect(r.freshInputTokens).toBe(60);
  });
  it("returns zeros when no data", () => {
    const r = repo.cacheBudgetForApiKey("missing");
    expect(r).toEqual({ cachedTokens: 0, cacheCreationTokens: 0, freshInputTokens: 0 });
  });
});

describe("checkCacheBudget", () => {
  it("benches only when budget set and cache-creation exceeds it", () => {
    repo.getUsageForApiKeyId.mockReturnValue([
      { model: "m", cache_creation_tokens: 900, input_tokens: 0, cached_tokens: 0 },
    ]);
    expect(repo.checkCacheBudget("k1", 1_000)).toBe(false);
    expect(repo.checkCacheBudget("k1", 500)).toBe(true);
    expect(repo.checkCacheBudget("k1", null)).toBe(false);
  });
});
