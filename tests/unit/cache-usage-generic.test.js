// createCacheUsageExtractor: generic cache-aware usage math driven by a capability record.
import { describe, it, expect } from "vitest";
import { createCacheUsageExtractor, toOpenAIUsage } from "../../open-sse/translator/concerns/usage.js";

const rec = (over = {}) => ({
  cached: ["cached_tokens"],
  creation: ["cache_creation_tokens"],
  inputInclusive: true,
  ...over,
});

describe("createCacheUsageExtractor", () => {
  it("reads the first present cache field in priority order", () => {
    const ex = createCacheUsageExtractor(rec({ cached: ["cache_read_input_tokens", "cached_tokens"] }));
    const out = ex({ input_tokens: 100, output_tokens: 10, cached_tokens: 40 });
    expect(out.cachedTokens).toBe(40);
  });

  it("supports dotted field paths", () => {
    const ex = createCacheUsageExtractor(rec({ cached: ["prompt_tokens_details.cached_tokens"] }));
    const out = ex({ prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 60 } });
    expect(out.cachedTokens).toBe(60);
  });

  it("keeps prompt as-is when input is cache-inclusive", () => {
    const ex = createCacheUsageExtractor(rec({ inputInclusive: true }));
    const out = ex({ input_tokens: 100, output_tokens: 10, cached_tokens: 40, cache_creation_tokens: 10 });
    expect(out.promptTokens).toBe(100);
  });

  it("folds cache read + creation into prompt when input is cache-exclusive", () => {
    const ex = createCacheUsageExtractor(rec({ inputInclusive: false }));
    const out = ex({ input_tokens: 100, output_tokens: 10, cached_tokens: 40, cache_creation_tokens: 10 });
    expect(out.promptTokens).toBe(150);
    expect(out.totalTokens).toBe(160);
  });

  it("clamps cache counters to prompt and reports the raw values", () => {
    const ex = createCacheUsageExtractor(rec({ inputInclusive: true }));
    const out = ex({ input_tokens: 100, output_tokens: 10, cached_tokens: 250, cache_creation_tokens: 30 });
    expect(out.cachedTokens).toBe(100);
    expect(out.cacheCreationTokens).toBeUndefined();
    expect(out.rawCache).toEqual({ cached: 250, creation: 30 });
  });

  it("emits no cache details when the upstream reports no cache fields", () => {
    const ex = createCacheUsageExtractor(rec());
    const out = ex({ input_tokens: 100, output_tokens: 10 });
    expect(out.cachedTokens).toBeUndefined();
    expect(out.cacheCreationTokens).toBeUndefined();
    expect(out.promptTokens).toBe(100);
  });

  it("never throws on a null payload", () => {
    const ex = createCacheUsageExtractor(rec());
    expect(() => ex(null)).not.toThrow();
  });

  it("feeds buildUsage through toOpenAIUsage with the OpenAI details shape", () => {
    const ex = createCacheUsageExtractor(rec());
    const args = ex({ input_tokens: 100, output_tokens: 10, cached_tokens: 40 });
    const usage = toOpenAIUsage({ input_tokens: 100, output_tokens: 10, cached_tokens: 40 }, "commandcode");
    expect(usage.prompt_tokens_details.cached_tokens).toBe(40);
    expect(args.promptTokens).toBe(100);
  });
});
