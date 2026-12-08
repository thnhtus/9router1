// Per-connection token/cost budgets (specs/008-quota-fallback-tracking FR-010..FR-015).
//
// Deliberately parallel to the per-API-key limits in
// src/shared/constants/keyLimits.js: same periods, same validation posture
// (reject, never silently repair), but the budget lives on the connection as a
// JSON blob instead of columns, so no migration is needed.

export const CONNECTION_BUDGET_PERIODS = Object.freeze(["daily", "weekly", "monthly"]);

export const CONNECTION_BUDGET_MAX = Object.freeze({
  tokens: 2_000_000_000, // a declared token ceiling larger than any real plan
  cost: 100_000, // USD per period
});

export const CONNECTION_BUDGET_UNSET = Object.freeze({
  tokens: 0,
  cost: 0,
  period: "monthly",
});

// Windows a quota wall can name, in ascending breadth. `null` = the wall named a
// limit but no window, so only the total is known.
export const QUOTA_WINDOWS = Object.freeze(["hour", "day", "week", "month"]);
