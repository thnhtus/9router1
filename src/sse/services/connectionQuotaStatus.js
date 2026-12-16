// Assembles the layered quota status for one connection
// (specs/008-quota-fallback-tracking, plan.md "Reading resolution").
//
// App-side glue: this is the only place that reads the DB for a wall/header/budget
// reading, which is why it lives in src/sse instead of open-sse (constitution I).
import { getConnectionLastSuccessAt } from "@/lib/db/repos/usageRepo.js";
import { parseWall, wallState } from "open-sse/services/quota/wall.js";
import { getRateLimitSnapshot } from "open-sse/services/usage/rateLimitHeaderCache.js";
import {
  wallReading,
  headerReading,
  budgetReading,
  usageReading,
  READING_ORIGIN,
} from "open-sse/services/quota/fallback.js";
import { getConnectionBudgetState, getConnectionBudgetUsage } from "./connectionBudget.js";
import { connectionBudgetPeriodStart, connectionBudgetNextReset } from "@/shared/utils/connectionBudget.js";
import { readConnectionUsage } from "@/lib/db/repos/usageRepo.js";

/** Windows the dashboard always reports, narrowest first. */
export const USAGE_WINDOWS = Object.freeze(["daily", "weekly", "monthly"]);

/**
 * Forwarded counters for every window in one pass. Three indexed aggregates on
 * `idx_uh_conn` — cheap enough to run per connection on a dashboard refresh.
 *
 * @param {object} connection
 * @param {number} now epoch ms
 * @returns {Promise<Array<{period: string, tokens: number, requests: number, cost: number,
 *          periodStart: string, resetsAt: string}>>}
 */
async function readUsageWindows(connection, now) {
  const at = new Date(now);
  const windows = await Promise.all(
    USAGE_WINDOWS.map(async (period) => {
      const periodStart = connectionBudgetPeriodStart(period, at);
      const raw = await readConnectionUsage(connection.id, periodStart);
      return {
        period,
        ...raw,
        periodStart,
        resetsAt: connectionBudgetNextReset(period, periodStart),
      };
    }),
  );
  return windows;
}

/**
 * Every fallback lane that currently has data for this connection.
 *
 * Order of evaluation is badge precedence (wall → header → budget) but the result
 * is a plain array; `composeFallback()` re-sorts by precedence.
 *
 * @param {object} connection  provider connection row
 * @param {{now?: number}} [options]
 * @returns {Promise<Array<object>>} 0..3 readings (never throws — FR-015)
 */
export async function collectFallbackReadings(connection, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  if (!connection?.id) return [];

  const readings = [];

  // Windows are needed by two lanes (wall measurement + forwarded totals), so read
  // them once and let a DB failure degrade both to "no history" instead of failing.
  let windows = [];
  try {
    windows = await readUsageWindows(connection, now);
  } catch {
    windows = [];
  }

  // 1. Wall — the provider's own block message, already persisted.
  try {
    const wall = parseWall(connection, { now });
    if (wall) {
      const lastSuccessAt = await getConnectionLastSuccessAt(connection.id).catch(() => null);
      const state = wallState(wall, { now, lastSuccessAt });
      const reading = wallReading(wall, { now, state, windows });
      if (reading) readings.push(reading);
    }
  } catch {
    // A wall we cannot read is not a reason to lose the other lanes.
  }

  // 2. Header snapshot — RAM only, no upstream call (FR-022).
  try {
    const snapshot = getRateLimitSnapshot(connection.id, now);
    const reading = headerReading(snapshot, { now });
    if (reading) readings.push(reading);
  } catch {
    /* ignore */
  }

  // 3. Declared budget measured against forwarded usage, or — when nothing is
  // declared — the forwarded totals themselves, with no denominator (FR-016).
  try {
    const budgetState = await getConnectionBudgetState(connection, now);
    const reading = budgetReading(budgetState?.budget, budgetState?.usage);
    if (reading) {
      readings.push(reading);
    } else {
      // No budget reading (no declared budget, or a cost-only budget whose cost is
      // unknown) -> show the forwarded totals. costKnown rides along so an unpriced
      // provider never renders as "$0".
      const monthly = windows.find((w) => w && w.period === "monthly");
      const usedOnly = usageReading({
        windows,
        cost: monthly?.cost || 0,
        costKnown: monthly?.costKnown,
      });
      if (usedOnly) readings.push(usedOnly);
    }
  } catch {
    /* ignore */
  }

  return readings.map((r) => ({ ...r, originSource: normalizeOrigin(r.origin) }));
}

/** Monthly forwarded totals for a connection, reusing the budget cache seam. */
export async function getForwardedUsage(connection, now = Date.now()) {
  const windows = await readUsageWindows(connection, now);
  const monthly = windows.find((w) => w.period === "monthly");
  const uncached = await getConnectionBudgetUsage(connection);
  return { ...(uncached || monthly), period: "monthly", windows };
}

function normalizeOrigin(origin) {
  return origin === READING_ORIGIN.QUOTA_WALL ? "quota-wall" : origin;
}

/**
 * Rendered status for one connection when the live account-quota read is not
 * applicable: the most restrictive lane becomes the envelope, the rest ride along
 * in `fallback`.
 *
 * @param {object} connection
 * @param {Array<object>} readings collectFallbackReadings() output
 * @returns {object|null} envelope fields contributed by the badge lane
 */
export function badgeReading(readings) {
  if (!Array.isArray(readings) || readings.length === 0) return null;
  const order = [READING_ORIGIN.QUOTA_WALL, READING_ORIGIN.RATE_LIMIT_HEADER, READING_ORIGIN.LOCAL_BUDGET, READING_ORIGIN.LOCAL_USAGE];
  const sorted = [...readings].sort((a, b) => order.indexOf(a.origin) - order.indexOf(b.origin));
  return sorted[0] || null;
}
