# Data Model: Automatic Response Cache

**Feature**: 003-auto-response-cache | **Date**: 2026-12-05

> v1 is in-process memory only (no DB table, no migration). This document defines the runtime entities and validation rules the `responseCache` service enforces.

## Entities

### ResponseCacheEntry

A stored provider response, keyed by a deterministic request fingerprint.

| Field | Type | Notes |
|---|---|---|
| `key` | string (sha256 hex, 64 chars) | Primary identity; derived, never user-supplied. |
| `body` | string | The exact JSON response body to replay (byte-identical for JSON). |
| `status` | number | HTTP status of the original response; v1 stores only `200`. |
| `contentType` | string | e.g. `application/json`; replayed as-is. |
| `cachedAt` | number (epoch ms) | Write time; used for eviction ordering. |
| `expiresAt` | number (epoch ms) | `cachedAt + ttlMs`; read returns miss when `now >= expiresAt`. |
| `bytes` | number | `Buffer.byteLength(body)`; counted against `maxBytes`. |
| `provider` | string | For observability/logging only (not part of lookup). |
| `model` | string | For observability/logging only. |

**Lifecycle**: `MISS (eligible) -> stored (PUT)` -> `HIT (GET, not expired)` -> `expired/evicted (deleted)`.

**Validation / invariants**:
- Never stored unless: status 200, non-streaming, no tool_calls in response, body within `maxBytes`.
- Never returned when expired or when cache disabled.
- `bytes <= maxBytes` (single entry cap == total cap guard per entry).

### RequestFingerprint (derived, not stored separately)

The normalized input to the key hash.

| Field | Type | Notes |
|---|---|---|
| `v` | number | Schema version (`1`) so future key changes don't collide. |
| `provider` | string | Resolved provider id. |
| `model` | string | Resolved model id. |
| `sourceFormat` | string | Client/source format (affects translated body shape). |
| `identity` | string | Tenant/account isolation: connection/account id or a hash of the credential; NEVER the raw secret. |
| `body` | object | `finalBody` minus volatile fields (`stream`, `stream_options`). |

**Normalization rules**:
- Stable key ordering (deterministic stringify).
- Volatile/ephemeral fields stripped (`stream`, `stream_options`).
- Identity is mandatory for keyed requests; missing identity falls back to a non-secret stable id (or bypass) to avoid cross-tenant collision.

### ResponseCachePolicy (config)

| Field | Type | Default | Source |
|---|---|---|---|
| `enabled` | boolean | `false` | `RESPONSE_CACHE_ENABLED` |
| `ttlMs` | integer ms | `300000` (5 min) | `RESPONSE_CACHE_TTL_MS` |
| `maxEntries` | integer | `200` | `RESPONSE_CACHE_MAX_ENTRIES` (clamped `1..10000`) |
| `maxBodyBytes` | integer bytes | `2097152` (2 MiB) | `RESPONSE_CACHE_MAX_BODY_BYTES` (clamped `1024..52428800`) |

**Validation**: non-numeric/invalid values fall back to defaults (fail-open). `enabled=false` => all lookups/stores are no-ops.

### ResponseCacheStats (runtime counters)

| Field | Type | Notes |
|---|---|---|
| `hits` | number | Served from cache. |
| `misses` | number | Eligible but not found/expired. |
| `bypasses` | number | Skipped by rule (disabled/stream/tool/error). |
| `stores` | number | Entries written. |
| `evictions` | number | Entries removed (expired/cap). |
| `size` | number | Current entry count. |
| `bytes` | number | Current total bytes. |

## State transitions

```text
request arrives
  -> disabled/streaming/tool/invalid ? BYPASS (no read, no write)
  -> key lookup
       -> HIT (fresh)   : return stored body, record hit
       -> MISS/EXPIRED  : execute provider
            -> success 2xx, non-stream, no tool_calls, cacheable : STORE entry -> return response
            -> error / tool_calls / non-cacheable              : return response (no store)
```

## Relationships

- `ResponseCacheEntry` is produced from a `RequestFingerprint` + a successful provider response.
- `ResponseCachePolicy` governs every GET/PUT decision.
- `ResponseCacheStats` is aggregate over all entries (single process-wide store in v1).
