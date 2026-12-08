# Contract: Connection Budget

**Surfaces**: `PUT /api/providers/[id]` (write), `GET /api/usage/[connectionId]` (read),
`/v1/*` request path (enforcement), `POST /api/providers/[id]/test` (never enforced).

## 1. Storage

The budget is an operator-authored JSON object stored on the connection:

```text
providerConnections.data.providerSpecificData.budget = {
  tokens: number,     // >= 0 integer, 0 = not declared
  cost: number,       // >= 0, USD, 0 = not declared
  period: "daily" | "monthly",
  declaredAt: ISO string
}
```

It is additive: a connection without `providerSpecificData.budget` behaves exactly as today.

## 2. Write path — `PUT /api/providers/[id]`

Request body (unchanged endpoint, new accepted field):

```json
{
  "providerSpecificData": {
    "budget": { "tokens": 1000000, "cost": 0, "period": "monthly" }
  }
}
```

Rules:
1. A `budget` object sent inside `providerSpecificData` MUST be validated before persisting.
2. Invalid input is **rejected** with HTTP 400 and `{ "error": "<field>: <reason>" }` — never silently
   repaired or dropped (the same posture as `validateKeyLimitsInput`).
3. `budget: null` or `budget: {}` removes the declared budget (both fields zero ⇒ no budget).
4. `declaredAt` is set server-side on every accepted write; a client-supplied `declaredAt` is ignored.
5. Response is the existing `toProviderConnectionResponse(updated)` — the budget is returned as part of
   `providerSpecificData`, so the UI can re-render without a second fetch.
6. A connection whose provider has a live quota lane is unaffected: writing a budget never changes any
   `account-quota` behaviour.

Validation matrix (exhaustive — implemented in `src/shared/utils/connectionBudget.js`):

| Input | Result |
| --- | --- |
| `{ tokens: 1000000, period: "monthly" }` | accept |
| `{ cost: 25.5 }` | accept, period defaults to `monthly` |
| `{ tokens: 0, cost: 0 }` | accept, treated as "no budget" |
| `{}` / `null` | accept, removes the budget |
| `{ tokens: -1 }` | 400 `tokens: must be a non-negative number` |
| `{ tokens: 1.5 }` | 400 `tokens: must be an integer` |
| `{ tokens: "1000" }` | 400 `tokens: must be a non-negative number` |
| `{ tokens: 1e12 }` | 400 `tokens: must be at most <BUDGET_MAX.tokens>` |
| `{ period: "weekly" }` | 400 `period: must be one of daily, monthly` |
| `{ extra: 1 }` | 400 `unexpected field(s) extra` |
| `[1,2]` | 400 `budget must be an object { tokens, cost, period }` |

Limits (`src/shared/constants/connectionBudget.js`):

```text
BUDGET_MAX = { tokens: 2_000_000_000, cost: 100_000 }
BUDGET_PERIODS = ["daily", "monthly"]
```

## 3. Read path — `GET /api/usage/[connectionId]`

When a budget is declared, the response carries a `local-budget` reading (see
`contracts/quota-response-v2.md`) with buckets:

| Bucket name | Present when | `used` | `total` | `resetAt` |
| --- | --- | --- | --- | --- |
| `budget_tokens` | `tokens > 0` | sum of `promptTokens + completionTokens` since `periodStart` | declared `tokens` | next period boundary |
| `budget_cost` | `cost > 0` | sum of `cost` since `periodStart` | declared `cost` | next period boundary |

No budget declared ⇒ no `budget_*` bucket and no `local-budget` reading (FR-014). Observed usage alone
is NOT turned into a quota bucket — it has no denominator.

## 4. Enforcement — `/v1/*` request path

Enforcement happens during connection selection, before the upstream call, in the same place as the
existing model-lock filter (`src/sse/services/auth.js:getProviderCredentials`).

1. For each candidate connection, if a budget is declared and its current-period usage is at/over the
   declared amount, the connection is filtered out of the candidate set.
2. If **all** candidate connections for the provider are over budget, the request fails with:
   - HTTP `402`
   - message `Budget exceeded for connection "<name>" (<used>/<total> <unit> per <period>, resets at <ISO>).`
   - header `Retry-After` = seconds until reset (integer, ≥ 1)
3. Fail-open (FR-015): if reading the budget row or the usage aggregate throws, the connection is
   kept and no gate applies. A malformed budget object is treated as "no budget".
4. Period rollover needs no cron: `periodStart` is recomputed per request, so the gate lifts on the
   first request after the boundary (FR-013).
5. Enforcement never runs for `/api/providers/[id]/test`, `/api/providers/validate` or the dashboard
   quota page — those must be able to observe an exhausted connection.

Usage read cost: one indexed aggregate per provider per request, cached in-process for 5 s
(`connectionBudget.js`), same TTL as the API-key budget cache (`src/sse/services/keyLimits.js`).

## 5. Non-goals

- No per-model budget (a budget is per connection).
- No automatic budget discovery from provider limits.
- No billing, invoicing or multi-tenant accounting.
- No retroactive enforcement: usage recorded before a budget was declared counts, because
  `periodStart` is a calendar boundary, not `declaredAt`. This is deliberate — a budget declared
  mid-period must reflect what the connection already forwarded, otherwise it can be used to bypass
  an operator's intent for the rest of the period.
