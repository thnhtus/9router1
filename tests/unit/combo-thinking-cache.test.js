import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  buildResponseCacheKey,
  comboThinkingCacheHash,
  COMBO_THINKING_META,
} from "../../open-sse/services/responseCache.js";
import { setResponseCacheOverride, clearResponseCacheOverride } from "../../open-sse/config/responseCacheConfig.js";

const baseArgs = {
  provider: "openai",
  model: "gpt-5",
  sourceFormat: "openai",
  credentials: { connectionId: "conn-1" },
  body: { messages: [{ role: "user", content: "hello" }] },
};

describe("combo per-member thinking cache key (047 FR-007)", () => {
  beforeEach(() => {
    clearResponseCacheOverride();
    setResponseCacheOverride({ enabled: true, cacheScope: "per-identity" });
  });
  afterEach(() => clearResponseCacheOverride());

  it("differs when per-member thinking maps differ", () => {
    const k1 = buildResponseCacheKey({ ...baseArgs, comboThinking: { "openai/gpt-5": "high" } });
    const k2 = buildResponseCacheKey({ ...baseArgs, comboThinking: { "openai/gpt-5": "low" } });
    expect(k1).toBeTruthy();
    expect(k1).not.toBe(k2);
  });

  it("is stable for identical per-member thinking maps", () => {
    const map = { "openai/gpt-5": "high", "anthropic/claude-sonnet-4.5": "medium" };
    const k1 = buildResponseCacheKey({ ...baseArgs, comboThinking: map });
    const k2 = buildResponseCacheKey({ ...baseArgs, comboThinking: map });
    const reordered = { "anthropic/claude-sonnet-4.5": "medium", "openai/gpt-5": "high" };
    const k3 = buildResponseCacheKey({ ...baseArgs, comboThinking: reordered });
    expect(k1).toBe(k2);
    expect(k1).toBe(k3);
  });

  it("uses thinking_inherit marker when there is no per-member override", () => {
    expect(comboThinkingCacheHash(null)).toBe("thinking_inherit");
    expect(comboThinkingCacheHash({})).toBe("thinking_inherit");
    expect(comboThinkingCacheHash({ "openai/gpt-5": "auto" })).toBe("thinking_inherit");
    const inheritKey = buildResponseCacheKey({ ...baseArgs, comboThinking: null });
    const markedKey = buildResponseCacheKey({ ...baseArgs, comboThinking: {} });
    expect(inheritKey).toBeTruthy();
    expect(inheritKey).toBe(markedKey);
    const noMetaKey = buildResponseCacheKey({ ...baseArgs });
    expect(noMetaKey).not.toBe(inheritKey);
  });

  it("does not invalidate cache when only the model thinking suffix changes alongside a per-member map", () => {
    const k1 = buildResponseCacheKey({
      ...baseArgs,
      comboThinking: { "openai/gpt-5(high)": "medium" },
    });
    const k2 = buildResponseCacheKey({
      ...baseArgs,
      comboThinking: { "openai/gpt-5(low)": "medium" },
    });
    expect(k1).toBe(k2);
  });
});
