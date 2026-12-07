# Data Model — Quota Tracker Expansion

**Date**: 2026-12-07

## Entities

### QuotaSource (enum)
| Value | Meaning | Digits ORIGIN |
|-------|---------|---------------|
| `account-quota` | Live account quota/balance read from a provider endpoint using the operator's stored credential | `getUsageForProvider()` handler |
| `rate-limit-header` | Bounded rate-limit window read from the most recent real request's response headers, cached per connection | in-memory `rateLimitHeaderCache` |
| `unavailable` | No readable quota source for this connection (no endpoint, admin key required, web-only) | source matrix resolver |

Invariants: exactly ONE source per (provider, connection). `unavailable` MUST carry `reason`.

### QuotaEnvelope (additive wrapper over legacy shape)

Existing (must keep): `{ plan?: string, quotas: { [name]: QuotaItem }, message?: string, raw?: any }`.

Added fields:

| Field | Type | Notes |
|-------|------|-------|
| `supported` | boolean | false ⇔ source === `unavailable` |
| `source` | `"account-quota"` \| `"rate-limit-header"` \| `"unavailable"` | always present |
| `reason` | string? | present only when `supported=false` |
| `errorCode` | string? | existing vocabulary: auth, rate_limit, missing_credentials, network, unsupported |
| `window` | string? | e.g. `"1m"`, `"5h"`, `"7d"` — bound of the header-derived window |
| `updatedAt` | string (ISO) | when the data was captured (header) or fetched (quota) |

Legacy client cache entries (localStorage `quotaCacheData`) lack `source`; read-time default is `account-quota`.

### QuotaItem (unchanged legacy shape; documented for completeness)
`{ used: number, total: number|0, remainingPercentage: number, remaining?: number, resetAt?: ISO string|null, unlimited?: boolean, isCreditBalance?: boolean, currency?: string, unit?: string }`

### Connection (existing; one new derived view field)
Existing stored fields unchanged. Derived on the client route: `usageSource` (same enum) so the UI can render the badge without a second request.

### Provider (existing registry entry; one new optional feature flag)
`features.usage` (existing), `features.usageApikey` (existing), **NEW** `features.usageRateLimit` (boolean) — declares that this provider's only real quota signal is rate-limit headers. Registry-driven (constitution §6).

### RateLimitSnapshot (new, in-memory only, not persisted)
| Field | Type | Notes |
|-------|------|-------|
| connectionId | string | key prefix |
| provider | string | sanity check |
| windows | `{ [windowKey]: { limit: number, remaining: number, resetAt: ISO|null } }` | parsed from headers |
| capturedAt | number (epoch ms) | TTL 10 min |
| max entries | 1000 | evict oldest |

No DB migration. No persisted secrets: headers only carry rate-limit numbers.

## State Transitions

```
provider connection
   │
   ├── features.usage && handler exists ──────────► account-quota  (live fetch)
   ├── features.usageRateLimit ──(has snapshot)───► rate-limit-header
   │                            └──(no snapshot)──► unavailable (reason: "no request seen yet")
   └── otherwise ─────────────────────────────────► unavailable (reason: no public endpoint | admin key required | web only)
```

Failure mid-fetch on `account-quota` → response `supported:true` is NOT flipped; instead `message` + `errorCode` set (existing behaviour preserved) OR `supported:false, source:"unavailable", reason:<error>` when the handler cannot read at all. Selection rule recorded in contracts.
