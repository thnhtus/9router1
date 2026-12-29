// US1: per-leg cache cost accounting + savings/hitRate helpers.
import { describe, it, expect } from "vitest";
import { computeCacheSavings, computeHitRate } from "../../src/lib/db/repos/usageRepo.js";
import { calculateCostFromTokens } from "../../open-sse/providers/pricing.js";

describe("computeCacheSavings", () => {
  it("prices cache read and cache write legs at their own rates", () => {
    const r = computeCacheSavings({
      cachedTokens: 600,
      cacheCreationTokens: 200,
      inputRate: 3,
      cachedRate: 0.3,
      writeRate: 3.75,
      cost: 0.01,
    });
    // 600*(3-0.3) - 200*(3.75-3) = 1620 - 150 = 1470 / 1e6
    expect(r.net).toBeCloseTo(0.00147, 8);
    expect(r.pricingFallback).toBe(false);
    expect(r.unamortized).toBe(false);
    expect(r.rate).toBeGreaterThan(0);
    expect(r.rate).toBeLessThanOrEqual(1);
  });

  it("marks pricingFallback when cached/write prices are missing", () => {
    const r = computeCacheSavings({
      cachedTokens: 600,
      cacheCreationTokens: 200,
      inputRate: 3,
    });
    expect(r.pricingFallback).toBe(true);
    expect(Number.isFinite(r.net)).toBe(true);
  });

  it("flags unamortized when write premium exceeds read savings", () => {
    const r = computeCacheSavings({
      cachedTokens: 100,
      cacheCreationTokens: 1000,
      inputRate: 3,
      cachedRate: 0.3,
      writeRate: 3.75,
    });
    expect(r.unamortized).toBe(true);
    expect(r.net).toBeLessThan(0);
  });

  it("all-zero input never throws or returns NaN", () => {
    const r = computeCacheSavings({});
    expect(r.net).toBe(0);
    expect(r.rate).toBe(0);
    expect(r.unamortized).toBe(false);
    expect(r.pricingFallback).toBe(false);
  });
});

describe("computeHitRate", () => {
  it("computes includes hit rate and warning", () => {
    expect(computeHitRate({ cachedTokens: 600, cacheCreationTokens: 200, freshInputTokens: 200 }).value).toBeCloseTo(0.6);
    const low = computeHitRate({ cachedTokens: 50, cacheCreationTokens: 0, freshInputTokens: 950 });
    expect(low.value).toBeCloseTo(0.05);
    expect(low.warn).toBe(true);
  });

  it("all-zero window never warns", () => {
    const r = computeHitRate({});
    expect(r.value).toBe(0);
    expect(r.warn).toBe(false);
  });
});

describe("calculateCostFromTokens cache legs", () => {
  const pricing = { input: 3, output: 15, cached: 0.3, cache_creation: 3.75 };
  it("does not double charge cached tokens as fresh input", () => {
    const cost = calculateCostFromTokens({
      prompt_tokens: 10000,
      cached_tokens: 8000,
      cache_creation_input_tokens: 1000,
      completion_tokens: 1000,
    }, pricing);
    const expected = (1000 * 3 + 8000 * 0.3 + 1000 * 3.75 + 1000 * 15) / 1e6;
    expect(cost).toBeCloseTo(expected, 10);
  });

  it("falls back to input price when cache-specific prices are unset", () => {
    const fallbackPricing = { input: 3, output: 15 };
    const cost = calculateCostFromTokens({ prompt_tokens: 100, cached_tokens: 50, completion_tokens: 10 }, fallbackPricing);
    expect(cost).toBeCloseTo((100 * 3 + 10 * 15) / 1e6, 10);
  });
});
