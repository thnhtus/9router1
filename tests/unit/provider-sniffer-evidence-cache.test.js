import { describe, it, expect } from "vitest";
import { createEvidenceCache, normalizeCacheUrl } from "../../src/lib/provider-sniffer/evidenceCache.js";

describe("provider-sniffer evidenceCache", () => {
  it("normalizes tracking params, host casing, and empty trailing slash", () => {
    expect(normalizeCacheUrl("https://EXAMPLE.com/?utm_source=x&ref=abc&b=2&a=1#frag"))
      .toBe("https://example.com/?a=1&b=2");
    expect(normalizeCacheUrl("https://Example.COM/"))
      .toBe("https://example.com");
  });

  it("handles TTL expiry and deletes expired entries on read", () => {
    let clock = 1000;
    const cache = createEvidenceCache({ ttlHours: 1, maxEntries: 10, maxChars: 1000, now: () => clock });
    cache.set("https://a.example/pricing", { text: "free tier", via: "reader" });
    expect(cache.get("https://a.example/pricing")?.text).toBe("free tier");
    expect(cache.has("https://a.example/pricing")).toBe(true);

    clock += 3600 * 1000 + 1;
    expect(cache.get("https://a.example/pricing")).toBeNull();
    expect(cache.size()).toBe(0);
  });

  it("evicts oldest fetched entry when exceeding maxEntries and caps maxChars", () => {
    let clock = 1;
    const cache = createEvidenceCache({ ttlHours: 12, maxEntries: 2, maxChars: 100, now: () => clock });
    cache.set("https://one.example", { text: "a".repeat(250), via: "static" });
    clock = 2;
    cache.set("https://two.example", { text: "two", via: "static" });
    expect(cache.get("https://one.example")?.text).toHaveLength(100);

    clock = 3;
    cache.set("https://three.example", { text: "three", via: "static" });
    expect(cache.has("https://one.example")).toBe(false);
    expect(cache.has("https://two.example")).toBe(true);
    expect(cache.has("https://three.example")).toBe(true);
  });

  it("fails safe on throwing clock/cache errors", () => {
    const cache = createEvidenceCache({
      now: () => { throw new Error("clock broken"); },
    });
    expect(cache.set("https://x.example", { text: "hi", via: "static" })).toBe(false);
    expect(cache.get("https://x.example")).toBeNull();
    expect(cache.has("https://x.example")).toBe(false);
  });
});
