import { describe, it, expect, vi } from "vitest";
import { buildSourcePlan, collectEvidence } from "../../src/lib/provider-sniffer/collectEvidence.js";
import { createEvidenceCache } from "../../src/lib/provider-sniffer/evidenceCache.js";
import { discoverSameSiteBillingUrls } from "../../src/lib/provider-sniffer/pageDiscovery.js";

describe("provider-sniffer collectEvidence", () => {
  it("builds bounded source plan with pricingUrl, website, /pricing, then curated detail", () => {
    const plan = buildSourcePlan({
      id: "acme",
      pricingUrl: "https://acme.dev/plans",
      website: "https://acme.dev",
      catalogProfile: { detailUrl: "https://free-llm.com/providers/acme" },
    }, 6);
    expect(plan.map((p) => p.url)).toEqual([
      "https://acme.dev/plans",
      "https://acme.dev",
      "https://acme.dev/pricing",
      "https://free-llm.com/providers/acme",
    ]);
    expect(plan[3].kind).toBe("curated-detail");
  });

  it("blocks private/metadata URLs before calling fetch", async () => {
    const fetchFn = vi.fn(async () => ({ ok: true, text: async () => "should not run" }));
    const bundle = await collectEvidence(
      { id: "evil", website: "http://127.0.0.1:8080" },
      { fetchFn, cache: false, allowGatewayRescue: false },
    );
    expect(fetchFn).not.toHaveBeenCalled();
    expect(bundle.sources.every((s) => s.status === "blocked")).toBe(true);
    expect(bundle.completeness.sourceCount).toBe(0);
  });

  it("continues fail-open when one source fails and reports cache hits on repeat run", async () => {
    const cache = createEvidenceCache({ ttlHours: 12 });
    const fetchFn = vi.fn(async (url) => {
      if (url.includes("pricing")) return { ok: false, status: 500 };
      return { ok: true, status: 200, text: async () => "No credit card required for the free API tier." };
    });

    const b1 = await collectEvidence(
      { id: "okco", website: "https://okco.example" },
      { fetchFn, cache, allowGatewayRescue: false, discovery: false },
    );
    expect(b1.completeness.sourceCount).toBeGreaterThanOrEqual(1);
    expect(b1.cache.misses).toBeGreaterThanOrEqual(1);
    expect(b1.cache.hits).toBe(0);

    const b2 = await collectEvidence(
      { id: "okco", website: "https://okco.example" },
      { fetchFn, cache, allowGatewayRescue: false, discovery: false },
    );
    expect(b2.cache.hits).toBeGreaterThanOrEqual(1);
  });

  it("discovers bounded same-site billing URLs and excludes external/asset links", () => {
    const extra = discoverSameSiteBillingUrls({
      baseUrls: ["https://acme.dev/"],
      pages: [{
        url: "https://acme.dev/",
        links: [
          { href: "/docs/billing", text: "Billing Docs" },
          { href: "/faq", text: "FAQ" },
          { href: "/logo.png", text: "Logo" },
          { href: "https://other.example/pricing", text: "Other" },
          { href: "mailto:hi@acme.dev", text: "Email" },
        ],
      }],
      maxExtra: 2,
    });
    expect(extra).toEqual(["https://acme.dev/docs/billing", "https://acme.dev/faq"]);
  });
});
