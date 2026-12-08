/**
 * Piggyback cache cho quota đọc từ response headers của request thường.
 *
 * Một số provider (Groq, Anthropic, OpenRouter...) không có quota endpoint
 * riêng nhưng trả x-ratelimit-* / anthropic-ratelimit-* trên MỌI response.
 * Ta lưu snapshot theo connectionId trong TTL ngắn để getUsageForProvider()
 * tái dùng mà không tốn request/token nào.
 *
 * Không lưu secret, không ghi đĩa — RAM, TTL 10 phút, tối đa 1000 entries.
 */

const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 1000;

const cache = new Map();

function normalizeHeaders(headers) {
  const out = Object.create(null);
  if (typeof headers?.forEach === "function") {
    headers.forEach((value, name) => {
      out[String(name).toLowerCase()] = String(value);
    });
  } else if (headers && typeof headers === "object") {
    for (const [name, value] of Object.entries(headers)) out[name.toLowerCase()] = String(value);
  }
  return out;
}

// Header reset có 3 dạng: epoch seconds/ms, ISO timestamp, Go duration ("2m59.56s").
export function parseResetAt(value, now = Date.now()) {
  if (value === null || value === undefined || value === "") return null;
  const raw = String(value).trim();
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    return new Date(n > 1e12 ? n : n * 1000).toISOString();
  }
  if (/^(?:\d+(?:\.\d+)?(?:ms|s|m|h))+$/.test(raw)) {
    let total = 0;
    let matched = false;
    const re = /(\d+(?:\.\d+)?)(ms|s|m|h)/g;
    let m;
    while ((m = re.exec(raw))) {
      matched = true;
      const amount = Number(m[1]);
      const factor = m[2] === "h" ? 3600000 : m[2] === "m" ? 60000 : m[2] === "ms" ? 1 : 1000;
      total += amount * factor;
    }
    if (matched) return new Date(now + total).toISOString();
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function numberOrNull(value) {
  if (value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function buildQuota(headers, prefix, dimension, now) {
  // x-ratelimit-limit-requests / anthropic-ratelimit-requests-limit
  const limit = numberOrNull(headers[`${prefix}-limit-${dimension}`] ?? headers[`${prefix}-${dimension}-limit`]);
  const remaining = numberOrNull(headers[`${prefix}-remaining-${dimension}`] ?? headers[`${prefix}-${dimension}-remaining`]);
  const resetRaw = headers[`${prefix}-reset-${dimension}`] ?? headers[`${prefix}-${dimension}-reset`];
  if (limit === null && remaining === null && !resetRaw) return null;
  const resetAt = parseResetAt(resetRaw, now);
  return {
    limit,
    remaining,
    used: limit !== null && remaining !== null ? Math.max(0, limit - remaining) : null,
    resetAt,
  };
}

export function parseRateLimitHeaders(headers, now = Date.now()) {
  const flat = normalizeHeaders(headers);
  const quotas = {};
  let matched = false;
  for (const prefix of ["x-ratelimit", "anthropic-ratelimit"]) {
    for (const dimension of ["requests", "tokens", "input-tokens", "output-tokens"]) {
      const quota = buildQuota(flat, prefix, dimension, now);
      if (quota) {
        quotas[`${prefix}:${dimension}`] = quota;
        matched = true;
      }
    }
  }
  if (!matched) return null;
  return { quotas, recordedAt: new Date(now).toISOString() };
}

export function recordRateLimitHeaders(connectionId, headers, now = Date.now()) {
  if (!connectionId) return null;
  const snapshot = parseRateLimitHeaders(headers, now);
  if (!snapshot) return null;
  cache.delete(connectionId);
  cache.set(connectionId, { ...snapshot, expiresAt: now + TTL_MS });
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
  return snapshot;
}

export function getRateLimitSnapshot(connectionId, now = Date.now()) {
  if (!connectionId) return null;
  const entry = cache.get(connectionId);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    cache.delete(connectionId);
    return null;
  }
  const { expiresAt, ...snapshot } = entry;
  return snapshot;
}

export function clearRateLimitCache() {
  cache.clear();
}
