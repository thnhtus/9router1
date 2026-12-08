/**
 * Quota envelope normalizer (specs/006-quota-tracker-expansion, task T009).
 *
 * Asserts the invariants in contracts/quota-response.md rules 3–7:
 *   3. `quotas` is always an object
 *   4. `supported`, `source`, `updatedAt` always present
 *   5. `reason` present ⇔ `supported === false`
 *   6. fixed errorCode vocabulary
 *   7. never invent numbers; unavailable ⇒ empty quotas
 */
import { describe, it, expect } from "vitest";
import {
  normalizeUsage,
  makeQuotaEnvelope,
  makeBucket,
  mapErrorCode,
  isEmptyQuota,
  ERROR_CODE,
} from "../../open-sse/services/quota/normalize.js";

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe("normalizeUsage — legacy shape preserved", () => {
  it("keeps plan + quotas names and resets nothing", () => {
    const out = normalizeUsage(
      {
        plan: "Pro",
        quotas: {
          "session (5h)": { used: 12, total: 100, remaining: 88, remainingPercentage: 88, resetAt: "2026-12-07T16:00:00Z" },
        },
      },
      { provider: "claude" },
    );
    expect(out.supported).toBe(true);
    expect(out.source).toBe("account-quota");
    expect(out.plan).toBe("Pro");
    expect(Object.keys(out.quotas)).toEqual(["session (5h)"]);
    expect(out.quotas["session (5h)"]).toMatchObject({ used: 12, total: 100, remainingPercentage: 88 });
  });

  it("normalizes an array-shaped handler result into a keyed object", () => {
    const out = normalizeUsage(
      { quotas: [{ name: "weekly", used: 3, total: 10 }] },
      { provider: "x", source: "rate-limit-header" },
    );
    expect(Array.isArray(out.quotas)).toBe(false);
    expect(out.quotas.weekly).toMatchObject({ used: 3, total: 10, remaining: 7, remainingPercentage: 70 });
  });

  it("does not drop a message that arrives alongside real quotas", () => {
    const out = normalizeUsage(
      { quotas: { a: { used: 1, total: 2 } }, message: "Partial data" },
      { provider: "y" },
    );
    expect(out.message).toBe("Partial data");
    expect(out.errorCode).toBeUndefined();
  });
});

describe("normalizeUsage — always-present fields (rule 4)", () => {
  const cases = [
    ["supported", { plan: "P", quotas: { a: { used: 1, total: 2 } } }, { provider: "a" }],
    ["soft failure", { message: "boom" }, { provider: "b" }],
    ["null raw", null, { provider: "c" }],
    ["unavailable", null, { provider: "d", source: "unavailable", reason: "web_only" }],
  ];

  it.each(cases)("%s has supported/source/updatedAt", (_label, raw, meta) => {
    const out = normalizeUsage(raw, meta);
    expect(typeof out.supported).toBe("boolean");
    expect(typeof out.source).toBe("string");
    expect(out.updatedAt).toMatch(ISO_RE);
    expect(out.quotas).toBeTypeOf("object");
    expect(Array.isArray(out.quotas)).toBe(false);
    expect(out.quotas).not.toBeNull();
  });
});

describe("normalizeUsage — reason ⇔ supported:false (rule 5)", () => {
  it("unavailable always carries a reason", () => {
    const out = normalizeUsage(null, { provider: "p", source: "unavailable", reason: "admin_key_required" });
    expect(out.supported).toBe(false);
    expect(out.reason).toBe("admin_key_required");
  });

  it("defaults a reason when the caller forgot one", () => {
    const out = normalizeUsage(null, { provider: "p", source: "unavailable" });
    expect(out.supported).toBe(false);
    expect(typeof out.reason).toBe("string");
    expect(out.reason.length).toBeGreaterThan(0);
  });

  it("supported responses never carry a reason", () => {
    const out = normalizeUsage({ quotas: { a: { used: 1, total: 2 } } }, { provider: "p" });
    expect(out.supported).toBe(true);
    expect(out.reason).toBeUndefined();
  });

  it("a null handler result degrades to supported:false with a reason", () => {
    const out = normalizeUsage(null, { provider: "p", source: "account-quota" });
    expect(out.supported).toBe(false);
    expect(out.source).toBe("unavailable");
    expect(typeof out.reason).toBe("string");
  });
});

