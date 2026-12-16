// getCacheCapability: registry `cache` block lookup, alias resolution, defaults.
import { describe, it, expect } from "vitest";
import { getCacheCapability } from "../../open-sse/providers/capabilities.js";

const UNKNOWN = {
  support: "unknown",
  mode: "passthrough",
  marker: "none",
  markerLimit: null,
  markerTargets: [],
  ttl: null,
  usage: null,
};

describe("getCacheCapability", () => {
  it("returns the unknown record for a provider with no cache block", () => {
    expect(getCacheCapability("morph", "morph-v1")).toEqual(UNKNOWN);
  });

  it("returns the unknown record for a provider that does not exist", () => {
    expect(getCacheCapability("not-a-provider", "x")).toEqual(UNKNOWN);
    expect(getCacheCapability(undefined, undefined)).toEqual(UNKNOWN);
  });

  it("resolves the anthropic explicit-breakpoint record", () => {
    const c = getCacheCapability("anthropic", "claude-sonnet-4-6");
    expect(c.support).toBe("yes");
    expect(c.mode).toBe("auto");
    expect(c.marker).toBe("anthropic-ephemeral");
    expect(c.markerLimit).toBe(4);
    expect(c.usage.cached).toContain("cache_read_input_tokens");
    expect(c.usage.inputInclusive).toBe(false);
  });

  it("resolves a cache-key provider", () => {
    const c = getCacheCapability("openai", "gpt-6-astra");
    expect(c.support).toBe("yes");
    expect(c.marker).toBe("cache-key");
    expect(c.markerLimit).toBeNull();
    expect(c.usage.inputInclusive).toBe(true);
  });

  it("keeps DashScope-backed providers on passthrough", () => {
    for (const p of ["alicode", "alicode-intl", "alims-intl", "alitp-intl"]) {
      const c = getCacheCapability(p, "qwen3.5-plus");
      expect(c.support).toBe("yes");
      expect(c.mode).toBe("passthrough");
      expect(c.marker).toBe("anthropic-ephemeral");
    }
  });

  it("resolves a registry alias to the same record as the canonical id", () => {
    expect(getCacheCapability("cmc", "kimi-k2.5")).toEqual(getCacheCapability("commandcode", "kimi-k2.5"));
  });

  it("returns a fresh object each call (callers may mutate it)", () => {
    const a = getCacheCapability("morph", "x");
    a.support = "yes";
    expect(getCacheCapability("morph", "x").support).toBe("unknown");
  });

});
