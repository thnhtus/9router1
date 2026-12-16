/**
 * Fallback quota lanes (specs/008-quota-fallback-tracking US1..US3).
 *
 * Covers the three things that decide whether a provider with no readable usage
 * API still answers something true:
 *   - wall classification order: a named numeric allowance beats the HTTP status
 *   - the forwarded-total lane never invents a denominator
 *   - the declared-budget validator rejects instead of repairing
 */
import { describe, it, expect } from "vitest";
import { classifyWall, parseWall, WALL_KIND } from "../../open-sse/services/quota/wall.js";
import {
  usageReading,
  budgetReading,
  wallReading,
  composeFallback,
  READING_ORIGIN,
} from "../../open-sse/services/quota/fallback.js";
import {
  validateConnectionBudgetInput,
  connectionBudgetFrom,
  hasConnectionBudget,
  connectionBudgetPeriodStart,
  connectionBudgetNextReset,
} from "../../src/shared/utils/connectionBudget.js";

const BAZAAR =
  '[429]: {"error":{"message":"You have reached the daily limit of 60 free-model requests for your account (it resets at 00:00 UTC). Retry after 55322 seconds, or add credits to use this model."}}';

describe("classifyWall — a numeric allowance outranks the status code", () => {
  it("classifies a 402 status carrying a daily-limit message as an allowance", () => {
    // The bazaarlink regression: errorCode 402 + "daily limit of 60 ... add credits".
    expect(classifyWall(BAZAAR, 402)).toBe(WALL_KIND.ALLOWANCE);
    expect(parseWall({ lastError: BAZAAR, errorCode: 402 }).limit).toBe(60);
  });

  it("prefers the status inside the message over the persisted errorCode", () => {
    const wall = parseWall({ lastError: BAZAAR, errorCode: 402 });
    expect(wall.kind).toBe(WALL_KIND.ALLOWANCE);
    expect(wall.unit).toBe("requests");
    expect(wall.window).toBe("day");
  });

  it("still classifies a bare payment failure as payment", () => {
    expect(classifyWall("[402]: Insufficient credits", 402)).toBe(WALL_KIND.PAYMENT);
  });

  it("still classifies a credential wall as auth", () => {
    expect(classifyWall("[401]: session rejected (HTTP 401); cookies are no longer valid", 401)).toBe(
      WALL_KIND.AUTH,
    );
  });

  it("never emits an auth wall as a quota reading", () => {
    const wall = parseWall({ lastError: "[401]: session rejected", errorCode: 401 });
    expect(wallReading(wall)).toBeNull();
  });
});

describe("usageReading — forwarded totals carry no denominator", () => {
  it("reports tokens and requests with total null", () => {
    const reading = usageReading({ tokens: 21_286_024, requests: 431, cost: 0.698, period: "monthly" });
    expect(reading.origin).toBe(READING_ORIGIN.LOCAL_USAGE);
    expect(reading.usedOnly).toBe(true);
    const bucket = reading.quotas.forwarded_tokens_monthly;
    expect(bucket.total).toBeNull();
    expect(bucket.remainingPercentage).toBeNull();
    expect(bucket.usedOnly).toBe(true);
    expect(bucket.window).toBe("monthly");
    expect(reading.quotas.forwarded_requests_monthly.used).toBe(431);
  });

  it("reports every requested window, narrowest first", () => {
    const reading = usageReading({
      cost: 2.5,
      windows: [
        { period: "monthly", tokens: 9000, requests: 90 },
        { period: "daily", tokens: 300, requests: 3 },
        { period: "weekly", tokens: 2000, requests: 20 },
      ],
    });
    expect(Object.keys(reading.quotas)).toEqual([
      "forwarded_tokens_daily",
      "forwarded_requests_daily",
      "forwarded_tokens_weekly",
      "forwarded_requests_weekly",
      "forwarded_tokens_monthly",
      "forwarded_requests_monthly",
    ]);
    expect(reading.quotas.forwarded_tokens_daily.used).toBe(300);
    expect(reading.quotas.forwarded_tokens_weekly.used).toBe(2000);
    expect(reading.quotas.forwarded_requests_daily.label).toBe("Daily (UTC) requests forwarded");
    expect(reading.period).toBe("daily");
  });

  it("returns nothing when no request was forwarded", () => {
    expect(usageReading({ tokens: 0, requests: 0 })).toBeNull();
    expect(usageReading({ windows: [] })).toBeNull();
    expect(usageReading(null)).toBeNull();
  });
});

