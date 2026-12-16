/**
 * open-sse/services/quota/fallback.js
 *
 * Turns the three fallback lanes (wall / rate-limit header / declared budget)
 * into readings with the canonical bucket shape, and layers them.
 *
 * Rules (specs/008-quota-fallback-tracking):
 *   FR-003  wall readings are labelled by origin, never as provider account quota
 *   FR-006  no invented reset instant; no invented denominator
 *   FR-012  budget readings are labelled `local-budget` and stay distinct
 *   FR-021  header readings carry their age so the UI can mark them stale
 *   FR-031  badge precedence: wall → header → budget
 *
 * Pure: no DB, no network. The app-side caller supplies the raw inputs.
 */

import { makeBucket } from "./normalize.js";
import { WALL_KIND, describeWall } from "./wall.js";

/** Response-level `source` vocabulary (extends the capability vocabulary). */
export const READING_ORIGIN = Object.freeze({
  ACCOUNT_QUOTA: "account-quota",
  RATE_LIMIT_HEADER: "rate-limit-header",
  QUOTA_WALL: "quota-wall",
  LOCAL_BUDGET: "local-budget",
  LOCAL_USAGE: "local-usage",
  UNAVAILABLE: "unavailable",
});

/** Fallback origins in badge precedence order — most restrictive first (FR-031). */
export const BADGE_PRECEDENCE = Object.freeze([
  READING_ORIGIN.QUOTA_WALL,
  READING_ORIGIN.RATE_LIMIT_HEADER,
  READING_ORIGIN.LOCAL_BUDGET,
  READING_ORIGIN.LOCAL_USAGE,
]);

/** A header snapshot older than this is advisory-stale (the hard TTL is 10 min). */
export const HEADER_STALE_AFTER_MS = 2 * 60 * 1000;

function isoOrNull(ms) {
  const n = Number(ms);
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null;
}

function bucketNameFor(wall) {
  const unit = String(wall?.unit || "").toLowerCase();
  const noun = unit ? unit.replace(/s$/, "") : "allowance";
  return `wall_${noun}`;
}

/** Wall window name → the billing period that measures it. */
const WINDOW_TO_PERIOD = Object.freeze({
  hour: "daily",
  day: "daily",
  week: "weekly",
  month: "monthly",
});

/** Units that are counted in requests rather than tokens. */
const REQUEST_UNITS = new Set(["request", "call", "message", "prompt", "query"]);

/**
 * Which forwarded counter a wall's unit is measured in.
 * @param {string|null} unit
 * @returns {"requests"|"tokens"}
 */
export function counterForUnit(unit) {
  const u = String(unit || "").toLowerCase().replace(/s$/, "");
  return REQUEST_UNITS.has(u) ? "requests" : "tokens";
}

/**
 * How much this connection has forwarded inside the wall's own window.
 *
 * @param {object} wall parseWall() output
 * @param {Array<{period: string, tokens: number, requests: number}>} [windows]
 * @returns {number|null} forwarded amount, or null when the window is unknown
 */
export function forwardedInWallWindow(wall, windows) {
  if (!wall?.window || !Array.isArray(windows)) return null;
  const period = WINDOW_TO_PERIOD[wall.window];
  if (!period) return null;
  const entry = windows.find((w) => w && w.period === period);
  if (!entry) return null;
  return Number(entry[counterForUnit(wall.unit)]) || 0;
}

/**
 * The single bucket a named wall contributes: how far into the allowance we are.
 * @returns {object|null}
 */
function wallBucket(wall, resetAt) {
  if (wall.limit === null || wall.limit === undefined) return null;
  // A live wall means the provider itself says the window is spent. Our own
  // request counter is not the provider's counter (retries, retries from other
  // machines, shared keys), so measuring from history here would contradict the
  // message. Only the retired-wall projection measures history.
  const bucket = makeBucket({
    label: `${wall.limit} ${wall.unit || ""} per ${wall.window || "period"}`.trim(),
    used: wall.limit,
    total: wall.limit,
    resetAt,
  });
  if (wall.unit) bucket.unit = wall.unit;
  if (wall.window) bucket.window = wall.window;
  return bucket;
}

