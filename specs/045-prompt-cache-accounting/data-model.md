# Data Model — Prompt Cache Accounting

Existing storage is reused: usage rows already carry `tokens.cached_tokens` / `tokens.cache_read_input_tokens` / `tokens.cache_creation_input_tokens`, already summed in `usageRepo` daily rollups (`cachedTokens`, `cacheCreationTokens`). No schema migration is required for v1; the entities below are **derived view models + one in-memory store**.

## 1. CacheUsageRecord (existing, extended usage)

| Field | Type | Source | Rules |
|---|---|---|---|
| `cachedTokens` | number | `cache_read_input_tokens` ?? `cached_tokens` ?? 0 | ≥ 0; never negative |
| `cacheCreationTokens` | number | `cache_creation_input_tokens` ?? 0 | ≥ 0 |
| `promptTokens` | number | usage input total | ≥ cachedTokens + cacheCreationTokens when provider reports inclusive totals (see normalization rules in code) |
| `cost` | number | existing cost calc | recalculation per §3 below |

Validation: missing/negative → 0 (fail-open, never throw in read path).
Backward compat: old rows without cache fields = 0 cached / 0 creation; savings contribution 0, never NaN.

## 2. SavingsSummary (view model, derived per window)

| Field | Type | Derivation |
|---|---|---|
| `savings` | number | `cachedTokens × (inputRate − cachedRate) − cacheCreationTokens × max(0, writeRate − inputRate)` (existing `computeSavings` net form) |
| `unamortized` | boolean | `savings <= 0` over the selected window (Q3 = A) |
| `savingsRate` | number | `savings / (savings + grossCost)` or equivalent; ≤ 1, 0 when denominator 0 |
| `pricingFallback` | boolean | true when any leg used input-rate fallback because cached/write price unset (§7 research) |
| `scope` | `global \| provider` | warning evaluated at both scopes (Q4 = A) |
| `windowStart/End` | ISO | matches the existing dashboard time window selection |

## 3. Cost recalculation rules

- When cached price and write price are both set: charge each leg at its own rate (no double counting; cached tokens are NOT re-charged at input rate).
- When cached price unset: charged at input rate (savings contribution 0 for that leg) and `pricingFallback = true`.
- When write price unset: write leg charged at input rate; no negative penalty applied; `pricingFallback = true`.
- If provider reports exclusive totals (cached not included in input): normalize to inclusive before formula; if inclusive: subtract cache legs from fresh-input leg before applying input rate.
- Zero-sum edge: all legs 0 → savings 0, unamortized false, no NaN/DivideByZero.

## 4. HitRateWarning (display-only, derived)

| Field | Type | Rules |
|---|---|---|
| `hitRate` | number | `cachedTokens / (cachedTokens + freshInputTokens + cacheCreationTokens)` over window; 0 when denominator 0 |
| `threshold` | number | default 0.10 (10%) over 24h, configurable through existing settings surface |
| `warn` | boolean | `hitRate < threshold` AND denominator > 0 (all-zero window never warns) |
| `scope` | global / provider | per-provider + global rows (Q4 = A) |
| `notified` | n/a | never notified; re-evaluated every dashboard load, no dedupe |

## 5. SessionAffinity (in-memory)

| Field | Type | Rules |
|---|---|---|
| `key` | string | `${provider}:${sessionId}`; fallback `${provider}:${comboName}` when no session id |
| `connectionId` | string | target account/connection chosen for first request |
| `model` | string | target model id |
| `lastUsedAt` | epoch ms | updated on each routed request; TTL eviction matches combo sticky-state TTL |
| `retainedOnMiss` | implicit | key is never deleted on cache miss or fallback (Q2 = A); only TTL/eviction removes it |

State: `{unpinned} → {pinned} → (target unavailable) → {pinned, fallback-served}` (key kept). Restart loses map — acceptable (research §6).

## 6. MarkerBudgetDiagnostic

| Field | Type | Rules |
|---|---|---|
| `event` | `"marker_budget_exhausted"` | emitted only, no payload mutation (Q1 = A) |
| `provider`, `model` | string | from resolved routing target |
| `clientMarkerCount`, `limit` | number | client count ≥ provider `markerLimit` triggers emit |
| `ts` | epoch ms | attached to request context next to `usage`, persisted via request-log event channel (no new table) |

Request outcome unaffected: HTTP status/body unchanged whether the diagnostic fires or not (fail-open).