describe("budgetReading — never fabricates a ceiling", () => {
  const usage = {
    tokens: 1000,
    cost: 1,
    periodStart: "2026-12-01T00:00:00.000Z",
    resetsAt: "2027-01-01T00:00:00.000Z",
  };

  it("returns nothing when no ceiling is declared", () => {
    expect(budgetReading({ tokens: 0, cost: 0 }, usage)).toBeNull();
    expect(budgetReading(null, usage)).toBeNull();
  });

  it("uses the declared ceiling as the denominator", () => {
    const reading = budgetReading({ tokens: 100_000, period: "monthly" }, usage);
    expect(reading.quotas.budget_tokens.total).toBe(100_000);
    expect(reading.quotas.budget_tokens.used).toBe(1000);
  });
});

describe("composeFallback — additive only", () => {
  it("returns null when no lane has data, so callers omit the key", () => {
    expect(composeFallback([])).toBeNull();
    expect(composeFallback([null, null])).toBeNull();
  });

  it("orders readings by badge precedence", () => {
    const wall = wallReading(parseWall({ lastError: BAZAAR, errorCode: 402 }));
    const used = usageReading({ tokens: 10, requests: 1 });
    const composed = composeFallback([used, wall]);
    expect(composed.primary).toBe(READING_ORIGIN.QUOTA_WALL);
    expect(composed.readings.map((r) => r.origin)).toEqual([
      READING_ORIGIN.QUOTA_WALL,
      READING_ORIGIN.LOCAL_USAGE,
    ]);
  });
});

describe("validateConnectionBudgetInput — reject, never repair", () => {
  it("accepts a well-formed budget", () => {
    expect(validateConnectionBudgetInput({ tokens: 2_000_000, cost: 20, period: "daily" })).toEqual({
      ok: true,
      value: { tokens: 2_000_000, cost: 20, period: "daily" },
    });
  });

  it("treats an empty object as removal", () => {
    const out = validateConnectionBudgetInput({});
    expect(out.ok).toBe(true);
    expect(hasConnectionBudget(out.value)).toBe(false);
  });

  it.each([
    [{ tokens: -1 }, "negative tokens"],
    [{ tokens: "abc" }, "non-numeric tokens"],
    [{ tokens: 1.5 }, "fractional tokens"],
    [{ cost: Number.NaN }, "NaN cost"],
    [{ tokens: 3_000_000_000 }, "over the token ceiling"],
    [{ period: "hourly" }, "unknown period"],
    [{ wallRequests: 10 }, "legacy field name"],
    [[], "array"],
  ])("rejects %j (%s)", (input) => {
    expect(validateConnectionBudgetInput(input).ok).toBe(false);
  });
});

describe("connectionBudgetFrom — stored shape", () => {
  it("reads providerSpecificData.budget", () => {
    const budget = connectionBudgetFrom({ budget: { tokens: 500, period: "daily" } });
    expect(budget.tokens).toBe(500);
    expect(budget.period).toBe("daily");
    expect(hasConnectionBudget(budget)).toBe(true);
  });

  it("ignores a bare object with no ceilings", () => {
    expect(hasConnectionBudget(connectionBudgetFrom({}))).toBe(false);
    expect(hasConnectionBudget(connectionBudgetFrom(undefined))).toBe(false);
  });
});

describe("budget period windows are UTC", () => {
  it("starts a monthly window on the first of the month", () => {
    expect(connectionBudgetPeriodStart("monthly", new Date("2026-12-07T16:00:00Z"))).toBe(
      "2026-12-01T00:00:00.000Z",
    );
  });

  it("starts a daily window at 00:00 UTC", () => {
    expect(connectionBudgetPeriodStart("daily", new Date("2026-12-07T16:00:00Z"))).toBe(
      "2026-12-07T00:00:00.000Z",
    );
  });

  it("starts a weekly window on Monday 00:00 UTC", () => {
    // 2026-12-07 is a Monday; 2026-12-06 (Sunday) belongs to the week before.
    expect(connectionBudgetPeriodStart("weekly", new Date("2026-12-07T16:00:00Z"))).toBe(
      "2026-12-07T00:00:00.000Z",
    );
    expect(connectionBudgetPeriodStart("weekly", new Date("2026-12-06T16:00:00Z"))).toBe(
      "2026-11-30T00:00:00.000Z",
    );
    expect(connectionBudgetNextReset("weekly", "2026-12-07T00:00:00.000Z")).toBe(
      "2026-12-14T00:00:00.000Z",
    );
  });

  it("accepts a weekly declared budget", () => {
    expect(validateConnectionBudgetInput({ tokens: 5000, period: "weekly" }).ok).toBe(true);
  });
});
