# Data Model: Cache v2 Upgrade (Gói A + Gói B)

**Feature**: `005-cache-v2-upgrade` | **Date**: 2026-12-07 | **Spec**: [spec.md](./spec.md)

## 1. SQLite Schema (`src/lib/db/migrations/004-response-cache.js`)

```sql
CREATE TABLE IF NOT EXISTS responseCache (
  key TEXT PRIMARY KEY,
  tenantId TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  sourceFormat TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  status INTEGER NOT NULL DEFAULT 200,
  headers TEXT NOT NULL DEFAULT '{}',
  usage TEXT DEFAULT NULL,
  savedCost REAL NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL,
  expiresAt INTEGER NOT NULL,
  lastAccessedAt INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_responseCache_expiresAt ON responseCache(expiresAt);
CREATE INDEX IF NOT EXISTS idx_responseCache_lastAccessedAt ON responseCache(lastAccessedAt);
```

### Field Notes
- `key`: 64-char SHA-256 hex digest of `{ v: 2, provider, model, sourceFormat, identity, body }`.
- `tenantId`: Non-secret identity (`connectionId` / `apiKeyId` / `"cred:<sha256_16>"` / `"anon"`). Never stores raw secrets.
- `body`: Serialized JSON response body (also used to synthesize SSE chunks on `stream: true` replay).
- `usage`: Optional JSON `{ prompt_tokens, completion_tokens }` from the original upstream miss.
- `savedCost`: Calculated dollar cost of the original upstream miss (`REAL`), added to `stats.savedCost` on each hit.
- `lastAccessedAt`: Updated on L2 hit for LRU disk eviction when total `SUM(bytes)` exceeds `maxDiskBytes`.

## 2. In-Memory Entities (`open-sse/services/responseCache.js`)

### 2.1 `ResponseCacheEntryV2` (L1 RAM `Map` value)
| Field | Type | Description |
|-------|------|-------------|
| `body` | `object` | Parsed JSON response body |
| `status` | `number` | HTTP status (`200..299`) |
| `headers` | `object` | Safe response headers (`content-type`) |
| `usage` | `object \| null` | `{ prompt_tokens, completion_tokens }` from original response |
| `savedCost` | `number` | Dollar cost of original response |
| `bytes` | `number` | UTF-8 byte length of serialized body |
| `createdAt` | `number` | Epoch ms when stored |
| `expiresAt` | `number` | Epoch ms when entry expires |
| `layer` | `"l1" \| "l2"` | Source layer returned on lookup |

### 2.2 `ResponseCachePolicyV2` (`open-sse/config/responseCacheConfig.js`)
| Setting / Env Key | Type | Default | Range / Clamp |
|-------------------|------|---------|---------------|
| `responseCacheEnabled` / `RESPONSE_CACHE_ENABLED` | `boolean` | `false` | `true \| false` |
| `responseCacheTtlMs` / `RESPONSE_CACHE_TTL_MS` | `number` | `300000` (5m) | `[1000, 86400000]` |
| `responseCacheMaxEntries` / `RESPONSE_CACHE_MAX_ENTRIES` | `number` | `200` | `[1, 10000]` |
| `responseCacheMaxBodyBytes` / `RESPONSE_CACHE_MAX_BODY_BYTES` | `number` | `2097152` (2 MiB) | `[1024, 52428800]` |
| `responseCacheStreamEnabled` / `RESPONSE_CACHE_STREAM_ENABLED` | `boolean` | `true` | `true \| false` |
| `responseCacheSingleflightEnabled` / `RESPONSE_CACHE_SINGLEFLIGHT_ENABLED` | `boolean` | `true` | `true \| false` |
| `responseCacheL2Enabled` / `RESPONSE_CACHE_L2_ENABLED` | `boolean` | `true` | `true \| false` |
| `responseCacheMaxDiskBytes` / `RESPONSE_CACHE_MAX_DISK_BYTES` | `number` | `52428800` (50 MiB) | `[1048576, 536870912]` |
| `responseCacheIgnoreFields` / `RESPONSE_CACHE_IGNORE_FIELDS` | `string[]` | `["user", "metadata", "prompt_cache_key"]` | Comma-separated or JSON array |

### 2.3 `ResponseCacheStatsV2` (`getResponseCacheStats()`)
```json
{
  "hits": 0,
  "l1Hits": 0,
  "l2Hits": 0,
  "misses": 0,
  "bypasses": 0,
  "evictions": 0,
  "singleflightJoined": 0,
  "size": 0,
  "totalBytes": 0,
  "l2Size": 0,
  "l2Bytes": 0,
  "hitRate": 0,
  "savedPromptTokens": 0,
  "savedCompletionTokens": 0,
  "savedCost": 0,
  "enabled": false,
  "ttlMs": 300000,
  "maxEntries": 200,
  "maxBodyBytes": 2097152,
  "streamEnabled": true,
  "singleflightEnabled": true,
  "l2Enabled": true,
  "maxDiskBytes": 52428800,
  "ignoreFields": ["user", "metadata", "prompt_cache_key"]
}
```

## 3. Gói A Session State Entities

### 3.1 `ContextBudgetEpochState` (`open-sse/services/contextBudget.js`)
Bounded LRU Map (`MAX_SESSIONS = 1000`, `TTL_MS = 3600000`):
- Key: `sessionId` (string)
- Value: `{ watermarkToolCount: number, watermarkMsgCount: number, lastFoldedTokens: number, epoch: number, updatedAt: number }`

### 3.2 `CavemanSessionLock` (`open-sse/handlers/chatCore.js`)
Bounded LRU Map (`MAX_SESSIONS = 2000`, `TTL_MS = 3600000`):
- Key: `sessionSeed` (string)
- Value: `{ active: boolean, level: string, updatedAt: number }`
