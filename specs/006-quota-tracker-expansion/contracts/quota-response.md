# Contract: Quota Response (additive v1)

**Endpoint**: `GET /api/usage/[connectionId]` (existing)
**File**: `src/app/api/usage/[connectionId]/route.js`
**Status**: additive — every existing field keeps its meaning and shape.

## Success (supported)

```json
{
  "supported": true,
  "source": "account-quota",
  "updatedAt": "2026-12-07T11:20:00.000Z",
  "plan": "Pro",
  "quotas": {
    "session_5h": { "used": 12, "total": 100, "remainingPercentage": 88, "resetAt": "2026-12-07T16:00:00.000Z", "unlimited": false }
  },
  "message": null
}
```

## Rate-limit-header source

```json
{
  "supported": true,
  "source": "rate-limit-header",
  "window": "1m",
  "updatedAt": "2026-12-07T11:20:00.000Z",
  "quotas": { "requests": { "used": 40, "total": 100, "remainingPercentage": 60, "unlimited": false } },
  "message": null
}
```

## Unsupported (still HTTP 200 — an answer, not an error)

```json
{
  "supported": false,
  "source": "unavailable",
  "reason": "This provider exposes no quota endpoint readable with a stored API key",
  "errorCode": "unsupported",
  "updatedAt": "2026-12-07T11:20:00.000Z",
  "quotas": {},
  "message": "Quota not available for this provider"
}
```

## Rules

1. HTTP 200 for all three states. `supported:false` is **not** an HTTP error.
2. HTTP 401 only for credential refresh failure (unchanged). HTTP 500 only for unexpected throws (unchanged).
3. `quotas` is always an object (never null/array) — unchanged from today.
4. `supported`, `source`, `updatedAt` always present.
5. `reason` present ⇔ `supported === false`.
6. `errorCode` vocabulary (fixed): `auth`, `rate_limit`, `missing_credentials`, `network`, `unsupported`.
7. Never invent numeric quota values. A `source:"unavailable"` response MUST have empty `quotas`.
8. Secrets (tokens/keys) never appear in the payload.

## Error-code mapping (provider message → errorCode)

| Message pattern (case-insensitive) | errorCode |
|---|---|
| auth failed / expired / unauthorized / 401 / re-authorize | `auth` |
| key not available / no credential / add a key | `missing_credentials` |
| rate limit / 429 | `rate_limit` |
| network / fetch failed / timeout / ECONN | `network` |
| not implemented / no endpoint / unsupported | `unsupported` |
