# Data Model — Quota Fallback Accuracy

**Feature**: 033-quota-fallback-accuracy | **Date**: 2026-12-16

## Usage record (`usageHistory` row)

Existing columns used by this feature:

| Field | Type | Notes |
|---|---|---|
| `timestamp` | ISO UTC string | compared `>=` UTC period start |
| `connectionId` | string | attribution to one connection |
| `provider`, `model` | string | used by pricing lookup / free-model detection |
| `status` | string | successful: NULL, `ok`, `success`; excluded: `FAILED *`, `PENDING` |
| `promptTokens`, `completionTokens` | int | summed for successful rows |
| `cost` | real | USD; 0 for free and for unknown pricing (see `meta.costKnown`) |
| `meta` | JSON | existing metadata bag; additive key `costKnown?: boolean` |

**Validation / rules**
- Success predicate (`isSuccessful`): `status IS NULL OR (UPPER(status) NOT LIKE '%FAIL%' AND UPPER(status) NOT LIKE '%ERROR%' AND UPPER(status) NOT LIKE '%PENDING%')`.
- `costKnown` written on new rows by `calculateCost`: `true` when `getPricingForModel(provider, model)` returned a pricing object (including `ZERO_PRICING` for free namespaces/models), `false` when null/error.
- Legacy rows without `meta.costKnown`: treat as known when `cost > 0` or model matches `isFreeModel`; otherwise unknown ("unknown", not "$0").

## Connection usage window aggregate

Produced per connection for `daily`, `weekly`, `monthly`:

| Field | Type | Notes |
|---|---|---|
| `period` | `'daily' \| 'weekly' \| 'monthly'` | window name |
| `periodStart` | ISO UTC string | UTC start from `connectionBudgetPeriodStart` |
| `resetsAt` | ISO UTC string | next UTC boundary from `connectionBudgetNextReset` |
| `requests` | int | count of successful rows only |
| `tokens` | int | sum prompt+completion over successful rows |
| `cost` | number | sum of cost over successful rows |
| `costKnown` | boolean | true if at least one successful row has known pricing; false when every successful row is unknown-priced |

## Forwarded-usage bucket (quota envelope / fallback reading)

Existing spec 008 reading shape, extended:

```
reading = {
  origin: "local-usage",
  supported: true,
  usedOnly: true,
  period: "monthly",
  periodStart: "<ISO>",
  costKnown: boolean,
  message: "Monthly (UTC, resets 00:00 UTC): N tokens, M requests — no provider allowance is readable",
  quotas: {
    forwarded_tokens_daily:   { label: "Daily (UTC) tokens forwarded",   used, total:null, unit:"tokens",   usedOnly:true, window:"daily" },
    forwarded_requests_daily: { label: "Daily (UTC) requests forwarded", used, total:null, unit:"requests", usedOnly:true, window:"daily" },
    ...
  }
}
```

Rules:
- `requests` buckets carry success-only count; `tokens` from successful rows.
- Labels state UTC + boundary (D-002); no invented `total` / `remaining` / percentage.
- Cost: when `costKnown` is false, cost must not be rendered as `$0` — either omit the cost figure or show "unknown"; when true and > 0 it may appear in the message (existing behaviour).
- For declared cost budget (`budgetReading`): when `costKnown` false, the cost bucket is omitted/unknown instead of `$0.00 / $<budget>`; token budget unchanged.

## Wall observation

`parseWall(connection)` output before/after:

| Field | Notes |
|---|---|
| `kind` | one of `allowance`, `throttle`, `payment`; `auth` is never rendered as quota wall; non-quota messages yield `null` wall |
| `limit`, `unit`, `window` | parsed allowance when present (never invented) |
| `resetAtMs` | message-named reset, then persisted cooldown, then active model lock; never invented |
| `summary` | original lastError text |

Classification precedence (D-004): content-based auth wording → AUTH (not shown); content-based quota/allowance/credit/limit wording → ALLOWANCE/PAYMENT (even behind 402/403); 429/rate-limit wording → THROTTLE; non-quota model/resource errors (model not found, not activated, unknown model, not supported, does not exist, invalid request) → no wall; unrecognised text without throttle signal → no wall.

## Parsed quota row (UI normalisation)

`parseQuotaData(provider, data)` rows gain/stabilise:

| Field | Notes |
|---|---|
| `key` | bucket key from the envelope (`forwarded_tokens_daily`, `budget_tokens`, …) preserved on default/generic branch |
| `name`, `used`, `total`, `unit`, `resetAt`, `usedOnly` | unchanged |

Merge rule (`mergeFallbackUsageRows(parsedQuotas, fallbackReadings, envelope)`):
- Iterate fallback readings with `usedOnly === true`; append bucket only when no existing parsed row has the same `key` nor same display `name`; a bucket already in the envelope (same key) is skipped once.
- Result: exactly one row per distinct bucket key.

## State transitions

None new (no persisted state machine). `usageHistory` rows remain append-only; wall status is derived per read.
