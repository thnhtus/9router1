/**
 * open-sse/services/quota/normalize.js
 *
 * One shared normalizer for every usage handler output.
 *
 * Existing handlers (open-sse/services/usage/*.js) already agree on a shape:
 *   success -> { plan, quotas: { [name]: { used, total, remaining,
 *                                         remainingPercentage, resetAt, unlimited } } }
 *   soft failure -> { message }
 * New handlers must feed through here instead of inventing their own fields.
 *
 * Contract: specs/006-quota-tracker-expansion/contracts/quota-response.md
 * Every field a legacy consumer reads (`plan`, `quotas`, `message`) keeps its
 * exact meaning and shape. Additions are `supported`, `source`, `reason`,
 * `errorCode`, `updatedAt`.
 */

/** @typedef {'account-quota'|'rate-limit-header'|'unavailable'} QuotaSource */
/** @typedef {'auth'|'rate_limit'|'missing_credentials'|'network'|'unsupported'} QuotaErrorCode */

/** Fixed error-code vocabulary (contract rule 6). Never extend casually. */
export const ERROR_CODE = Object.freeze({
  AUTH: "auth",
  RATE_LIMIT: "rate_limit",
  MISSING_CREDENTIALS: "missing_credentials",
  NETWORK: "network",
  UNSUPPORTED: "unsupported",
});

/**
 * Map a provider's human-readable message onto the fixed error vocabulary.
 * Ordered most-specific-first: a 401 mentioning "rate limit" is still auth.
 * @param {string|null|undefined} message
 * @returns {QuotaErrorCode|null}
 */
export function mapErrorCode(message) {
  if (typeof message !== "string" || !message.trim()) return null;
  const text = message.toLowerCase();

  // --- ordering: more specific match wins ---
  // --- ordering: more specific match wins ---
  if (/not implemented|no endpoint|unsupported|not available for this provider|no public|endpoint is not configured/.test(text)) {
    return ERROR_CODE.UNSUPPORTED;
  }
  if (/401|unauthoriz|re-?authorize|auth(entication)? (failed|error|invalid)|credential invalid|(api )?key invalid|invalid or inactive|expired|token invalid|reconnect/.test(text)) {
    return ERROR_CODE.AUTH;
  }
  if (/not available\.? add a key|no (api )?key|no credential|no access token|not provided|missing credential|add a key|key not available/.test(text)) {
    return ERROR_CODE.MISSING_CREDENTIALS;
  }
  if (/429|rate.?limit|too many requests/.test(text)) {
    return ERROR_CODE.RATE_LIMIT;
  }
  if (/network|fetch failed|timeout|econn|enotfound|socket hang up|getaddrinfo/.test(text)) {
    return ERROR_CODE.NETWORK;
  }
  return null;
}