/**
 * A wall reading. A wall always yields a reading when `wallState()` says it is in
 * force, because "blocked until X" is itself the answer (FR-001/FR-003).
 *
 * @param {object} wall parseWall() output
 * @param {{now?: number, state?: {active: boolean, lapsed: boolean},
 *          windows?: Array<{period: string, tokens: number, requests: number}>}} [options]
 *
 * `windows` is only consulted when the wall has been retired: a live wall is
 * authoritative about being spent, so its numbers are never second-guessed.
 * @returns {object|null} reading, or null when the wall is retired / is an auth failure
 */
export function wallReading(wall, options = {}) {
  if (!wall) return null;
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const state = options.state || { active: true, lapsed: false };

  // FR-005: a credential problem is an auth fault, never a quota wall.
  if (wall.kind === WALL_KIND.AUTH) return null;
  // A lapsed (window rolled over, no new 429) or retired wall must not read as a
  // live block, but the limit it named is still the best known ceiling. Project it
  // onto the forwarded counter for the same window so the operator keeps seeing
  // "used / limit" instead of losing the allowance entirely (FR-004/FR-006).
  if (!state.active) return windowAllowanceReading(wall, options.windows);

  const resetAt = isoOrNull(wall.resetAtMs);
  const quotas = {};

  // When the wall names a window AND local history covers that window, the
  // message only tells us where it started; usage history tells us how far in we
  // are. Without the history the message is all we have and "spent" is the
  // honest reading. Nothing is inferred beyond that (FR-006).
  const bucket = wallBucket(wall, resetAt);
  if (bucket) quotas[bucketNameFor(wall)] = bucket;

  const lapsedSuffix = state.lapsed ? " (reset instant passed, no successful request since)" : "";
  return {
    origin: READING_ORIGIN.QUOTA_WALL,
    supported: true,
    quotas,
    resetAt,
    recordedAt: wall.recordedAtMs ? isoOrNull(wall.recordedAtMs) : null,
    lapsed: Boolean(state.lapsed),
    message: `${describeWall(wall)}${lapsedSuffix}`,
    detail: {
      kind: wall.kind,
      limit: wall.limit,
      unit: wall.unit,
      window: wall.window,
    },
    _now: now,
  };
}

/**
 * A reading from the last observed rate-limit headers (FR-020/FR-021).
 *
 * @param {{quotas: object, recordedAt: string}|null} snapshot rateLimitHeaderCache output
 * @param {{now?: number}} [options]
 * @returns {object|null}
 */
export function headerReading(snapshot, options = {}) {
  if (!snapshot || !snapshot.quotas) return null;
  const now = Number.isFinite(options.now) ? options.now : Date.now();

  const quotas = {};
  let earliestResetMs = null;
  for (const [key, raw] of Object.entries(snapshot.quotas)) {
    if (!raw) continue;
    const bucket = makeBucket({
      label: key,
      used: raw.used,
      total: raw.limit ?? null,
      remaining: raw.remaining ?? null,
      resetAt: raw.resetAt || null,
    });
    quotas[key.replace(/^[a-z-]+:/, "").replace(/-/g, "_")] = bucket;
    const resetMs = raw.resetAt ? Date.parse(raw.resetAt) : NaN;
    if (Number.isFinite(resetMs) && (earliestResetMs === null || resetMs < earliestResetMs)) {
      earliestResetMs = resetMs;
    }
  }
  if (Object.keys(quotas).length === 0) return null;

  const recordedAtMs = snapshot.recordedAt ? Date.parse(snapshot.recordedAt) : NaN;
  if (!Number.isFinite(recordedAtMs)) return null;
  const ageMs = Math.max(0, now - recordedAtMs);

  return {
    origin: READING_ORIGIN.RATE_LIMIT_HEADER,
    supported: true,
    quotas,
    resetAt: isoOrNull(earliestResetMs),
    recordedAt: new Date(recordedAtMs).toISOString(),
    ageMs,
    stale: ageMs > HEADER_STALE_AFTER_MS,
    message: `From the last upstream response, ${formatAge(ageMs)} ago`,
    _now: now,
  };
}

/**
 * A reading that reports ONLY how much this connection has forwarded in each
 * window, with no denominator (specs/008 FR-016: never invent a total).
 *
 * This is the honest answer for the many providers whose allowance cannot be
 * read from anywhere: the operator still learns the burn rate per day / week /
 * month, and the UI renders the rows without a percentage or meter.
 *
 * @param {{tokens: number, cost: number, requests: number, periodStart?: string,
 *          period?: string, windows?: Array<{period: string, tokens: number,
 *          requests: number, periodStart?: string}>}} usage
 * @returns {object|null}
 */
