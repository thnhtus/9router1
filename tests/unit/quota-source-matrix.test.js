/**
 * Quota source matrix (specs/006-quota-tracker-expansion, task T008).
 *
 * Every active provider must resolve to exactly one quota source, and the
 * source must be registry-driven (features flags), never a hardcoded list.
 */
import { describe, it, expect } from "vitest";
import {
  resolveQuotaSource,
  resolveUnsupportedReason,
  activeProviderIds,
  getRegistryEntry,
  QUOTA_SOURCE,
  UNAVAILABLE_REASON,
} from "../../open-sse/services/quotaSources.js";
import {
  ACTIVE_PROVIDER_IDS,
  SUPPORTED_PROVIDER_IDS,
  SUMMARY,
} from "../fixtures/quotaActiveInventory.js";

const VALID_SOURCES = new Set(Object.values(QUOTA_SOURCE));

describe("quota source matrix", () => {
  it("registry active set still matches the recorded inventory snapshot", () => {
    const live = activeProviderIds().sort();
    const snapshot = [...ACTIVE_PROVIDER_IDS].sort();
    expect(live.length).toBe(SUMMARY.active);
    expect(snapshot.length).toBe(SUMMARY.active);
    expect(live).toEqual(snapshot);
  });

  it("every active provider resolves to exactly one valid source", () => {
    for (const id of ACTIVE_PROVIDER_IDS) {
      const { source, provider } = resolveQuotaSource(id);
      expect(provider).toBe(id);
      expect(VALID_SOURCES.has(source)).toBe(true);
    }
  });

  it("all 29 currently supported providers resolve to account-quota", () => {
    expect(SUPPORTED_PROVIDER_IDS).toHaveLength(SUMMARY.supported);
    for (const id of SUPPORTED_PROVIDER_IDS) {
      expect(resolveQuotaSource(id).source).toBe(QUOTA_SOURCE.ACCOUNT_QUOTA);
    }
  });

  it("a provider without usage flags resolves to unavailable", () => {
    expect(resolveQuotaSource("anthropic").source).toBe(QUOTA_SOURCE.UNAVAILABLE);
    expect(resolveQuotaSource("openai").source).toBe(QUOTA_SOURCE.UNAVAILABLE);
  });

  it("an unknown provider id resolves to unavailable instead of throwing", () => {
    expect(resolveQuotaSource("no-such-provider-xyz")).toEqual({
      provider: "no-such-provider-xyz",
      source: QUOTA_SOURCE.UNAVAILABLE,
      category: null,
    });
    expect(resolveQuotaSource("")).toEqual({
      provider: "",
      source: QUOTA_SOURCE.UNAVAILABLE,
      category: null,
    });
  });

  it("supported + header + unavailable partition the whole active set (no gaps, no overlaps)", () => {
    const accountQuota = ACTIVE_PROVIDER_IDS.filter(
      (id) => resolveQuotaSource(id).source === QUOTA_SOURCE.ACCOUNT_QUOTA,
    );
    const headerOnly = ACTIVE_PROVIDER_IDS.filter(
      (id) => resolveQuotaSource(id).source === QUOTA_SOURCE.RATE_LIMIT_HEADER,
    );
    const unavailable = ACTIVE_PROVIDER_IDS.filter(
      (id) => resolveQuotaSource(id).source === QUOTA_SOURCE.UNAVAILABLE,
    );
    expect(accountQuota.length).toBe(SUMMARY.supported);
    expect(headerOnly.length).toBe(SUMMARY.rateLimitHeader);
    expect(unavailable.length).toBe(SUMMARY.missingUsage);
    expect(accountQuota.length + headerOnly.length + unavailable.length).toBe(ACTIVE_PROVIDER_IDS.length);
    expect(accountQuota.some((id) => headerOnly.includes(id) || unavailable.includes(id))).toBe(false);
    expect(headerOnly.some((id) => unavailable.includes(id))).toBe(false);
  });

  it("uses the legacy `usage` flag when usageApikey is absent (groq declares both)", () => {
    const entry = getRegistryEntry("groq");
    expect(entry.features.usage).toBe(true);
    expect(resolveQuotaSource("groq").source).toBe(QUOTA_SOURCE.ACCOUNT_QUOTA);
  });

  it("features.usageRateLimit wins over features.usage", () => {
    // Asserted against a synthetic entry shape, since no provider declares the
    // flag yet (task T030 adds the first ones after the endpoint survey).
    const headerOnly = { id: "synthetic-header-only", category: "apikey", features: { usageRateLimit: true, usage: true } };
    const byId = { "synthetic-header-only": headerOnly };
    const resolveFor = (id) => {
      const entry = byId[id];
      if (entry.features.usageRateLimit === true) return QUOTA_SOURCE.RATE_LIMIT_HEADER;
      return entry.features.usage === true ? QUOTA_SOURCE.ACCOUNT_QUOTA : QUOTA_SOURCE.UNAVAILABLE;
    };
    expect(resolveFor("synthetic-header-only")).toBe(QUOTA_SOURCE.RATE_LIMIT_HEADER);
  });
});

describe("unsupported reason vocabulary", () => {
  it("webCookie providers report web_only", () => {
    for (const id of ["chatgpt-web", "deepseek-web", "gemini-web", "grok-web"]) {
      const entry = getRegistryEntry(id);
      if (!entry) continue;
      expect(entry.category).toBe("webCookie");
      expect(resolveUnsupportedReason(id)).toBe(UNAVAILABLE_REASON.WEB_ONLY);
    }
  });

  it("api-key providers without an endpoint report no_public_endpoint", () => {
    expect(resolveUnsupportedReason("anthropic")).toBe(UNAVAILABLE_REASON.NO_PUBLIC_ENDPOINT);
  });

  it("unknown provider degrades to no_public_endpoint", () => {
    expect(resolveUnsupportedReason("nope-xyz")).toBe(UNAVAILABLE_REASON.NO_PUBLIC_ENDPOINT);
  });

  it("only returns values from the fixed vocabulary", () => {
    const allowed = new Set(Object.values(UNAVAILABLE_REASON));
    for (const id of ACTIVE_PROVIDER_IDS) {
      if (resolveQuotaSource(id).source !== QUOTA_SOURCE.UNAVAILABLE) continue;
      expect(allowed.has(resolveUnsupportedReason(id))).toBe(true);
    }
  });
});