function toIso(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function finiteOrNull(value) {
  const n = typeof value === "number" ? value : Number(value);
  return value !== null && value !== undefined && Number.isFinite(n) ? n : null;
}

/**
 * Build one quota bucket in the canonical shape.
 * Derives `remaining` / `remainingPercentage` when a handler omitted them and
 * NEVER invents a total: a missing total stays null.
 * @param {object} input
 */
export function makeBucket(input = {}) {
  const {
    label,
    used: rawUsed,
    total: rawTotal,
    remaining: rawRemaining,
    resetAt: rawResetAt,
    unlimited: rawUnlimited,
    isCreditBalance,
    currency,
    unit,
  } = input;

  const unlimited = Boolean(rawUnlimited);
  const total = finiteOrNull(rawTotal);
  const used = finiteOrNull(rawUsed);
  const remaining = finiteOrNull(rawRemaining) ?? (total != null && used != null ? Math.max(0, total - used) : null);

  const percentage = unlimited
    ? 100
    : total != null && total > 0 && remaining != null
      ? Math.max(0, Math.min(100, Math.round((remaining / total) * 100)))
      : null;

  const bucket = {
    used,
    total,
    remaining: unlimited ? null : remaining,
    remainingPercentage: unlimited ? 100 : percentage,
    resetAt: toIso(rawResetAt),
    unlimited,
  };
  if (label) bucket.label = label;
  if (typeof isCreditBalance === "boolean") bucket.isCreditBalance = isCreditBalance;
  if (currency) bucket.currency = currency;
  if (unit) bucket.unit = unit;
  return bucket;
}

function normalizeQuotas(rawQuotas) {
  const quotas = {};
  if (Array.isArray(rawQuotas)) {
    rawQuotas.forEach((bucket, index) => {
      if (!bucket || typeof bucket !== "object") return;
      const name = bucket.name || bucket.label || `quota_${index + 1}`;
      quotas[name] = makeBucket({ ...bucket, label: bucket.label || name });
    });
    return quotas;
  }
  if (rawQuotas && typeof rawQuotas === "object") {
    for (const [name, bucket] of Object.entries(rawQuotas)) {
      if (!bucket || typeof bucket !== "object") continue;
      quotas[name] = makeBucket({ ...bucket, label: bucket.label || name });
    }
  }
  return quotas;
}

/**
 * Wrap a handler result in the additive envelope.
 *
 * @param {object|null} raw   handler output
 * @param {{provider: string, source?: QuotaSource, reason?: string|null,
 *          errorCode?: QuotaErrorCode|null, window?: string|null,
 *          updatedAt?: string|Date}} meta
 * @returns {{supported: boolean, source: QuotaSource, reason?: string,
 *            errorCode?: QuotaErrorCode, window?: string, updatedAt: string,
 *            plan: string|null, quotas: object, message: string|null, raw?: object}}
 */
function unsupportedEnvelope(raw, meta, updatedAt) {
  return {
    supported: false,
    source: "unavailable",
    updatedAt,
    reason: meta.reason || "no_public_endpoint",
    errorCode: meta.errorCode || ERROR_CODE.UNSUPPORTED,
    plan: null,
    quotas: {},
    message: nonEmptyString(raw?.message) || "Quota is not available for this provider.",
  };
}

function nonEmptyString(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function normalizeUsage(raw, meta = {}) {
  // Idempotent: an already-normalized envelope passes through untouched so the
  // route never re-wraps an envelope returned by getUsageForProvider (T020).
  if (raw && typeof raw === "object" && typeof raw.supported === "boolean" && typeof raw.source === "string") {
    return raw;
  }
  const provider = meta.provider || raw?.provider || "unknown";
  const source = meta.source || "account-quota";
  const updatedAt = toIso(meta.updatedAt) || new Date().toISOString();

  if (source === "unavailable") return unsupportedEnvelope(raw, meta, updatedAt);

  if (!raw || typeof raw !== "object") {
    return {
      ...unsupportedEnvelope(raw, meta, updatedAt),
      errorCode: meta.errorCode || ERROR_CODE.NETWORK,
      message: `No usage data returned for ${provider}.`,
    };
  }

  const quotas = normalizeQuotas(raw.quotas);
  const message = nonEmptyString(raw.message);
  const hasQuotas = Object.keys(quotas).length > 0;

  const envelope = {
    supported: true,
    source,
    updatedAt,
    ...(meta.window ? { window: meta.window } : {}),
    plan: nonEmptyString(raw.plan),
    quotas,
    message,
  };

  // A handler that produced no numeric quota is a read failure, not a
  // successful empty read. Only label it when the message identifies a known
  // failure class — never invent `unsupported` for a provider that IS supported
  // (e.g. kimi's informational "usage tracked per request").
  const errorCode = meta.errorCode || (hasQuotas ? null : mapErrorCode(message));
  if (errorCode) envelope.errorCode = errorCode;

  return envelope;
}

/**
 * Canonical "no numbers" envelope. Use instead of hand-rolled objects.
 * @param {string} provider
 * @param {{source?: QuotaSource, supported?: boolean, reason?: string,
 *          errorCode?: QuotaErrorCode, message?: string}} options
 */
export function makeQuotaEnvelope(provider, options = {}) {
  const {
    source = "unavailable",
    supported = source !== "unavailable",
    reason,
    errorCode,
    message,
  } = options;

  return normalizeUsage(
    { message: message || null },
    {
      provider,
      source: supported ? source : "unavailable",
      reason: supported ? null : reason || "no_public_endpoint",
      errorCode: supported ? errorCode || null : errorCode || ERROR_CODE.UNSUPPORTED,
    },
  );
}

/** True when the envelope carries no numeric quota at all. */
export function isEmptyQuota(envelope) {
  return !envelope || envelope.supported !== true || Object.keys(envelope.quotas || {}).length === 0;
}
