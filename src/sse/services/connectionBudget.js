// Per-connection budget enforcement (specs/008-quota-fallback-tracking FR-010..FR-015).
//
// Fail-open by design, exactly like src/sse/services/keyLimits.js: a budget is a
// cost guard, not an authorization check. An unreadable row, a corrupt object or a
// failing aggregate query must never fail a request — it only removes the gate.
import { readConnectionUsage } from "@/lib/db/repos/usageRepo.js";
import {
  connectionBudgetFrom,
  hasConnectionBudget,
  connectionBudgetPeriodStart,
  connectionBudgetNextReset,
  isConnectionBudgetExhausted,
  describeConnectionBudgetExhausted,
} from "@/shared/utils/connectionBudget.js";
import * as log from "../utils/logger.js";

const USAGE_CACHE_TTL_MS = 5_000;

if (!global._connectionBudgetState) {
  global._connectionBudgetState = { usage: new Map() };
}
const state = global._connectionBudgetState;

/**
 * Budget + current-period usage for one connection.
 * Cached 5 s because a provider fan-out can touch the same connection repeatedly.
 *
 * @param {object} connection
 * @param {number} [now]
 * @returns {Promise<{budget: object, usage: object|null, exhausted: boolean}|null>}
 *          null when the connection declares no budget (nothing to enforce).
 */
export async function getConnectionBudgetState(connection, now = Date.now()) {
  try {
    const budget = connectionBudgetFrom(connection?.providerSpecificData);
    if (!hasConnectionBudget(budget)) return null;

    const cacheKey = `${connection.id}|${budget.period}|${budget.tokens}|${budget.cost}`;
    const hit = state.usage.get(cacheKey);
    // Stale only within the TTL, and only inside the current period.
    if (
      hit &&
      now - hit.ts < USAGE_CACHE_TTL_MS &&
      (!hit.usage?.resetsAt || now < Date.parse(hit.usage.resetsAt))
    ) {
      return { budget, usage: hit.usage, exhausted: hit.exhausted };
    }

    const periodStart = connectionBudgetPeriodStart(budget.period, new Date(now));
    const raw = await readConnectionUsage(connection.id, periodStart);
    const usage = {
      ...raw,
      periodStart,
      resetsAt: connectionBudgetNextReset(budget.period, periodStart),
    };
    const exhausted = isConnectionBudgetExhausted(budget, usage);
    state.usage.set(cacheKey, { usage, exhausted, ts: now });
    return { budget, usage, exhausted };
  } catch (e) {
    // Fail open (FR-015): no gate, no numbers.
    log.warn("AUTH", `connection-budget: read failed for ${connection?.id?.slice?.(0, 8) || "?"}: ${e.message}`);
    return null;
  }
}

/**
 * Usage snapshot for the dashboard — uncached, authoritative (FR-011).
 * @param {object} connection
 */
export async function getConnectionBudgetUsage(connection) {
  const budget = connectionBudgetFrom(connection?.providerSpecificData);
  if (!hasConnectionBudget(budget)) return null;
  try {
    const periodStart = connectionBudgetPeriodStart(budget.period);
    const usage = await readConnectionUsage(connection.id, periodStart);
    return {
      ...usage,
      periodStart,
      period: budget.period,
      resetsAt: connectionBudgetNextReset(budget.period, periodStart),
    };
  } catch {
    return null;
  }
}

/**
 * Split candidate connections into allowed / over-budget.
 * Returns the input untouched when nothing declares a budget.
 *
 * @param {Array<object>} connections
 * @param {number} [now]
 * @returns {Promise<{allowed: Array<object>, overBudget: Array<{connection: object, budget: object, usage: object}>}>}
 */
export async function partitionByBudget(connections, now = Date.now()) {
  const list = Array.isArray(connections) ? connections : [];
  if (list.length === 0) return { allowed: [], overBudget: [] };

  const allowed = [];
  const overBudget = [];
  for (const connection of list) {
    const snapshot = await getConnectionBudgetState(connection, now);
    if (snapshot?.exhausted) overBudget.push({ connection, budget: snapshot.budget, usage: snapshot.usage });
    else allowed.push(connection);
  }
  return { allowed, overBudget };
}

/**
 * Whether every candidate is refused by its own budget — the case that turns into
 * a 402 instead of a fallback to another account (FR-013).
 *
 * @param {Array<{connection: object, budget: object, usage: object}>} overBudget
 */
export function budgetExhaustedResponse(overBudget) {
  const first = overBudget?.[0];
  if (!first) return null;
  const resetsAt = first.usage?.resetsAt ? Date.parse(first.usage.resetsAt) : NaN;
  const retryAfter = Number.isFinite(resetsAt)
    ? Math.max(1, Math.ceil((resetsAt - Date.now()) / 1000))
    : null;
  return {
    status: 402,
    // Connection name is operator-authored, never a credential.
    message: describeConnectionBudgetExhausted(first.budget, first.usage, first.connection?.name),
    retryAfter,
    headers: retryAfter ? { "Retry-After": String(retryAfter) } : null,
  };
}

/** Test seam: reset the in-memory usage cache. */
export function __resetConnectionBudgetState() {
  state.usage.clear();
}
