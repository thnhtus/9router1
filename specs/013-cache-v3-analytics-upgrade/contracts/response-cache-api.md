# API Contracts: Cache Tab & Response Cache v3

**Feature**: `013-cache-v3-analytics-upgrade` | **Date**: 2026-12-08

## 1. `GET /api/response-cache?period=<period>`

- **Query**: `period` optional (`today` | `24h` | `7d` | `30d` | `60d` | `all`, default `all` for backward compatibility).
- **Response `200`**:
  Existing fields (`enabled`, `ttlMs`, `maxEntries`, `maxBodyBytes`, `maxDiskBytes`, `streamEnabled`, `singleflightEnabled`, `l2Enabled`, `ignoreFields`, `hits`, `l1Hits`, `l2Hits`, `misses`, `bypasses`, `evictions`, `singleflightJoined`, `hitRate`, `size`, `totalBytes`, `l2Size`, `l2Bytes`, `savedPromptTokens`, `savedCompletionTokens`, `savedCost`) plus:
  - `cacheScope`: `"per-identity" | "per-model"`
  - `compressL2`: `boolean`
  - `l2RawBytes`: `number` (uncompressed bytes in L2, for compression ratio display)
  - `period`: `string`

## 2. `PATCH /api/response-cache`

Accepts existing fields plus:
- `cacheScope`: `"per-identity" | "per-model"` (validated enum, `400` on invalid value)
- `compressL2`: `boolean` (`400` if not boolean)

## 3. `GET /api/response-cache/entries`

Lists active (non-expired) cached entries metadata without exposing sensitive credentials or full response bodies:
- **Query**: `q` (search model/provider/key prefix), `provider`, `model`, `layer` (`all` | `l1` | `l2`), `limit` (default `50`, max `200`), `offset` (default `0`).
- **Response `200`**:
  ```json
  {
    "entries": [
      {
        "key": "a1b2c3d4...",
        "provider": "openai",
        "model": "gpt-4o",
        "sourceFormat": "openai",
        "layer": "l1",
        "bytes": 1240,
        "rawBytes": 3420,
        "hitCount": 4,
        "createdAt": 1733640000000,
        "expiresAt": 1733640300000
      }
    ],
    "total": 1
  }
  ```

## 4. `DELETE /api/response-cache/entries`

Selective invalidation across L1 + L2:
- **Query / JSON Body**: `{ key?: string, provider?: string, model?: string }` (at least one required, otherwise `400`).
- **Response `200`**: `{ deleted: number, ...updatedStats }`

## 5. `GET /api/usage/stats?period=<period>`

- **Response `200`**: Existing payload plus `totalPromptCacheSavings` and `promptCacheSavings` on each breakdown entry.
