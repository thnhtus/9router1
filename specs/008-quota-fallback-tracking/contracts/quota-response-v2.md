# Contract: Quota Response v2 (additive over v1)

**Endpoint**: `GET /api/usage/[connectionId]` (unchanged path, unchanged method)
**File**: `src/app/api/usage/[connectionId]/route.js`
**Parent contract**: `specs/006-quota-tracker-expansion/contracts/quota-response.md` — every rule there
still holds. This document only adds one optional field and one new vocabulary.

## What changes

1. `source` gains two values: `quota-wall` and `local-budget` (in addition to `account-quota`,
   `rate-limit-header`, `unavailable`).
2. A new **optional** top-level `fallback` object appears when at least one fallback lane has data.
   It is **absent** (key not present), not `null`, when no lane has data.
3. Everything else — status codes, `supported`, `reason`, `errorCode`, `plan`, `quotas`, `message`,
   `updatedAt` — keeps v1 semantics exactly.

## Rules (all normative)

1. HTTP 200 for every state, including all fallback states. A quota answer is never an error response.
2. `reason` present ⇔ `supported === false`. Unchanged. A wall/header/budget lane that produced a
   reading sets `supported: true`.
3. `errorCode` stays inside `{auth, rate_limit, missing_credentials, network, unsupported}`. A wall
   classified `auth` MUST use `errorCode: "auth"`, never `unsupported`.
4. No number may be invented: a missing `total` stays `null`; a wall with no named allowance has no
   limit; a budget that was never declared has no total (FR-006, FR-014).
5. `fallback` is omitted when empty. When present:
   - `fallback.primary` ∈ the five `source` values, and equals the top-level `source`.
   - `fallback.readings[]` has 1..3 entries, each `{ origin, supported, quotas, message, resetAt }`,
     `origin` ∈ `{quota-wall, rate-limit-header, local-budget}`.
   - No credential, key, token, cookie or header value appears anywhere in `fallback`.
6. `fallback` MUST NOT change any v1 field. A consumer that ignores `fallback` behaves exactly as before.
7. The endpoint MUST NOT issue an upstream request for any fallback lane. Only the existing
   `account-quota` branch may call upstream, and only for connections eligible today.

## Example: account-quota (28 of 29 providers, unchanged)

```json
{
  "supported": true,
  "source": "account-quota",
  "updatedAt": "2026-12-07T11:20:00.000Z",
  "plan": "Pro",
  "quotas": {
    "session_5h": { "used": 12, "total": 100, "remaining": 88, "remainingPercentage": 88, "resetAt": "2026-12-07T16:00:00.000Z", "unlimited": false }
  },
  "message": null
}
```

No `fallback` key here unless a budget was declared — if one was, only `local-budget` appears:

```json
{
  "supported": true,
  "source": "account-quota",
  "updatedAt": "2026-12-07T11:20:00.000Z",
  "plan": "Pro",
  "quotas": { "session_5h": { "used": 12, "total": 100, "remaining": 88, "remainingPercentage": 88, "resetAt": "2026-12-07T16:00:00.000Z", "unlimited": false } },
  "message": null,
  "fallback": {
    "primary": "local-budget",
    "readings": [
      { "origin": "local-budget", "supported": true, "resetAt": "2027-01-01T00:00:00.000Z",
        "quotas": { "budget_tokens": { "used": 240000, "total": 1000000, "remaining": 760000, "remainingPercentage": 76, "resetAt": "2027-01-01T00:00:00.000Z", "unlimited": false } },
        "message": "Declared monthly budget" }
    ]
  }
}
```

## Example: wall only (P1 — the case that used to say "not available")

```json
{
  "supported": true,
  "source": "quota-wall",
  "updatedAt": "2026-12-07T11:20:05.000Z",
  "quotas": {
    "wall_daily_requests": { "used": 60, "total": 60, "remaining": 0, "remainingPercentage": 0, "resetAt": "2026-12-08T00:00:00.000Z", "unlimited": false }
  },
  "message": "Daily limit of 60 free-model requests (resets 2026-12-08T00:00:00.000Z)",
  "fallback": {
    "primary": "quota-wall",
    "readings": [
      { "origin": "quota-wall", "supported": true, "resetAt": "2026-12-08T00:00:00.000Z",
        "quotas": { "wall_daily_requests": { "used": 60, "total": 60, "remaining": 0, "remainingPercentage": 0, "resetAt": "2026-12-08T00:00:00.000Z", "unlimited": false } },
        "message": "Daily limit of 60 free-model requests" }
    ]
  }
}
```

A wall that names a limit but **no** reset instant:

```json
{
  "supported": true,
  "source": "quota-wall",
  "updatedAt": "2026-12-07T11:20:05.000Z",
  "quotas": { "wall_tokens": { "used": 25000, "total": 25000, "remaining": 0, "remainingPercentage": 0, "resetAt": null, "unlimited": false } },
  "message": "Over the free limit of 25,000 tokens (reset time unknown)",
  "fallback": { "primary": "quota-wall", "readings": [ { "origin": "quota-wall", "supported": true, "resetAt": null, "quotas": { "wall_tokens": { "used": 25000, "total": 25000, "remaining": 0, "remainingPercentage": 0, "resetAt": null, "unlimited": false } }, "message": "Over the free limit of 25,000 tokens" } ] }
}
```

## Example: header reading with age

```json
{
  "supported": true,
  "source": "rate-limit-header",
  "window": "1m",
  "updatedAt": "2026-12-07T11:20:00.000Z",
  "quotas": {
    "requests": { "used": 30, "total": 14400, "remaining": 14370, "remainingPercentage": 100, "resetAt": "2026-12-07T11:22:59.560Z", "unlimited": false }
  },
  "message": "From the last upstream response, 95s ago",
  "fallback": {
    "primary": "rate-limit-header",
    "readings": [
      { "origin": "rate-limit-header", "supported": true, "resetAt": "2026-12-07T11:22:59.560Z",
        "recordedAt": "2026-12-07T11:18:25.000Z", "ageMs": 95000,
        "quotas": { "requests": { "used": 30, "total": 14400, "remaining": 14370, "remainingPercentage": 100, "resetAt": "2026-12-07T11:22:59.560Z", "unlimited": false } },
        "message": "From the last upstream response, 95s ago" }
    ]
  }
}
```

## Example: nothing to show (still honest, still 200)

```json
{
  "supported": false,
  "source": "unavailable",
  "updatedAt": "2026-12-07T11:20:00.000Z",
  "reason": "web_only",
  "errorCode": "unsupported",
  "plan": null,
  "quotas": {},
  "message": "Quota for this provider lives only in its web dashboard (no API read)."
}
```

## Conformance checks (executable)

- `tests/unit/quota-response-envelope.test.js` — v1 rule set still green.
- `tests/unit/quota-fallback-layering.test.js` — new: lane precedence, `fallback` omission, no invented
  totals, `reason ⇔ supported` invariant across all five sources.
- `scripts/quota-coverage-check.mjs --base http://127.0.0.1:20128` — fills the "which providers render
  what" table against the live instance.
