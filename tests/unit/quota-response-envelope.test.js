/**
 * Quota response envelope (specs/006-quota-tracker-expansion, task T010).
 *
 * Exercises the three payload shapes in contracts/quota-response.md
 * (supported / rate-limit-header / unavailable) against normalizeUsage.
 */
import { describe, it, expect } from "vitest";
import { normalizeUsage, makeQuotaEnvelope, mapErrorCode, ERROR_CODE } from "../../open-sse/services/quota/normalize.js";

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe("shape 1 — supported account-quota", () => {
  const envelope = normalizeUsage(
    {
      plan: "Pro",
      quotas: {
        session_5h: { used: 12, total: 100, remainingPercentage: 88, resetAt: "2026-12-07T16:00:00Z", unlimited: false },
      },
    },
    { provider: "claude", source: "account-quota" },
  );

  it("has the documented additive fields", () => {
    expect(envelope.supported).toBe(true);
    expect(envelope.source).toBe("account-quota");
    expect(envelope.updatedAt).toMatch(ISO_RE);
    expect(envelope.plan).toBe("Pro");
    expect(envelope.message).toBeNull();
    expect(envelope.quotas).toBeTypeOf("object");
    expect(Array.isArray(envelope.quotas)).toBe(false);
  });

  it("keeps the legacy quota bucket shape unchanged", () => {
    expect(envelope.quotas.session_5h).toMatchObject({
      used: 12,
      total: 100,
      remaining: 88,
      remainingPercentage: 88,
      resetAt: "2026-12-07T16:00:00.000Z",
      unlimited: false,
    });
  });

  it("never carries a reason or errorCode", () => {
    expect(envelope.reason).toBeUndefined();
    expect(envelope.errorCode).toBeUndefined();
  });
});

describe("shape 2 — rate-limit-header", () => {
  const envelope = normalizeUsage(
    { quotas: { requests: { used: 40, total: 100 } } },
    { provider: "groq", source: "rate-limit-header", window: "1m" },
  );

  it("labels the source and echoes the window", () => {
    expect(envelope.supported).toBe(true);
    expect(envelope.source).toBe("rate-limit-header");
    expect(envelope.window).toBe("1m");
    expect(envelope.quotas.requests).toMatchObject({ used: 40, total: 100, remainingPercentage: 60 });
  });

  it("omits window when meta did not provide one", () => {
    const out = normalizeUsage({ quotas: { a: { used: 1, total: 2 } } }, { provider: "x", source: "rate-limit-header" });
    expect(out).not.toHaveProperty("window");
  });
});

describe("shape 3 — unavailable", () => {
  const envelope = normalizeUsage(
    { quotas: { a: { used: 1, total: 2 } }, message: "No endpoint" },
    { provider: "openai", source: "unavailable", reason: "no_public_endpoint" },
  );

  it("is supported:false with a reason and empty quotas (rule 7)", () => {
    expect(envelope.supported).toBe(false);
    expect(envelope.source).toBe("unavailable");
    expect(envelope.reason).toBe("no_public_endpoint");
    expect(envelope.quotas).toEqual({});
  });

  it("defaults errorCode to unsupported and keeps a message", () => {
    expect(envelope.errorCode).toBe(ERROR_CODE.UNSUPPORTED);
    expect(typeof envelope.message).toBe("string");
    expect(envelope.message.length).toBeGreaterThan(0);
  });

  it("accepts an explicit errorCode override", () => {
    const out = normalizeUsage(null, {
      provider: "p",
      source: "unavailable",
      reason: "admin_key_required",
      errorCode: ERROR_CODE.AUTH,
    });
    expect(out.errorCode).toBe(ERROR_CODE.AUTH);
  });
});

describe("makeQuotaEnvelope helper", () => {
  it("builds unavailable by default", () => {
    expect(makeQuotaEnvelope("anthropic", { reason: "web_only" })).toMatchObject({
      supported: false,
      source: "unavailable",
      reason: "web_only",
      errorCode: ERROR_CODE.UNSUPPORTED,
      quotas: {},
    });
  });
});

describe("mapErrorCode — contract table", () => {
  it("[auth] unauthorized / expired / 401 / re-authorize", () => {
    for (const m of ["401 Unauthorized", "Token expired", "authentication failed", "Please reconnect the provider", "re-authorize"]) {
      expect(mapErrorCode(m)).toBe(ERROR_CODE.AUTH);
    }
  });

  it("[missing_credentials] key not available / no credential / add a key", () => {
    for (const m of ["API key not available. Add a key to view usage.", "No credential", "not provided"]) {
      expect(mapErrorCode(m)).toBe(ERROR_CODE.MISSING_CREDENTIALS);
    }
  });

  it("[rate_limit] rate limit / 429", () => {
    for (const m of ["429 Too Many Requests", "Rate limit exceeded"]) {
      expect(mapErrorCode(m)).toBe(ERROR_CODE.RATE_LIMIT);
    }
  });

  it("[network] network / fetch failed / timeout / ECONN", () => {
    for (const m of ["fetch failed", "request timeout", "ECONNRESET", "socket hang up"]) {
      expect(mapErrorCode(m)).toBe(ERROR_CODE.NETWORK);
    }
  });

  it("[unsupported] not implemented / no endpoint / unsupported", () => {
    for (const m of ["Usage API not implemented for foo", "no endpoint", "unsupported provider"]) {
      expect(mapErrorCode(m)).toBe(ERROR_CODE.UNSUPPORTED);
    }
  });
});
