# Data Model: Quota Fallback Tracking

No new table, no new column, no migration. Every entity below either already exists or is a derived
view over existing rows.

## E1. Quota Status (derived, per connection)

The answer rendered for one connection. Never persisted.

| Field | Type | Source | Rules |
| --- | --- | --- | --- |
| `supported` | boolean | derived | `true` only when at least one lane or the live read produced numbers. |
| `source` | enum | derived | `account-quota` \| `rate-limit-header` \| `quota-wall` \| `local-budget` \| `unavailable`. |
| `reason` | enum/null | derived | Present ⇔ `supported === false`. Existing vocabulary (`no_public_endpoint`, `admin_key_required`, `web_only`, `no_request_seen_yet`). |
| `errorCode` | enum/null | derived | Closed set `auth \| rate_limit \| missing_credentials \| network \| unsupported`. |
| `updatedAt` | ISO | `now` | Always present. |
| `plan` | string/null | live read only | Unchanged semantics. |
| `quotas` | object map | active lane | Canonical buckets from `makeBucket()`. |
| `message` | string/null | lane | Human one-liner; suppressed in the row when a fallback reading renders. |
| `fallback` | object/null | derived | **New, optional.** Omitted entirely when no lane has data. |

Validation: `Object.keys(quotas).length === 0` ⇒ `supported === false` for lanes that carry no numbers
(a wall with no named allowance still sets `supported: true` because it carries a status and a reset).

## E2. Quota Reading (bucket, existing shape)

Produced by `makeBucket()` in `open-sse/services/quota/normalize.js`. Unchanged:

`{ label?, used, total, remaining, remainingPercentage, resetAt, unlimited, isCreditBalance?, currency?, unit? }`

Rule enforced by `makeBucket` and inherited here: **a missing `total` stays `null`** — no lane may
synthesise a denominator (FR-006, FR-014).

## E3. Wall Observation (derived from `providerConnections.data`)

Inputs, all already written by `markAccountUnavailable` (`src/sse/services/auth.js:248`):

| Input | Where | Notes |
| --- | --- | --- |
| `lastError` | `data` JSON | Truncated to 200 chars by `markAccountUnavailable` (`reason = errorText.slice(0,200)`). |
| `lastErrorAt` | `data` JSON | ISO instant the wall was recorded. |
| `errorCode` | `data` JSON | Upstream HTTP status (number). |
| `rateLimitedUntil` | `data` JSON | Legacy cooldown instant, when present. |
| `modelLock_<model>` | `data` JSON | Per-model cooldown instant; the earliest active one bounds the wall. |
| `backoffLevel` | `data` JSON | Existing fallback ladder level. |

Derived:

| Field | Type | Rules |
| --- | --- | --- |
| `kind` | enum | `allowance` (a named quota was hit) \| `throttle` (429/no allowance text) \| `auth` (credential problem) \| `payment` (402/credits). |
| `allowanceText` | string/null | The clause naming the quota, e.g. `"daily limit of 60 free-model requests"`. Never invented. |
| `resetAtMs` | number/null | From `noticeResetMs(lastError)` first, then `rateLimitedUntil`, then the earliest active `modelLock_*`. `null` when none of the three yields an instant. |
| `recordedAtMs` | number/null | From `lastErrorAt`. |

State transitions:

```text
recorded wall (lastError set)
   ├─ resetAtMs === null                        → show reading, reset field reads "unknown"
   ├─ now < resetAtMs                            → show reading + countdown
   ├─ now >= resetAtMs AND a later success exists → wall suppressed (FR-004)
   └─ now >= resetAtMs AND no later success       → show "reset expected", time since lapse
```

`kind === "auth"` never renders as a quota wall (FR-005); it renders as an auth problem.

## E4. Declared Budget (stored in `providerConnections.data.providerSpecificData.budget`)

