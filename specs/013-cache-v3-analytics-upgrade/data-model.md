# Data Model: Cache Tab & Response Cache v3 Upgrade

**Feature**: `013-cache-v3-analytics-upgrade` | **Date**: 2026-12-08

## 1. SQLite Schema Extensions (Migration `007-response-cache-v3.js`)

### Table: `responseCache` (alter existing)
Add columns to existing `responseCache` table (created in `004-response-cache.js`):
- `bodyEncoding TEXT NOT NULL DEFAULT 'none'` — `'none'` for legacy uncompressed JSON, `'gzip'` for base64-encoded gzip payloads.
- `rawBytes INTEGER NOT NULL DEFAULT 0` — uncompressed JSON byte length (existing `bytes` column continues to represent stored disk bytes for `maxDiskBytes` eviction).
- `hitCount INTEGER NOT NULL DEFAULT 0` — number of L1/L2 hits served by this entry (displayed in Cache Inspector).

Indexes:
- `idx_responseCache_provider_model` on `responseCache(provider, model)` for fast selective invalidation and inspector filtering.

### Table: `responseCacheTelemetry` (new)
Stores hourly aggregated Response Cache telemetry so metrics persist across restarts and support period filtering (`today`, `24h`, `7d`, `30d`, `60d`, `all`):
- `hourKey TEXT PRIMARY KEY` — ISO hour bucket (`YYYY-MM-DDTHH`)
- `hits INTEGER NOT NULL DEFAULT 0`
- `l1Hits INTEGER NOT NULL DEFAULT 0`
- `l2Hits INTEGER NOT NULL DEFAULT 0`
- `misses INTEGER NOT NULL DEFAULT 0`
- `bypasses INTEGER NOT NULL DEFAULT 0`
- `singleflightJoined INTEGER NOT NULL DEFAULT 0`
- `savedPromptTokens INTEGER NOT NULL DEFAULT 0`
- `savedCompletionTokens INTEGER NOT NULL DEFAULT 0`
- `savedCost REAL NOT NULL DEFAULT 0`
- `updatedAt INTEGER NOT NULL`

## 2. Runtime Policy Extensions (`responseCacheConfig.js` & `settings`)

| Setting Key | Policy Key | Type | Default | Description |
|---|---|---|---|---|
| `responseCacheScope` | `cacheScope` | `"per-identity" \| "per-model"` | `"per-identity"` | Isolation scope for cache key generation |
| `responseCacheCompressL2` | `compressL2` | `boolean` | `true` | Enable gzip compression for L2 SQLite body |

## 3. Derived Analytics Fields (`usageRepo.js` / `CacheTab.js`)

In `/api/usage/stats`:
- Add `totalPromptCacheSavings` (number, USD) at top level.
- Add `promptCacheSavings` (number, USD) to each item in `byProvider`, `byModel`, `byAccount`, `byApiKey`, `byEndpoint`, `byCombo`.
