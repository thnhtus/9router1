// Quota tracker row merge — one row per forwarded bucket (spec 033 US2 / FR-004).
import { describe, it, expect } from "vitest";
import {
  parseQuotaData,
  mergeFallbackUsageRows,
} from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

const forwardedBuckets = () => ({
  forwarded_tokens_daily: { label: "Daily (UTC) tokens forwarded", used: 300, total: null, unit: "tokens", usedOnly: true, window: "daily" },
  forwarded_requests_daily: { label: "Daily (UTC) requests forwarded", used: 3, total: null, unit: "requests", usedOnly: true, window: "daily" },
  forwarded_tokens_weekly: { label: "Weekly (UTC) tokens forwarded", used: 2000, total: null, unit: "tokens", usedOnly: true, window: "weekly" },
  forwarded_requests_weekly: { label: "Weekly (UTC) requests forwarded", used: 20, total: null, unit: "requests", usedOnly: true, window: "weekly" },
  forwarded_tokens_monthly: { label: "Monthly (UTC) tokens forwarded", used: 9000, total: null, unit: "tokens", usedOnly: true, window: "monthly" },
  forwarded_requests_monthly: { label: "Monthly (UTC) requests forwarded", used: 90, total: null, unit: "requests", usedOnly: true, window: "monthly" },
});

const localUsageEnvelope = () => ({
  supported: true,
  source: "local-usage",
  updatedAt: "2026-12-16T03:00:00.000Z",
  window: "monthly",
  plan: null,
  quotas: forwardedBuckets(),
  message: "Monthly (UTC, resets 00:00 UTC): 9,000 tokens, 90 requests — no provider allowance is readable",
  fallback: {
    primary: "local-usage",
    readings: [
      {
        origin: "local-usage",
        supported: true,
        usedOnly: true,
        quotas: forwardedBuckets(),
      },
    ],
  },
});

describe("parseQuotaData — default branch preserves bucket keys", () => {
  it("emits one row per envelope bucket with its key", () => {
    const parsed = parseQuotaData("cloudflare-ai", localUsageEnvelope());
    expect(parsed).toHaveLength(6);
    expect(parsed.every((row) => typeof row.key === "string")).toBe(true);
    expect(parsed.map((row) => row.key)).toEqual([...Object.keys(forwardedBuckets())]);
    expect(parsed.every((row) => row.usedOnly === true)).toBe(true);
  });
});

describe("mergeFallbackUsageRows — no duplicate forwarded buckets", () => {
  it("keeps 6 rows when the envelope already carries the forwarded buckets", () => {
    const envelope = localUsageEnvelope();
    const parsed = parseQuotaData("cloudflare-ai", envelope);
    const merged = mergeFallbackUsageRows(parsed, envelope.fallback.readings);
    expect(merged).toHaveLength(6);
    expect(new Set(merged.map((r) => r.name)).size).toBe(6);
    expect(new Set(merged.map((r) => r.key)).size).toBe(6);
  });

  it("still appends forwarded totals beside a different badge lane", () => {
    const envelope = {
      supported: true,
      source: "quota-wall",
      quotas: {
        wall_daily_requests: { label: "60 requests per day", used: 60, total: 60, remaining: 0, remainingPercentage: 0, resetAt: null, usedOnly: false },
      },
      fallback: {
        primary: "quota-wall",
        readings: [
          { origin: "quota-wall", supported: true, quotas: { wall_daily_requests: { label: "60 requests per day", used: 60, total: 60 } } },
          { origin: "local-usage", supported: true, usedOnly: true, quotas: forwardedBuckets() },
        ],
      },
    };
    const parsed = parseQuotaData("bazaarlink", envelope);
    const merged = mergeFallbackUsageRows(parsed, envelope.fallback.readings);
    // 1 wall row + 6 used-only forwarded rows
    expect(merged).toHaveLength(7);
    expect(merged.filter((r) => r.usedOnly === true)).toHaveLength(6);
  });

  it("dedupes by display name when keys differ, and leaves non-usedOnly readings alone", () => {
    const merged = mergeFallbackUsageRows(
      [{ key: "other_key", name: "Daily (UTC) tokens forwarded", used: 5, usedOnly: true }],
      [{ usedOnly: true, quotas: { forwarded_tokens_daily: { label: "Daily (UTC) tokens forwarded", used: 9 } } }, { usedOnly: false, quotas: { budget_tokens: { label: "Budget" } } }],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].used).toBe(5);
  });
});
