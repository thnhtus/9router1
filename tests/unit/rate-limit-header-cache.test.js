import { describe, it, expect, beforeEach } from "vitest";

import {
  parseRateLimitHeaders,
  parseResetAt,
  recordRateLimitHeaders,
  getRateLimitSnapshot,
  clearRateLimitCache,
} from "../../open-sse/services/usage/rateLimitHeaderCache.js";

// T023: Groq rate-limit headers (x-ratelimit-*, duration reset) trên connection
const GROQ_HEADERS = new Headers({
  "x-ratelimit-limit-requests": "14400",
  "x-ratelimit-remaining-requests": "14370",
  "x-ratelimit-reset-requests": "2m59.56s",
  "x-ratelimit-limit-tokens": "18000",
  "x-ratelimit-remaining-tokens": "17997",
  "x-ratelimit-reset-tokens": "7.66s",
});

// T024: Anthropic rate-limit headers (anthropic-ratelimit-*, RFC 3339 reset) trên connection
const ANTHROPIC_HEADERS = new Headers({
  "anthropic-ratelimit-requests-limit": "1000",
  "anthropic-ratelimit-requests-remaining": "987",
  "anthropic-ratelimit-requests-reset": "2026-12-07T16:00:00Z",
  "anthropic-ratelimit-tokens-limit": "50000",
  "anthropic-ratelimit-tokens-remaining": "42000",
  "anthropic-ratelimit-tokens-reset": "2026-12-07T16:00:00Z",
});

describe("parseResetAt", () => {
  it("parses duration strings (Go format)", () => {
    const now = Date.parse("2026-12-07T00:00:00.000Z");
    expect(parseResetAt("2m59.56s", now)).toBe("2026-12-07T00:02:59.560Z");
    expect(parseResetAt("7.66s", now)).toBe("2026-12-07T00:00:07.660Z");
    expect(parseResetAt("45ms", now)).toBe("2026-12-07T00:00:00.045Z");
  });

  it("parses epoch seconds and milliseconds", () => {
    expect(parseResetAt("1796716800")).toBe("2026-12-08T08:00:00.000Z");
    expect(parseResetAt("1796716800000")).toBe("2026-12-08T08:00:00.000Z");
  });

  it("parses ISO timestamps and rejects garbage", () => {
    expect(parseResetAt("2026-12-07T16:00:00.000Z")).toBe("2026-12-07T16:00:00.000Z");
    expect(parseResetAt("soon")).toBeNull();
    expect(parseResetAt("")).toBeNull();
    expect(parseResetAt(undefined)).toBeNull();
  });
});

describe("parseRateLimitHeaders", () => {
  beforeEach(() => clearRateLimitCache());

  it("T023: parses groq x-ratelimit headers on a connection", () => {
    const snapshot = parseRateLimitHeaders(GROQ_HEADERS);
    expect(snapshot.quotas["x-ratelimit:requests"]).toMatchObject({
      limit: 14400,
      remaining: 14370,
      used: 30,
    });
    expect(snapshot.quotas["x-ratelimit:tokens"]).toMatchObject({
      limit: 18000,
      remaining: 17997,
      used: 3,
    });
    expect(new Date(snapshot.quotas["x-ratelimit:requests"].resetAt).getTime())
      .toBeGreaterThan(Date.now());
    expect(new Date(snapshot.quotas["x-ratelimit:tokens"].resetAt).getTime())
      .toBeGreaterThan(Date.now());
  });

  it("T024: parses anthropic rate-limit headers on a connection", () => {
    const snapshot = parseRateLimitHeaders(ANTHROPIC_HEADERS);
    expect(snapshot.quotas["anthropic-ratelimit:requests"]).toMatchObject({
      limit: 1000,
      remaining: 987,
      used: 13,
    });
    expect(snapshot.quotas["anthropic-ratelimit:tokens"]).toMatchObject({
      limit: 50000,
      remaining: 42000,
      used: 8000,
    });
    expect(snapshot.quotas["anthropic-ratelimit:requests"].resetAt).toBe("2026-12-07T16:00:00.000Z");
  });

  it("returns null when no rate-limit headers exist", () => {
    expect(parseRateLimitHeaders(new Headers({ "content-type": "application/json" }))).toBeNull();
    expect(parseRateLimitHeaders(undefined)).toBeNull();
  });

  it("keeps partial data when only some dimensions are present", () => {
    const snapshot = parseRateLimitHeaders(
      new Headers({ "x-ratelimit-remaining-requests": "9" }),
    );
    expect(snapshot.quotas["x-ratelimit:requests"]).toMatchObject({ remaining: 9, limit: null, used: null });
  });
});

describe("recordRateLimitHeaders / getRateLimitSnapshot", () => {
  beforeEach(() => clearRateLimitCache());

  it("stores per-connection snapshots and returns null for unknown connections", () => {
    const snapshot = recordRateLimitHeaders("conn-1", GROQ_HEADERS);
    expect(snapshot.quotas["x-ratelimit:requests"].limit).toBe(14400);
    expect(getRateLimitSnapshot("conn-1").quotas["x-ratelimit:requests"].remaining).toBe(14370);
    expect(getRateLimitSnapshot("conn-2")).toBeNull();
  });

  it("does not cache connections without rate-limit headers", () => {
    expect(recordRateLimitHeaders("conn-1", new Headers())).toBeNull();
    expect(getRateLimitSnapshot("conn-1")).toBeNull();
  });

  it("expires snapshots after the TTL", () => {
    const recorded = 1_000_000;
    recordRateLimitHeaders("conn-1", GROQ_HEADERS, recorded);
    expect(getRateLimitSnapshot("conn-1", recorded)).not.toBeNull();
    expect(getRateLimitSnapshot("conn-1", recorded + 10 * 60 * 1000 + 1)).toBeNull();
  });

  it("requires a connection id", () => {
    expect(recordRateLimitHeaders(null, GROQ_HEADERS)).toBeNull();
    expect(getRateLimitSnapshot(undefined)).toBeNull();
  });
});