| Field | Type | Rules |
| --- | --- | --- |
| `tokens` | number ≥ 0 | Integer. `0` ⇒ not declared (FR-014 guard). Max `BUDGET_MAX.tokens`. |
| `cost` | number ≥ 0 | USD, ≤ 2 decimals. `0` ⇒ not declared. Max `BUDGET_MAX.cost`. |
| `period` | enum | `daily` \| `monthly`. Default `monthly`. |

Stored shape (single JSON blob, additive):

```json
{ "budget": { "tokens": 1000000, "cost": 0, "period": "monthly", "declaredAt": "2026-12-07T12:00:00.000Z" } }
```

Validation (`src/shared/utils/connectionBudget.js`, pure — mirrors
`src/shared/utils/keyLimits.js:validateKeyLimitsInput`):
- non-object / array ⇒ reject;
- unexpected keys ⇒ reject (never silently drop a declared limit);
- non-finite, negative, or over-max ⇒ reject with the field name;
- `tokens` non-integer ⇒ reject;
- `period` outside the enum ⇒ reject;
- both `tokens` and `cost` zero ⇒ treat as "no budget" (not an error).

Derived usage (from `usageHistory`, index `idx_uh_conn` exists):

| Field | Rules |
| --- | --- |
| `usedTokens` | `SUM(COALESCE(promptTokens,0) + COALESCE(completionTokens,0))` for `connectionId` since period start. |
| `usedCost` | `SUM(COALESCE(cost,0))` same window. |
| `periodStart` | `budgetPeriodStart(period)` — same helper as the API-key budget (`src/shared/utils/keyLimits.js:73`). |
| `resetsAt` | `nextReset(period, periodStart)` — UTC month/day boundary. |

Exhausted when `tokens > 0 && usedTokens >= tokens` **or** `cost > 0 && usedCost >= cost`.

State transitions:

```text
no budget declared            → information only, no gate (FR-014)
budget declared, under        → show %, no gate
budget declared, at/over      → gate: 402 with name + period + reset (FR-013)
period rolls over             → gate lifts automatically (no cron, FR-013)
usage read fails              → fail open: no gate, no numbers (FR-015)
```

## E5. Header Observation (RAM only, `open-sse/services/usage/rateLimitHeaderCache.js`)

Existing shape, unchanged — this feature adds its first **call sites**:

```js
{ quotas: { "x-ratelimit:requests": { limit, remaining, used, resetAt }, ... },
  recordedAt: "ISO",
  expiresAt: ms }        // internal, stripped on read
```

Rules:
- TTL 10 min, max 1000 entries, LRU-ish eviction (`while (cache.size > MAX) cache.delete(first)`).
- Keyed by `connectionId`; `null`/`undefined` connection ⇒ no-op.
- A snapshot with no recognisable header ⇒ not recorded at all (returns `null`).
- Reads past `expiresAt` delete and return `null` (staleness, FR-021).
- `ageMs = now - Date.parse(recordedAt)` is surfaced so the UI can mark a reading stale before the
  hard TTL (advisory `STALE_AFTER_MS = 2 min`).

## E6. Layered Fallback Resolution

```js
// src/sse/services/connectionQuotaStatus.js (new, app-side glue)
resolveQuotaStatus(connection) -> {
  primary: "account-quota" | "rate-limit-header" | "quota-wall" | "local-budget" | "unavailable",
  lanes: [ { origin, supported, quotas, message, resetAt, ... } ]   // 0..3 entries
}
```

Badge precedence (FR-031, most restrictive first): `quota-wall` → `rate-limit-header` →
`local-budget`. The live `account-quota` read is not part of precedence: it is resolved *before* the
lanes and, when it yields numbers, the lanes only fill `fallback`.

## E7. Envelope paging / compatibility

- `fallback.primary` — the lane that supplied `source`.
- `fallback.readings[]` — one entry per lane that had data: `{ origin, supported, quotas, message, resetAt, recordedAt, ageMs? }`.
- Omitted entirely (key absent, not `null`) when `readings` would be empty. This is what keeps
  SC-007 field-for-field on the 29 supported providers.
