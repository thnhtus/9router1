# Data Model: Quota Source Expansion (009)

**No new tables. No new columns. No migrations.** (Constitution platform/db rule; also plan.md
Complexity note.) Everything additive lives in JSON the app already writes or in RAM.

## 1. Capability declarations (engine side — registry source files)

Additive flags on existing provider registry entries. The index
(`open-sse/providers/registry/index.js` / `src/shared/constants/providers.js`) is the read side and
needs no change for these flags to be honoured.

| Field | Type | Where | Meaning |
|---|---|---|---|
| `features.usage` | `boolean` (existing) | e.g. `deepinfra`, `siliconflow` | account-quota handler exists → `USAGE_SUPPORTED_PROVIDERS` |
| `features.usageApikey` | `boolean` (existing) | same | normal inference key may read the usage endpoint → `USAGE_APIKEY_PROVIDERS` |
| `features.usageAdminKey` | `boolean` (existing, **currently unused as a gate**) | `openai`, `anthropic`, `xai`, `aihubmix` | provider supports the privileged/admin-key quota lane (FR-004) |
| `transport.usage` | `string` (existing) | new values on `deepinfra`, `siliconflow` | canonical account-quota endpoint |
| `transport.usageAdmin` | `string` (new) | `openai`, `anthropic`, `xai`, `aihubmix` | admin/management endpoint (only when it differs from `transport.usage`) |
| `transport.usageSource` | `string` (existing) | new values | `"deepinfra"` / `"siliconflow"` — which service impl handles the read |

Changed providers this feature touches: `deepinfra`, `siliconflow`, `openai`, `anthropic`, `xai`,
`aihubmix`. The other 131 entries are untouched (no drift: adding flags to 6 source files only).

## 2. `providerSpecificData` (per-connection JSON blob — write-only credential)

| Key | Type | Required | Set by | Read by |
|---|---|---|---|---|
| `quotaAdminKey` | `string` | lane is off without it | `PUT /api/providers/[id]` (validated) | `src/app/api/usage/[connectionId]/route.js` + `adminKey.js` |
| `quotaAdminOrgId` | `string` | optional (OpenAI org scope) | same | `adminKey.js` |
| `quotaAdminTeamId` | `string` | required for `xai` | same | `adminKey.js` |

Rules (enforced in `src/app/api/providers/[id]/route.js` + `src/shared/utils/quotaAdminCredential.js`):

- accepted keys are whitelisted per provider in `quotaAdminCredential.js`; unknown keys → 400.
- **never** returned by any read path: `sanitizeProviderConnection()` strips
  `quotaAdminKey`/`quotaAdminOrgId`/`quotaAdminTeamId` and substitutes
  `{ hasQuotaAdminKey: true|false, quotaAdminConfigured: true|false }`.
- never logged, never interpolated into an error string, never stored in `lastError`.
- value written to `providerConnections` as JSON (existing `JSON.stringify(providerSpecificData)`
  path) — no schema change.

No `apiKey`-format validation applies (spec: not an LLM provider key; e.g. dashboard-scoped keys).

## 3. Quota envelope (existing contract, additive fields)

Source of truth: `contracts/quota-fallback-api.md` §quota envelope (008) — this feature only adds
two optional fields; `supported`, `source`, `reason`, `errorCode`, `updatedAt`, `quotas`, `planName`
keep their existing meaning (no drift for the 29 resolved providers).

| Field | Type | Added | When present |
|---|---|---|---|
| `reasonCategory` | `"resolved" \| "auth_failed" \| "endpoint_unreachable" \| "admin_required" \| "no_public_endpoint" \| "web_only"` | 009 | always (every response) |
| `stale` | `true` | 009 | failed live read **and** a snapshot exists (stale ceiling 15 min) |
| `staleSince` | `number` (ms epoch) | 009 | with `stale` — `updatedAt` of the cached good read |

`errorCode` remains the machine field for the *failure mode* (`TOKEN_EXPIRED`/`NETWORK_ERROR`);
`reasonCategory` is the *taxonomy* used for display and grouping. When a read succeeds both are
absent (`errorCode`) and `reasonCategory === "resolved"`.

**Envelope examples** (contract test fixtures live in the tests of the same names):

```jsonc
// account-quota, success (new provider, e.g. siliconflow)
{ "supported": true, "source": "account-quota",
  "quotas": { "limit": 10.0, "used": 3.25, "remaining": 6.75, "usedPercent": 32.5 },
  "planName": null, "reasonCategory": "resolved", "updatedAt": 1796800000000 }

// admin lane not configured (FR-008: no upstream call at all)
{ "supported": false, "source": "unavailable",
  "reasonCategory": "admin_required",
  "reason": "Admin API key required to read quota.", "updatedAt": 1796800000000 }

// live read failed, stale cache available (FR-005)
{ "supported": true, "source": "account-quota",
  "quotas": { "used": 2, "total": 10 },
  "reasonCategory": "endpoint_unreachable", "errorCode": "NETWORK_ERROR",
  "reason": "Quota request failed upstream. Showing last successful reading.",
  "stale": true, "staleSince": 1796796000000, "updatedAt": 1796800000000 }
```

## 4. `GET /api/usage/coverage` response (new)

```jsonc
{
  "updatedAt": 1796800000000,
  "totals": { "resolved": 29, "auth_failed": 4, "endpoint_unreachable": 1,
              "admin_required": 4, "no_public_endpoint": 95, "web_only": 4 },
  "byProvider": {
    "deepinfra": { "total": 1, "byCategory": { "resolved": 1 } },
    "openai":    { "total": 2, "byCategory": { "admin_required": 2 } }
  },
  "reasonCategories": [ "resolved", "auth_failed", "endpoint_unreachable",
                        "admin_required", "no_public_endpoint", "web_only" ]
}
```

Invariants (asserted by `quota-coverage-summary.test.js`):
- `sum(totals) === sum(byProvider[*].total) === active connection count`;
- every `byCategory` value sums to that provider's `total`;
- `totals.resolved + ... + totals.web_only` is exhaustive (no uncategorised bucket).

## 5. RAM-only snapshot cache (`src/sse/services/quotaSnapshotCache.js`)

| Field | Type | Notes |
|---|---|---|
| `key` | `connectionId` | Map key |
| `quotas` | object | last **successful** normalized `quotas` |
| `planName` | `string \| null` | |
| `updatedAt` | number ms | when the good read happened |
| `_at` | number ms | insert time, for TTL eviction |

TTL 15 min, max 500 entries (FIFO eviction), never persisted, never read across processes. Only
written by the route on a successful read; only read when the live read failed.

## 6. Reason taxonomy derivation (single place: `quotaSources.js`)

```
normalizeQuotaEnvelope(raw):
  supported = !!raw?.supported
  category  = reasonCategoryFor({ supported, errorCode: raw?.errorCode,
                                  reason: raw?.reason, capability: raw?.reason,
                                  hasAdminKey })
  ... existing normalization (including zero-safe hasUsage fix) ...
```

`reasonCategoryFor` is pure and unit-tested (`quota-reason-category.test.js`); the dashboard never
re-derives categories from strings.
