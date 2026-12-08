/**
 * open-sse/services/quota/wall.js
 *
 * Turns the block message a provider already left on a connection into a quota
 * reading. The message is persisted by `markAccountUnavailable`
 * (src/sse/services/auth.js) on every 4xx/5xx that locks an account, and it very
 * often names the real allowance and its reset instant:
 *
 *   "You have used up your daily free allocation of 10,000 neurons ..."
 *   "You have reached the daily limit of 60 free-model requests, it resets at 00:00 UTC."
 *   "Your next rolling 7-day period starts on 11 Dec 2026 at 07:02 UTC"
 *   "You are over the free limit of 25,000 tokens"
 *   "[429]: The usage limit has been reached"
 *
 * Rules (specs/008-quota-fallback-tracking):
 *   FR-002 extract allowance / reset / classification when present
 *   FR-005 an auth failure is NOT a quota wall
 *   FR-006 never invent a reset instant
 *
 * Pure: no DB, no network, no src/ imports (constitution I). Never throws
 * (constitution III) — unparsable input yields a wall with no numbers, which is
 * still better than a blank row.
 */

import { noticeResetMs } from "../responseNormalize.js";

/** Wall classifications. `auth` is surfaced but is never rendered as a quota wall. */
export const WALL_KIND = Object.freeze({
  ALLOWANCE: "allowance",
  THROTTLE: "throttle",
  PAYMENT: "payment",
  AUTH: "auth",
});

const AUTH_RE = /401|403|unauthoriz|unauthoris|re-?authori[sz]e|session rejected|authentication (?:failed|error|invalid)|credential[s]? (?:invalid|expired|rejected)|(?:api )?key (?:invalid|expired|revoked)|invalid or inactive|token invalid|cookies are no longer valid|reconnect/i;

const PAYMENT_RE = /402|insufficient credits|credits? (?:are |is )?exhausted|out of credits|payment required|add (?:more )?credits|top up|billing/i;

const ALLOWANCE_RE = /limit|allocation|allowance|quota|budget|usage limit|free tier|rolling \d+[- ]day/i;

const EXHAUSTED_RE = /reached|exceeded|used up|over the|exhausted|limit has been|no (?:more )?(?:credits|requests|tokens)|out of/i;

// "daily limit of 60 free-model requests", "free allocation of 10,000 neurons",
// "free limit of 25,000 tokens", "usage limit of 100 requests per day"
const LIMIT_OF_RE = /(?:daily|monthly|weekly|hourly|rolling \d+[- ]day|free)?\s*(?:usage\s+|free\s+)?(?:limit|allocation|allowance|quota)\s*(?:of|:)\s*([\d][\d,]*(?:\.\d+)?)\s*([a-zA-Z][a-zA-Z-]*(?:\s+[a-zA-Z][a-zA-Z-]*){0,3})/i;

// "100,000 tokens and 50 requests a day", "2000 requests per minute"
const AMOUNT_PER_RE = /([\d][\d,]*(?:\.\d+)?)\s+(tokens?|requests?|neurons?|credits?|calls?|messages?|prompts?)\s+(?:a|per|\/)\s*(day|month|week|hour|minute|second)/i;

const UNIT_ALIASES = [
  [/neuron/i, "neurons"],
  [/token/i, "tokens"],
  [/request|call|message|prompt/i, "requests"],
  [/credit/i, "credits"],
  [/character|char\b/i, "characters"],
];

const WINDOW_ALIASES = [
  [/daily|per day|a day|resets? (?:at|each) (?:midnight|00:00)/i, "day"],
  [/weekly|per week|a week|7[- ]day/i, "week"],
  [/monthly|per month|a month|30[- ]day/i, "month"],
  [/hourly|per hour|an hour/i, "hour"],
  [/per minute|a minute|\/min\b/i, "minute"],
];

/** Trim a captured unit phrase down to a canonical unit name. */
function canonicalUnit(rawUnit) {
  const text = String(rawUnit || "").trim();
  if (!text) return null;
  for (const [re, name] of UNIT_ALIASES) if (re.test(text)) return name;
  return null;
}

/** Trim a window phrase down to "day" | "week" | "month" | "hour" | "minute". */
function canonicalWindow(text) {
  const flat = String(text || "");
  for (const [re, name] of WINDOW_ALIASES) if (re.test(flat)) return name;
  return null;
}

