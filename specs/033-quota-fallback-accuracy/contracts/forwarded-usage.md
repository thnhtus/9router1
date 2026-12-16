# Contract — Forwarded Usage (fallback reading)

Extends `specs/008-quota-fallback-tracking/contracts/quota-response-v2.md` for providers with no readable account quota.

## `GET /api/usage/[connectionId]` (fallback-only connections)

Envelope fields remain as in spec 008: `supported`, `source`, `updatedAt`, `window`, `plan`, `quotas`, `message`, optional `fallback { primary, readings[] }`. Additive changes only.

### Forwarded usage reading (`origin: "local-usage"`, `usedOnly: true`)

| Field | Type | Requirement |
|---|---|---|
| `origin` | `"local-usage"` | unchanged |
| `supported` | `true` | unchanged |
| `usedOnly` | `true` | unchanged |
| `period` | `daily/weekly/monthly` | widest available window for summary line |
| `periodStart` | ISO UTC | start of the widest window |
| `costKnown` | boolean (additive) | `false` when no successful row has known pricing; `true` otherwise |
| `message` | string | includes window + explicit UTC boundary (e.g. "daily resets 00:00 UTC") |
| `quotas` | map | keys `forwarded_tokens_<window>`, `forwarded_requests_<window>` |

Bucket requirements:
- `label` names the window and UTC boundary: `"Daily (UTC) tokens forwarded"` etc.
- `used`: for `*_requests_*` = number of successful rows only (NULL/ok/success statuses; FAILED*/PENDING excluded). For `*_tokens_*` = sum of prompt+completion over successful rows.
- `total: null`, `remaining: null`, `remainingPercentage: null` — never invented.
- `unit`: `"tokens"` | `"requests"`; `usedOnly: true`; `window: daily|weekly|monthly`.
- Buckets with zero value are omitted (existing behaviour).

### Cost

- When `costKnown === false`, the response/UI MUST NOT present cost as `$0`. Cost is omitted from the message; any declared cost budget reading is omitted or shown as unknown.
- When `costKnown === true` and cost > 0, the message may include `$x.xxxx` as today.
- `budget_cost` bucket (`origin: "local-budget"`): only emitted when `costKnown` is true; otherwise `budgetReading` omits the cost bucket and the unknown state is visible.
- `budget_tokens` unchanged.

### Non-regression

- Account-quota providers (`antigravity`, `codex`, `commandcode`, `github`, `openrouter`) and `rate-limit-header` provider (`plugsky`) responses keep existing fields/shape (spec 008 FR-032).
- `supported: false` + `reason` contract unchanged for `unavailable` envelopes.
- No extra upstream request may be issued while serving this endpoint.

## UI merge contract (`ProviderLimits`)

- `parseQuotaData(provider, data)` rows on the default/generic branch MUST carry `key` = envelope bucket key.
- `mergeFallbackUsageRows(parsedQuotas, fallbackReadings, envelope)` appends `usedOnly` buckets from `fallback.readings` only when no parsed row has the same `key` or same display `name`; the result contains exactly one row per distinct bucket.
- Badge/row count uses the merged list length (6 buckets → 6 rows, "6 quotas").
- Used-only rows keep no percentage pill and no meter; labels/values come from the merged bucket.
