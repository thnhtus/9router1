/**
 * Quota contract conformance (specs/006-quota-tracker-expansion, task T018).
 *
 * Asserts rules 1–8 of contracts/quota-response.md across EVERY resolvable
 * provider id (registry-driven), so consumers can rely on one shape.
 */
import { describe, it, expect } from "vitest";
import { normalizeUsage, makeQuotaEnvelope, isEmptyQuota, ERROR_CODE } from "../../open-sse/services/quota/normalize.js";
import {
  resolveQuotaSource,
  resolveUnsupportedReason,
  activeProviderIds,
  QUOTA_SOURCE,
} from "../../open-sse/services/quotaSources.js";

const ALLOWED_ERROR_CODES = new Set(Object.values(ERROR_CODE));
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Build the envelope a provider would actually return, given its source. */
function envelopeFor(id) {
  const { source } = resolveQuotaSource(id);
  if (source === QUOTA_SOURCE.ACCOUNT_QUOTA) {
    return normalizeUsage({ plan: "P", quotas: { window: { used: 1, total: 2 } } }, { provider: id, source });
  }
  if (source === QUOTA_SOURCE.RATE_LIMIT_HEADER) {
    return normalizeUsage({ quotas: { requests: { used: 1, total: 10 } } }, { provider: id, source, window: "1m" });
  }
  return makeQuotaEnvelope(id, { reason: resolveUnsupportedReason(id) });
}

describe("contract conformance over every active provider", () => {
  const ids = activeProviderIds();

  it("rule 3: quotas is always a non-null, non-array object", () => {
    for (const id of ids) {
      const env = envelopeFor(id);
      expect(env.quotas).not.toBeNull();
      expect(typeof env.quotas).toBe("object");
      expect(Array.isArray(env.quotas)).toBe(false);
    }
  });

  it("rule 4: supported / source / updatedAt always present", () => {
    for (const id of ids) {
      const env = envelopeFor(id);
      expect(typeof env.supported).toBe("boolean");
      expect(typeof env.source).toBe("string");
      expect(env.updatedAt).toMatch(ISO_RE);
    }
  });

  it("rule 5: reason present ⇔ supported === false", () => {
    for (const id of ids) {
      const env = envelopeFor(id);
      if (env.supported === false) {
        expect(typeof env.reason).toBe("string");
        expect(env.reason.length).toBeGreaterThan(0);
      } else {
        expect(env.reason).toBeUndefined();
      }
    }
  });

  it("rule 6: errorCode is closed over the fixed vocabulary", () => {
    for (const id of ids) {
      const env = envelopeFor(id);
      if (env.errorCode != null) {
        expect(ALLOWED_ERROR_CODES.has(env.errorCode)).toBe(true);
      }
    }
  });

  it("rule 7: unavailable ⇒ empty quotas, never fabricated numbers", () => {
    for (const id of ids) {
      const env = envelopeFor(id);
      if (env.supported === false) {
        expect(env.quotas).toEqual({});
        expect(isEmptyQuota(env)).toBe(true);
      }
    }
  });

  it("rule 8: no secret material ever appears in the payload", () => {
    const SECRET_KEYS = ["accessToken", "apiKey", "refreshToken", "idToken"];
    for (const id of ids) {
      const env = envelopeFor(id);
      const json = JSON.stringify(env);
      for (const key of SECRET_KEYS) {
        expect(json).not.toContain(`"${key}"`);
      }
    }
  });

  it("covers the whole registry (no provider skipped)", () => {
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      expect(envelopeFor(id)).toBeTruthy();
    }
  });
});