function toNumber(raw) {
  const n = Number(String(raw).replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Reset instant named by a wall message, in epoch ms, or null.
 *
 * `noticeResetMs` (the grammar the engine already uses when it persists the
 * cooldown) covers ISO timestamps and "resets at HH:MM UTC". Two provider
 * phrasings it does not cover are added here:
 *   "next rolling 7-day period starts on 11 Dec 2026 at 07:02 UTC"
 *   "Retry after 60430 seconds"
 *
 * @param {string} text
 * @param {number} now
 * @returns {number|null}
 */
export function wallResetMs(text, now = Date.now()) {
  const flat = String(text || "");
  if (!flat) return null;
  return noticeResetMs(flat, now) || absoluteDateResetMs(flat, now) || retryAfterResetMs(flat, now);
}

const ABSOLUTE_RESET_RE = /(?:starts?|resets?|renews?|available)\s+(?:on|at)\s+(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})(?:\s*(?:at|,)?\s*(\d{1,2}):(\d{2}))?\s*UTC/i;

/** "next rolling 7-day period starts on 11 Dec 2026 at 07:02 UTC" → epoch ms. */
function absoluteDateResetMs(flat, now) {
  const m = flat.match(ABSOLUTE_RESET_RE);
  if (!m) return null;
  const month = monthIndex(m[2]);
  if (month === null) return null;
  const day = Number(m[1]);
  const hour = m[4] !== undefined ? Number(m[4]) : 0;
  const minute = m[5] !== undefined ? Number(m[5]) : 0;
  if (!(day <= 31 && hour < 24 && minute < 60)) return null;
  const ts = Date.UTC(Number(m[3]), month, day, hour, minute, 0, 0);
  return Number.isFinite(ts) && ts > now ? ts : null;
}

const RETRY_AFTER_RE = /retry\s+after\s+(\d+(?:\.\d+)?)\s*(seconds?|secs?|s\b|minutes?|mins?|m\b|hours?|hrs?|h\b)/i;
const RETRY_AFTER_FACTOR_MS = { h: 3600000, m: 60000, s: 1000 };

/** "Retry after 60430 seconds" → epoch ms. */
function retryAfterResetMs(flat, now) {
  const m = flat.match(RETRY_AFTER_RE);
  if (!m) return null;
  const factor = RETRY_AFTER_FACTOR_MS[m[2][0].toLowerCase()];
  if (!factor) return null;
  const ts = now + Number(m[1]) * factor;
  return Number.isFinite(ts) && ts > now ? ts : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function monthIndex(name) {
  const key = String(name || "").slice(0, 3).toLowerCase();
  const idx = MONTHS.indexOf(key);
  return idx >= 0 ? idx : null;
}

/**
 * Classify a block message.
 * @param {string} text
 * @param {number|null} errorCode upstream HTTP status, when known
 * @returns {string} one of WALL_KIND values
 */
export function classifyWall(text, errorCode = null) {
  const flat = String(text || "");
  const code = Number(errorCode) || null;

  // Ordering matters: a 401 that also mentions "limit" is still auth (FR-005).
  if (code === 401 || code === 403) return WALL_KIND.AUTH;
  if (AUTH_RE.test(flat)) return WALL_KIND.AUTH;

  // A numeric allowance named in the message outranks the status code: several
  // providers answer 402 for "you hit the daily limit of N", and PAYMENT_RE would
  // otherwise match the bare "402" substring and report the wall as a payment
  // problem with no numbers.
  if (extractAllowance(flat).limit !== null) return WALL_KIND.ALLOWANCE;

  if (code === 402 || PAYMENT_RE.test(flat)) return WALL_KIND.PAYMENT;

  const namesAllowance = ALLOWANCE_RE.test(flat) || LIMIT_OF_RE.test(flat) || AMOUNT_PER_RE.test(flat);
  if (namesAllowance) return WALL_KIND.ALLOWANCE;

  if (code === 429 || /429|rate.?limit|too many requests|throttl/i.test(flat)) return WALL_KIND.THROTTLE;

  // Blocked but nothing recognisable: treat as a throttle, not as an allowance.
  return WALL_KIND.THROTTLE;
}

/**
 * Named allowance in a wall message.
 * @param {string} text
 * @returns {{limit: number|null, unit: string|null, window: string|null, text: string|null}}
 */
export function extractAllowance(text) {
  const flat = String(text || "");
  const none = { limit: null, unit: null, window: null, text: null };
  if (!flat) return none;

  const ofMatch = flat.match(LIMIT_OF_RE);
  if (ofMatch) {
    const limit = toNumber(ofMatch[1]);
    if (limit !== null) {
      return {
        limit,
        unit: canonicalUnit(ofMatch[2]),
        window: canonicalWindow(flat),
        text: clauseAround(flat, ofMatch.index, ofMatch[0].length),
      };
    }
  }

  const perMatch = flat.match(AMOUNT_PER_RE);
  if (perMatch) {
    const limit = toNumber(perMatch[1]);
    if (limit !== null) {
      return {
        limit,
        unit: canonicalUnit(perMatch[2]),
        window: canonicalWindow(perMatch[3]) || canonicalWindow(flat),
        text: clauseAround(flat, perMatch.index, perMatch[0].length),
      };
    }
  }

  // Nothing numeric named, but an allowance may still be described.
  if (ALLOWANCE_RE.test(flat)) {
    return { limit: null, unit: null, window: canonicalWindow(flat), text: null };
  }
  return none;
}

/** The sentence-ish window around a match, for the human-readable label. */
function clauseAround(text, index, length) {
  const start = Math.max(0, index);
  const end = Math.min(text.length, index + length);
  let from = start;
  while (from > 0 && !/[.!?;\n]/.test(text[from - 1])) from--;
  let to = end;
  while (to < text.length && !/[.!?;\n]/.test(text[to])) to++;
  const clause = text.slice(from, to).replace(/\s+/g, " ").trim();
  return clause || text.slice(start, end).trim();
}

/** HTTP status carried by the message itself, e.g. "[429]: ..." → 429. */
function statusFromMessage(text) {
  const match = String(text || "").match(/^\s*\[(\d{3})\]/);
  return match ? Number(match[1]) : null;
}

/** Earliest still-active model lock instant, in epoch ms. */
function earliestModelLock(connection, now) {
  let earliest = null;
  for (const [key, value] of Object.entries(connection || {})) {
    if (!key.startsWith("modelLock_")) continue;
    const ts = value ? Date.parse(value) : NaN;
    if (!Number.isFinite(ts) || ts <= now) continue;
    if (earliest === null || ts < earliest) earliest = ts;
  }
  return earliest;
}

/**
 * Build a wall observation from a persisted connection row.
 *
 * @param {object} connection provider connection (lastError + cooldown fields)
 * @param {{now?: number}} [options]
 * @returns {{kind: string, allowanceText: string|null, limit: number|null,
 *            unit: string|null, window: string|null, resetAtMs: number|null,
 *            recordedAtMs: number|null, summary: string} | null}
 *          null when the connection carries no block message at all.
 */
export function parseWall(connection, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  if (!connection || typeof connection !== "object") return null;

  const raw = typeof connection.lastError === "string" ? connection.lastError.trim() : "";
  if (!raw) return null;

  try {
    // The message's own "[NNN]:" prefix is the status the provider actually sent,
    // which can disagree with the persisted `errorCode` after a retry (bazaarlink
    // stores 402 while the wall text is a 429 daily-limit message).
    const messageStatus = statusFromMessage(raw);
    const errorCode = messageStatus ?? (Number(connection.errorCode) || null);
    const kind = classifyWall(raw, errorCode);
    const allowance = extractAllowance(raw);

    // Reset precedence: what the message itself names, then a persisted cooldown,
    // then an active per-model lock. Never a value we made up (FR-006).
    const recordedAtMs = connection.lastErrorAt ? Date.parse(connection.lastErrorAt) || null : null;
    const messageReset = wallResetMs(raw, now);
    const rateLimitedUntil = connection.rateLimitedUntil ? Date.parse(connection.rateLimitedUntil) || null : null;
    const resetAtMs = messageReset
      || (rateLimitedUntil && rateLimitedUntil > now ? rateLimitedUntil : null)
      || earliestModelLock(connection, now);

    return {
      kind,
      limit: allowance.limit,
      unit: allowance.unit,
      window: allowance.window,
      resetAtMs: resetAtMs || null,
      recordedAtMs,
      summary: raw,
    };
  } catch {
    // A wall we cannot parse is still a wall: keep the message, claim no numbers.
    return {
      kind: WALL_KIND.THROTTLE,
      limit: null,
      unit: null,
      window: null,
      resetAtMs: null,
      recordedAtMs: null,
      summary: raw,
    };
  }
}

/**
 * Whether a wall is still in force. A wall whose reset instant has passed is
 * suppressed only once a later success was recorded for the connection (FR-004);
 * otherwise it renders as "reset expected" instead of silently disappearing.
 *
 * @param {object} wall parseWall output
 * @param {{now?: number, lastSuccessAt?: string|number|null}} [options]
 * @returns {{active: boolean, lapsed: boolean}}
 */
export function wallState(wall, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  if (!wall) return { active: false, lapsed: false };

  const recordedAt = wall.recordedAtMs || 0;
  const successAt = options.lastSuccessAt ? Date.parse(options.lastSuccessAt) || 0 : 0;
  const succeededAfter = successAt > recordedAt;

  if (wall.resetAtMs === null) {
    // No reset named: still in force until something proves otherwise.
    return { active: !succeededAfter, lapsed: false };
  }
  if (now < wall.resetAtMs) return { active: true, lapsed: false };

  // Reset instant has passed. Only a later success retires the wall.
  return { active: !succeededAfter, lapsed: !succeededAfter };
}

/** Human one-liner for a wall reading. Never invents a reset instant. */
export function describeWall(wall) {
  if (!wall) return "";
  const parts = [];
  if (wall.limit !== null && wall.limit !== undefined) {
    parts.push(`Allowance of ${wall.limit.toLocaleString()} ${wall.unit || "units"}`);
  } else if (wall.kind === WALL_KIND.PAYMENT) parts.push("Provider credits are exhausted");
  else if (wall.kind === WALL_KIND.AUTH) parts.push("Provider rejected the stored credential");
  else parts.push("Provider is throttling this account");

  if (wall.resetAtMs) parts.push(`resets at ${new Date(wall.resetAtMs).toISOString()}`);
  else parts.push("reset time unknown");
  return parts.join(" — ");
}

