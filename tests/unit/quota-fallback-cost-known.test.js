// Unknown pricing vs $0 (spec 033 US1 FR-008).
import { describe, it, expect } from "vitest";
import {
  usageReading,
  budgetReading,
  readingEnvelope,
  READING_ORIGIN,
} from "../../open-sse/services/quota/fallback.js";

const WINDOWS_UNKNOWN = [
  { period: "monthly", tokens: 1200, requests: 3, cost: 0, costKnown: false, periodStart: "2026-12-01T00:00:00.000Z" },
];

describe("usageReading — costKnown and UTC boundary", () => {
  it("omits cost when pricing is unknown and labels the UTC boundary", () => {
    const reading = usageReading({ windows: WINDOWS_UNKNOWN, cost: 0, costKnown: false });
    expect(reading.origin).toBe(READING_ORIGIN.LOCAL_USAGE);
    expect(reading.costKnown).toBe(false);
    expect(reading.message).not.toMatch(/\$/);
    expect(reading.message).toMatch(/cost unknown/i);
    expect(reading.message).toMatch(/UTC/);
    expect(reading.message).toMatch(/00:00 UTC/);
    expect(reading.quotas.forwarded_tokens_monthly.label).toBe("Monthly (UTC) tokens forwarded");
    expect(reading.quotas.forwarded_requests_monthly.label).toBe("Monthly (UTC) requests forwarded");
    expect(reading.quotas.forwarded_tokens_monthly.total).toBeNull();
    expect(readingEnvelope(reading).costKnown).toBe(false);
  });

  it("shows the cost in the message when pricing is known and cost > 0", () => {
    const reading = usageReading({
      windows: [{ period: "monthly", tokens: 1200, requests: 3, cost: 2.5, costKnown: true, periodStart: "2026-12-01T00:00:00.000Z" }],
      cost: 2.5,
      costKnown: true,
    });
    expect(reading.costKnown).toBe(true);
    expect(reading.message).toMatch(/\$2\.5000/);
    expect(reading.message).toMatch(/UTC/);
    expect(readingEnvelope(reading).costKnown).toBe(true);
  });
});

describe("budgetReading — unknown cost is not invented as $0", () => {
  const usageUnknown = {
    tokens: 1000,
    cost: 0,
    costKnown: false,
    periodStart: "2026-12-01T00:00:00.000Z",
    resetsAt: "2027-01-01T00:00:00.000Z",
  };

  it("returns null for a cost-only budget when cost is unknown", () => {
    expect(budgetReading({ cost: 20, period: "monthly" }, usageUnknown)).toBeNull();
  });

  it("keeps the token budget and drops the cost bucket when cost is unknown", () => {
    const reading = budgetReading({ tokens: 100_000, cost: 20, period: "monthly" }, usageUnknown);
    expect(reading).not.toBeNull();
    expect(reading.quotas.budget_tokens.total).toBe(100_000);
    expect(reading.quotas.budget_cost).toBeUndefined();
    expect(reading.message).toMatch(/cost unknown/i);
  });

  it("emits the cost bucket when cost is known", () => {
    const reading = budgetReading(
      { tokens: 100_000, cost: 20, period: "monthly" },
      { ...usageUnknown, cost: 4, costKnown: true },
    );
    expect(reading.quotas.budget_cost.total).toBe(20);
    expect(reading.quotas.budget_cost.used).toBe(4);
    expect(reading.message).not.toMatch(/cost unknown/i);
  });
});
