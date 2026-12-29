// FR-004/FR-007/FR-011: prompt-token precheck + effective prompt limit.
import { describe, it, expect, vi, beforeEach } from "vitest";

// Stub DB so repo module loads.
vi.doMock("../../src/lib/db/repos/usageRepo.js", () => ({
  getUsageForApiKeyId: vi.fn(() => []),
  upsertUsage: vi.fn(),
}));

const { estimateRequestPromptTokens, getEffectivePromptLimit, checkFallbackError } =
  await import("../../src/lib/db/repos/usageRepo.js");
const { default: isMemberBenched } = await import("../../open-sse/lib/memberBench.js");

describe("estimateRequestPromptTokens", () => {
  it("counts system + user content", () => {
    const n = estimateRequestPromptTokens({
      system: "a".repeat(400),
      user: "b".repeat(400),
    });
    expect(n).toBe(200);
  });

  it("ignores assistant turns (response, not prompt)", () => {
    const n = estimateRequestPromptTokens({
      system: "a".repeat(400),
      assistant: "x".repeat(400),
      user: "b".repeat(400),
    });
    expect(n).toBe(200);
  });

  it("returns 0 for empty/absent body", () => {
    expect(estimateRequestPromptTokens(null)).toBe(0);
    expect(estimateRequestPromptTokens({})).toBe(0);
  });

  it("reads messages[] user/system entries", () => {
    const n = estimateRequestPromptTokens({
      messages: [
        { role: "system", content: "a".repeat(400) },
        { role: "user", content: "b".repeat(800) },
      ],
    });
    expect(n).toBe(300);
  });

  it("accepts array-of-blocks content (tool_result / text blocks)", () => {
    const n = estimateRequestPromptTokens({
      messages: [{ role: "user", content: [{ type: "text", text: "c".repeat(800) }] }],
    });
    expect(n).toBe(200);
  });
});

describe("getEffectivePromptLimit", () => {
  it("caps at 1e6, returns 0 when unlimited", () => {
    expect(getEffectivePromptLimit(null)).toBe(0);
    expect(getEffectivePromptLimit({})).toBe(0);
    expect(getEffectivePromptLimit({ modelMaxInputTokens: 500_000 })).toBe(500_000);
    expect(getEffectivePromptLimit({ modelMaxInputTokens: 4_000_000 })).toBe(1_000_000);
  });
});

describe("checkFallbackError (FR-004)", () => {
  beforeEach(() => vi.resetAllMocks());
  it("returns {fallbackError, promptTokens} when budget exceeded", async () => {
    const repo = await import("../../src/lib/db/repos/usageRepo.js");
    repo.getUsageForApiKeyId.mockReturnValue([{ model: "m", prompt_tokens: 1_000 }]);
    const r = await checkFallbackError({ apiKeyId: "k", usageBudget: 2_000, req: { system: "a".repeat(400) } });
    expect(r.fallbackError).toBeTruthy();
    expect(r.fallbackError.code).toBe("FALLBACK_MODEL_BUDGET_EXCEEDED");
    expect(r.promptTokens).toBe(100);
  });
  it("returns null when within budget", async () => {
    const repo = await import("../../src/lib/db/repos/usageRepo.js");
    repo.getUsageForApiKeyId.mockReturnValue([{ model: "m", prompt_tokens: 1_000 }]);
    const r = await checkFallbackError({ apiKeyId: "k", usageBudget: 5_000, req: { system: "a".repeat(400) } });
    expect(r).toBeNull();
  });
});

describe("isMemberBenched (FR-011)", () => {
  it("benches when cache-creation cost >= member share", () => {
    const repo = {
      getMemberUsage: () => [
        { cacheCreationTokens: 1_000_000, inputTokens: 0, cachedTokens: 0, model: "m" },
      ],
      getApiKeyId: (m) => (m?.model === "member-model" ? "member-key" : "other-key"),
    };
    // member max = 10M input; creation cost = 1M * $5/M = $5000; share = $100/$10000*10M = 100k tokens
    const r = isMemberBenched(repo, "member-model", { memberShare: { share: 0.01, total: 10_000, memberMax: 10_000_000, cacheWritePrice: 5_000_000, cacheReadPrice: 500_000, inputPrice: 3_000_000, fallbackPrice: 1_500_000 } });
    expect(r.benched).toBe(true);
    expect(r.benchReason).toBe("cache_write_overrun");
  });
});
