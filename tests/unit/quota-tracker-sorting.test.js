import { describe, expect, it } from "vitest";
import {
  getQuotaTrackerRank,
  sortConnections,
  sortProviderOptions,
} from "@/app/api/providers/client/sortHelpers.js";
import { sortVisibleConnections } from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

describe("quota tracker sorting", () => {
  it("ranks live account-quota connections first, rate-limit-header second, unavailable last", () => {
    const unavailable = { id: "1", provider: "openai", authType: "apikey", usageSource: "unavailable", priority: 1 };
    const header = { id: "2", provider: "plugsky", authType: "apikey", usageSource: "rate-limit-header", priority: 2 };
    const oauthQuota = { id: "3", provider: "claude", authType: "oauth", usageSource: "account-quota", priority: 10 };
    const apikeyQuota = { id: "4", provider: "openrouter", authType: "apikey", usageSource: "account-quota", priority: 20 };
    const ineligibleApikey = { id: "5", provider: "claude", authType: "apikey", usageSource: "account-quota", priority: 1 };

    expect(getQuotaTrackerRank(oauthQuota)).toBe(0);
    expect(getQuotaTrackerRank(apikeyQuota)).toBe(0);
    expect(getQuotaTrackerRank(header)).toBe(1);
    expect(getQuotaTrackerRank(unavailable)).toBe(2);
    expect(getQuotaTrackerRank(ineligibleApikey)).toBe(2);

    const sortedByPriority = sortConnections(
      [unavailable, header, oauthQuota, apikeyQuota, ineligibleApikey],
      "priority",
    );
    expect(sortedByPriority.map((c) => c.id)).toEqual(["3", "4", "2", "5", "1"]);
  });

  it("also keeps real quota trackers first when sort=provider", () => {
    const unavailable = { id: "1", provider: "openai", authType: "apikey", usageSource: "unavailable" };
    const header = { id: "2", provider: "plugsky", authType: "apikey", usageSource: "rate-limit-header" };
    const codex = { id: "3", provider: "codex", authType: "oauth", usageSource: "account-quota" };

    const sorted = sortConnections([unavailable, header, codex], "provider");
    expect(sorted.map((c) => c.id)).toEqual(["3", "2", "1"]);
  });

  it("sorts providerOptions with real quota-tracker providers first, then alphabetical", () => {
    const options = sortProviderOptions(["openai", "plugsky", "codex", "anthropic", "claude"]);
    expect(options).toEqual(["claude", "codex", "plugsky", "anthropic", "openai"]);
  });

  it("sortVisibleConnections puts real quota-tracker providers first when usageSource is present", () => {
    const connections = [
      { id: "u1", provider: "openai", authType: "apikey", usageSource: "unavailable" },
      { id: "h1", provider: "plugsky", authType: "apikey", usageSource: "rate-limit-header" },
      { id: "q1", provider: "codex", authType: "oauth", usageSource: "account-quota" },
      { id: "u2", provider: "openai", authType: "apikey", usageSource: "unavailable" },
    ];

    const sorted = sortVisibleConnections(connections, {}, false, "all", "default");
    expect(sorted.map((c) => c.id)).toEqual(["q1", "h1", "u1", "u2"]);
  });
});