export function usageReading(usage) {
  if (!usage) return null;
  const windows = normalizeUsageWindows(usage);
  if (windows.length === 0) return null;
  const period = usage.period || windows[0].period || "monthly";
  const periodStart = usage.periodStart || windows[0].periodStart || null;

  // The fullest window is what the summary line quotes; the rows carry the rest.
  const widest = windows[windows.length - 1];
  const tokens = Number(widest.tokens) || 0;
  const requests = Number(widest.requests) || 0;
  const cost = Number(usage.cost) || 0;
  // Unknown pricing (no pricing table entry) is not the same as a $0 free model.
  const explicitKnown = typeof usage.costKnown === "boolean"
    ? usage.costKnown
    : (typeof widest.costKnown === "boolean" ? widest.costKnown : undefined);
  const costKnown = explicitKnown ?? cost > 0;
  const parts = [`${tokens.toLocaleString()} tokens`, `${requests.toLocaleString()} requests`];
  if (costKnown && cost > 0) parts.push(`$${cost.toFixed(4)}`);
  const costSuffix = costKnown ? "" : " (cost unknown: no pricing)";

  return {
    origin: READING_ORIGIN.LOCAL_USAGE,
    supported: true,
    quotas: buildUsageQuotas(windows),
    usedOnly: true,
    costKnown,
    periodStart,
    period,
    message: `${periodLabel(widest.period)} (UTC, resets 00:00 UTC): ${parts.join(", ")}${costSuffix} — no provider allowance is readable`,
  };
}

/** Flatten `{windows}` (or the legacy flat counters) into a non-empty window list. */
function normalizeUsageWindows(usage) {
  const source = Array.isArray(usage.windows) && usage.windows.length > 0
    ? usage.windows
    : [{ period: usage.period || "monthly", tokens: usage.tokens, requests: usage.requests, periodStart: usage.periodStart }];
  return source
    .filter((w) => w && (Number(w.tokens) > 0 || Number(w.requests) > 0))
    .sort((a, b) => windowRank(a.period) - windowRank(b.period));
}

function buildUsageQuotas(windows) {
  const quotas = {};
  for (const w of windows) {
    const counterBuckets = [
      ["tokens", `forwarded_tokens_${w.period}`, "tokens"],
      ["requests", `forwarded_requests_${w.period}`, "requests"],
    ];
    for (const [counter, key, unit] of counterBuckets) {
      const value = Number(w[counter]) || 0;
      if (value <= 0) continue;
      const bucket = makeBucket({
        label: `${periodLabel(w.period)} (UTC) ${counter} forwarded`,
        used: value,
        total: null,
      });
      bucket.unit = unit;
      bucket.usedOnly = true;
      bucket.window = w.period;
      quotas[key] = bucket;
    }
  }
  return quotas;
}

function windowRank(period) {
  const order = ["daily", "weekly", "monthly"];
  const idx = order.indexOf(period);
  return idx === -1 ? order.length : idx;
}

/**
 * A reading from the operator-declared budget measured against forwarded usage.
 * `declared` zero/absent ⇒ no reading at all (FR-014: never fabricate a total).
 *
 * @param {{tokens?: number, cost?: number, period?: string}|null|undefined} declared
 * @param {{tokens: number, cost: number, periodStart: string, resetsAt: string}|null} usage
 * @returns {object|null}
 */
export function budgetReading(declared, usage) {
  if (!declared || typeof declared !== "object") return null;
  const tokens = Number(declared.tokens) || 0;
  const cost = Number(declared.cost) || 0;
  if (tokens <= 0 && cost <= 0) return null;
  if (!usage || !usage.periodStart) return null;
  // Absent flag (legacy callers/tests) keeps the old behaviour; false means unknown.
  const costKnown = usage.costKnown !== false;

  const quotas = {};
  if (tokens > 0) {
    quotas.budget_tokens = makeBucket({
      label: `Declared ${declared.period || "monthly"} token budget`,
      used: Number(usage.tokens) || 0,
      total: tokens,
      resetAt: usage.resetsAt || null,
    });
    quotas.budget_tokens.unit = "tokens";
  }
  if (cost > 0 && costKnown) {
    quotas.budget_cost = makeBucket({
      label: `Declared ${declared.period || "monthly"} cost budget`,
      used: Number(usage.cost) || 0,
      total: cost,
      resetAt: usage.resetsAt || null,
      currency: "USD",
      isCreditBalance: false,
    });
    quotas.budget_cost.unit = "usd";
  }
  if (Object.keys(quotas).length === 0) return null;

  return {
    origin: READING_ORIGIN.LOCAL_BUDGET,
    supported: true,
    quotas,
    resetAt: usage.resetsAt || null,
    periodStart: usage.periodStart,
    period: declared.period || "monthly",
    message: `Declared locally: ${describeBudget(declared, usage, costKnown)}`,
  };
}