describe("normalizeUsage — never invents numbers (rule 7)", () => {
  it("unavailable responses have empty quotas", () => {
    const out = normalizeUsage({ quotas: { a: { used: 1, total: 2 } } }, { provider: "p", source: "unavailable" });
    expect(out.supported).toBe(false);
    expect(out.quotas).toEqual({});
  });

  it("a bucket without a total keeps total null instead of guessing", () => {
    const bucket = makeBucket({ used: 3 });
    expect(bucket.total).toBeNull();
    expect(bucket.remaining).toBeNull();
    expect(bucket.remainingPercentage).toBeNull();
  });

  it("derives remaining only when both total and used are real numbers", () => {
    expect(makeBucket({ used: 4, total: 10 })).toMatchObject({ remaining: 6, remainingPercentage: 60 });
    expect(makeBucket({ used: null, total: 10 }).remaining).toBeNull();
  });

  it("clamps a percentage into 0..100", () => {
    expect(makeBucket({ used: 20, total: 10 }).remainingPercentage).toBe(0);
    expect(makeBucket({ used: -5, total: 10 }).remainingPercentage).toBe(100);
  });

  it("unlimited buckets never report a remaining count or a ratio", () => {
    const bucket = makeBucket({ unlimited: true, total: 1115 });
    expect(bucket.unlimited).toBe(true);
    expect(bucket.remainingPercentage).toBe(100);
    expect(bucket.remaining).toBeNull();
  });

  it("ignores non-finite numbers", () => {
    expect(makeBucket({ used: NaN, total: Infinity })).toMatchObject({ used: null, total: null });
  });

  it("invalid reset timestamps become null, valid ones become ISO", () => {
    expect(makeBucket({ resetAt: "not-a-date" }).resetAt).toBeNull();
    expect(makeBucket({ resetAt: "2026-12-07T16:00:00Z" }).resetAt).toBe("2026-12-07T16:00:00.000Z");
  });
});

describe("errorCode vocabulary (rule 6)", () => {
  const allowed = new Set(Object.values(ERROR_CODE));

  it("mapErrorCode only ever returns vocabulary values or null", () => {
    const samples = [
      "Rate limit exceeded",
      "401 Unauthorized",
      "No API key. Add a key to view usage.",
      "fetch failed",
      "Usage API not implemented for foo",
      "something entirely different",
      "",
      null,
    ];
    for (const sample of samples) {
      const code = mapErrorCode(sample);
      if (code !== null) expect(allowed.has(code)).toBe(true);
    }
  });

  it("classifies the real handler messages", () => {
    expect(mapErrorCode("Groq API key not available. Add a key to view usage.")).toBe(ERROR_CODE.MISSING_CREDENTIALS);
    expect(mapErrorCode("Cursor authentication failed. Reconnect the Cursor provider.")).toBe(ERROR_CODE.AUTH);
    expect(mapErrorCode("Usage API not implemented for foo")).toBe(ERROR_CODE.UNSUPPORTED);
    expect(mapErrorCode("fetch failed")).toBe(ERROR_CODE.NETWORK);
    expect(mapErrorCode("429 Too Many Requests")).toBe(ERROR_CODE.RATE_LIMIT);
  });

  it("auth wins over rate_limit when both words appear", () => {
    expect(mapErrorCode("401 after rate limit check")).toBe(ERROR_CODE.AUTH);
  });

  it("does not fabricate an errorCode for an informational message", () => {
    const out = normalizeUsage({ plan: "Kimi Coding", quotas: {}, message: "Usage tracked per request" }, { provider: "kimi" });
    expect(out.errorCode).toBeUndefined();
  });
});

describe("makeQuotaEnvelope / isEmptyQuota", () => {
  it("builds an unavailable envelope by default", () => {
    const out = makeQuotaEnvelope("anthropic", { reason: "no_public_endpoint" });
    expect(out).toMatchObject({
      supported: false,
      source: "unavailable",
      reason: "no_public_endpoint",
      errorCode: ERROR_CODE.UNSUPPORTED,
      quotas: {},
    });
    expect(isEmptyQuota(out)).toBe(true);
  });

  it("reports non-empty for a real quota envelope", () => {
    const out = normalizeUsage({ quotas: { a: { used: 1, total: 2 } } }, { provider: "p" });
    expect(isEmptyQuota(out)).toBe(false);
  });
});
