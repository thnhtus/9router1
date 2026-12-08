// Pure helpers for per-connection budgets (specs/008-quota-fallback-tracking).
// No DB, no request objects — safe to import from the engine, the route and the UI.
import {
  CONNECTION_BUDGET_PERIODS,
  CONNECTION_BUDGET_MAX,
  CONNECTION_BUDGET_UNSET,
} from "@/shared/constants/connectionBudget.js";

const nonNeg = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const period = (v) =>
  CONNECTION_BUDGET_PERIODS.includes(v) ? v : CONNECTION_BUDGET_UNSET.period;

/** Read a budget off a connection's providerSpecificData (missing/corrupt → unset). */
export function connectionBudgetFrom(pathLike) {
  const raw = pathLike?.budget;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...CONNECTION_BUDGET_UNSET };
  }
  return {
    tokens: Math.floor(nonNeg(raw.tokens)),
    cost: nonNeg(raw.cost),
    period: period(raw.period),
  };
}

/** True when at least one ceiling was declared — the only case worth gating. */
export function hasConnectionBudget(budget) {
  return !!budget && (budget.tokens > 0 || budget.cost > 0);
}

/**
 * Validate a client-supplied budget. Rejects rather than repairs, so a declared
 * ceiling is never silently changed or dropped.
 *
 * @returns {{ok: true, value: object} | {ok: false, error: string}}
 */
export function validateConnectionBudgetInput(input) {
  if (input === null || input === undefined) {
    return { ok: true, value: { ...CONNECTION_BUDGET_UNSET } };
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "budget must be an object { tokens, cost, period }" };
  }

  const allowed = ["tokens", "cost", "period"];
  const extra = Object.keys(input).filter((k) => !allowed.includes(k));
  if (extra.length) return { ok: false, error: `unexpected field(s) ${extra.join(", ")}` };

  const out = { ...CONNECTION_BUDGET_UNSET };
  for (const field of ["tokens", "cost"]) {
    if (input[field] === undefined) continue;
    const v = input[field];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
      return { ok: false, error: `${field}: must be a non-negative number` };
    }
    if (v > CONNECTION_BUDGET_MAX[field]) {
      return { ok: false, error: `${field}: must be at most ${CONNECTION_BUDGET_MAX[field]}` };
    }
    if (field === "tokens" && !Number.isInteger(v)) {
      return { ok: false, error: `${field}: must be an integer` };
    }
    out[field] = v;
  }

  if (input.period !== undefined) {
    if (!CONNECTION_BUDGET_PERIODS.includes(input.period)) {
      return { ok: false, error: `period: must be one of ${CONNECTION_BUDGET_PERIODS.join(", ")}` };
    }
    out.period = input.period;
  }

  return { ok: true, value: out };
}

/** ISO start of the current budget period (UTC) — resets need no cron. */
export function connectionBudgetPeriodStart(periodName, now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  if (periodName === "daily") return new Date(Date.UTC(y, m, d.getUTCDate())).toISOString();
  if (periodName === "weekly") {
    // ISO week: Monday 00:00 UTC. getUTCDay() is 0=Sun..6=Sat, so Sunday is 6 days
    // back to its Monday and every other day is (day-1) back.
    const dayOfWeek = d.getUTCDay();
    const backDays = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    return new Date(Date.UTC(y, m, d.getUTCDate() - backDays)).toISOString();
  }
  return new Date(Date.UTC(y, m, 1)).toISOString();
}

/** ISO instant the current period rolls over. */
export function connectionBudgetNextReset(periodName, periodStart) {
  const d = new Date(periodStart);
  if (periodName === "daily") d.setUTCDate(d.getUTCDate() + 1);
  else if (periodName === "weekly") d.setUTCDate(d.getUTCDate() + 7);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString();
}

/** Exhausted when a declared ceiling was reached. */
export function isConnectionBudgetExhausted(budget, usage) {
  if (!hasConnectionBudget(budget) || !usage) return false;
  const tokensHit = budget.tokens > 0 && Number(usage.tokens || 0) >= budget.tokens;
  const costHit = budget.cost > 0 && Number(usage.cost || 0) >= budget.cost;
  return tokensHit || costHit;
}

/** Human message for a refused request (FR-013). Names the budget, period and reset. */
export function describeConnectionBudgetExhausted(budget, usage) {
  const reset = usage?.resetsAt || "the next period";
  const parts = [];
  if (budget.tokens > 0 && Number(usage?.tokens || 0) >= budget.tokens) {
    parts.push(`${Math.round(Number(usage.tokens) || 0)}/${budget.tokens} tokens`);
  }
  if (budget.cost > 0 && Number(usage?.cost || 0) >= budget.cost) {
    parts.push(`$${(Number(usage.cost) || 0).toFixed(4)}/$${budget.cost}`);
  }
  return `Budget exceeded for this connection (${parts.join(", ")} per ${budget.period}, resets at ${reset}).`;
}