function describeBudget(declared, usage, costKnown = true) {
  const parts = [];
  if (Number(declared.tokens) > 0) {
    parts.push(`${Math.round(Number(usage.tokens) || 0)}/${declared.tokens} tokens`);
  }
  if (Number(declared.cost) > 0) {
    if (costKnown) {
      parts.push(`$${(Number(usage.cost) || 0).toFixed(4)}/$${declared.cost}`);
    } else {
      parts.push("cost unknown (no pricing for this provider)");
    }
  }
  return `${parts.join(", ")} per ${declared.period || "monthly"}`;
}

function periodLabel(period) {
  if (period === "daily") return "Daily";
  if (period === "weekly") return "Weekly";
  return "Monthly";
}

function windowAllowanceReading(wall, windows) {
  if (!wall?.window || wall.limit === null || wall.limit === undefined) return null;
  if (!Array.isArray(windows)) return null;
  const period = WINDOW_TO_PERIOD[wall.window];
  if (!period) return null;
  const entry = windows.find((w) => w && w.period === period);
  if (!entry) return null;
  const counter = counterForUnit(wall.unit);
  const used = Number(entry[counter]) || 0;
  const bucket = makeBucket({
    label: `${periodLabel(period)} ${counter} (from last known ${wall.window} limit)`,
    used,
    total: wall.limit,
  });
  bucket.unit = counter === "requests" ? "requests" : "tokens";
  bucket.window = wall.window;
  bucket.measuredFromHistory = true;
  return {
    origin: READING_ORIGIN.LOCAL_USAGE,
    supported: true,
    quotas: { [`${period}_${counter}`]: bucket },
    usedOnly: false,
    period,
    message: `${periodLabel(period)} ${counter} from local history (last known limit: ${wall.limit} per ${wall.window})`,
  };
}

function formatAge(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.round(m / 60)}h`;
}

/**
 * Layer the readings into the envelope `fallback` block.
 *
 * Returns `null` when nothing has data, so the caller omits the key entirely and
 * a pre-existing payload stays field-for-field identical (SC-007).
 *
 * @param {Array<object|null>} readings
 * @returns {{primary: string, readings: Array<object>}|null}
 */
export function composeFallback(readings) {
  const present = (readings || []).filter((r) => r && r.supported === true);
  if (present.length === 0) return null;

  const ordered = [...present].sort((a, b) => rank(a.origin) - rank(b.origin));
  return {
    primary: ordered[0].origin,
    readings: ordered.map(stripInternal),
  };
}

function rank(origin) {
  const idx = BADGE_PRECEDENCE.indexOf(origin);
  return idx === -1 ? BADGE_PRECEDENCE.length : idx;
}

function stripInternal(reading) {
  const { _now, ...rest } = reading;
  return rest;
}

/**
 * The envelope fields a fallback reading contributes when it is the badge.
 * The live `account-quota` read is resolved before this; these only fill in.
 *
 * @param {object} reading
 * @param {{provider: string, now?: number}} meta
 */
export function readingEnvelope(reading, meta = {}) {
  if (!reading) return null;
  return {
    supported: true,
    source: reading.origin,
    updatedAt: isoOrNull(meta.now) || new Date().toISOString(),
    ...(reading.period ? { window: reading.period } : {}),
    plan: null,
    quotas: reading.quotas || {},
    message: reading.message || null,
    ...(reading.usedOnly ? { usedOnly: true } : {}),
    ...(typeof reading.costKnown === "boolean" ? { costKnown: reading.costKnown } : {}),
    ...(reading.errorCode ? { errorCode: reading.errorCode } : {}),
  };
}
