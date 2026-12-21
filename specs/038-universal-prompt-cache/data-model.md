# Data Model: Universal Prompt Cache

**Feature**: 038-universal-prompt-cache  
**Date**: 2026-12-18

---

## Entity: CacheStrategy

Represents the selected caching mechanism for a single request.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `kind` | enum | `NATIVE` \| `EXACT` \| `PREFIX` \| `SEMANTIC` \| `NONE` | Selected strategy |
| `provider` | string | required, non-empty | Resolved provider id (e.g., `anthropic`, `openai`, `gemini`) |
| `model` | string | required, non-empty | Resolved model id |
| `capability` | ProviderCapability | required | Capability record from registry |
| `selectedAt` | number | epoch ms, required | Timestamp of selection |
| `reason` | string | required | Human-readable reason for selection (for logging/observability) |

**Validation rules**:
- `kind === NATIVE` requires `capability.support === "yes"` and `capability.mode !== "none"`.
- `kind === EXACT` requires `!isStreaming && !hasToolCalls && isDeterministic`.
- `kind === PREFIX` requires `messages.length >= 2` and stable `systemHash` + `toolsHash`.
- `kind === SEMANTIC` requires `semanticEnabled === true`.
- `kind === NONE` is always valid fallback.

**State transitions**: None (computed per request, immutable).

---

## Entity: CacheEntry

A stored response or context prefix.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `key` | string | required, unique | Composite fingerprint (see below) |
| `keyVersion` | number | required, current = 2 | Envelope version |
| `tier` | enum | `exact` \| `prefix` \| `semantic` | Storage tier |
| `provider` | string | required | Provider id |
| `model` | string | required | Model id |
| `tenantId` | string | required | Tenant/user isolation |
| `systemHash` | string | required, sha256 hex | `sha256(systemPrompt)` |
| `toolsHash` | string | required, sha256 hex | `sha256(JSON.stringify(tools))` |
| `conversationPrefixHash` | string | required, sha256 hex | `sha256(JSON.stringify(messages.slice(0, prefixLen)))` |
| `sourceFormat` | string | required | Client request format (`openai`, `claude`, `gemini`, etc.) |
| `scope` | string | required | Cache scope (`per-tenant`, `per-model`, `cross-provider`, `global`) |
| `responseBody` | object | required | Stored response payload |
| `ttlMs` | number | required | Tier default: exact 300000, prefix 3600000, semantic 600000 |
| `createdAt` | number | epoch ms | Creation time |
| `expiresAt` | number | epoch ms | `createdAt + ttlMs` |
| `accessCount` | number | >= 0 | LRU access counter |
| `lastAccessedAt` | number | epoch ms | LRU timestamp |

**Composite fingerprint (6 components)**:
```
key = `${keyVersion}:${scope}:${provider}:${model}:${tenantId}:${systemHash}:${toolsHash}:${conversationPrefixHash}:${sourceFormat}`
```

**Validation rules**:
- `expiresAt > createdAt`.
- `tenantId` MUST be non-empty; cross-tenant reuse is forbidden (FR-004).
- Entries with `hasToolCalls === true` MUST NOT be stored (FR-003).
- Streaming requests MUST NOT be stored (assumption).
- On `systemHash`, `toolsHash`, or `conversationPrefixHash` change, affected entries are invalidated (FR-005) — the new key won't match old entries.

**Lifecycle**:
1. Created on first miss (`recordCachedResponse`).
2. Accessed on hit → `accessCount++`, `lastAccessedAt = now`.
3. Expired when `now > expiresAt` → evicted lazily.
4. LRU eviction per tier when tier exceeds `maxEntries` (default 200).

---

## Entity: ProviderCapability

Existing registry record from `providers/index.js` (`PROVIDER_CACHE`), normalized by `getCacheCapability()`.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `support` | enum | `yes` \| `no` \| `unknown` | Whether provider supports native caching |
| `mode` | enum | `auto` \| `passthrough` \| `none` | How gateway should act |
| `marker` | enum | `anthropic-ephemeral` \| `cache-key` \| `none` | Native marker type |
| `markerLimit` | number \| null | >= 1 | Max markers per request |
| `markerTargets` | string[] | `system`, `tools`, `messages` | Where markers can be placed |
| `ttl` | enum \| null | `ephemeral` \| `1h` \| null | Native TTL |
| `usage` | object \| null | `{ cached: string[], creation: string[], inputInclusive: boolean }` | Token usage field mapping |
| `models` | object | per-model overrides | Model-specific capability overrides |

**Validation rules**:
- `support === "unknown"` behaves conservatively: passthrough, no gateway markers.
- Malformed registry data → fail-open to `UNKNOWN_CACHE_CAPABILITY`.

---

## Entity: CacheMetrics

Aggregated observability data.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `provider` | string | required | Provider id |
| `model` | string | required | Model id |
| `strategy` | enum | `NATIVE` \| `EXACT` \| `PREFIX` \| `SEMANTIC` \| `NONE` | Strategy used |
| `hitCount` | number | >= 0 | Number of cache hits |
| `missCount` | number | >= 0 | Number of cache misses |
| `tokenSavings` | number | >= 0 | Tokens saved by cache hits |
| `costSavings` | number | >= 0 | Cost saved in USD |
| `p99LatencyMs` | number | >= 0 | p99 cache resolution latency |
| `windowStart` | number | epoch ms | Aggregation window start |
| `windowEnd` | number | epoch ms | Aggregation window end |

**Validation rules**:
- `hitCount + missCount > 0` for a valid bucket.
- `costSavings >= 0`; computed from provider pricing in `providers/pricing.js`.

---

## Entity: InvalidationEvent

Records component-level invalidation.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `component` | enum | `system` \| `tools` \| `conversationPrefix` | Which component changed |
| `oldHash` | string | sha256 hex | Previous hash |
| `newHash` | string | sha256 hex | New hash |
| `affectedEntryCount` | number | >= 0 | Number of entries invalidated |
| `occurredAt` | number | epoch ms | Timestamp |

**Validation rules**:
- `oldHash !== newHash`.
- Invalidation is implicit: new requests use new hash → old entries never match → lazy expiry.

---

## Relationships

```
ProviderCapability (1) ──< CacheStrategy (many)
CacheStrategy (1) ──< CacheEntry (many, via key)
CacheEntry (many) ──> CacheMetrics (aggregated by provider+model+strategy)
InvalidationEvent (many) ──> CacheEntry (affected entries)
```

---

## Storage Mapping

| Layer | Storage | Key | TTL |
|-------|---------|-----|-----|
| L1 | In-process `Map` (`globalThis`) | Composite key | Tiered |
| L2 | SQLite/Postgres/Redis | Composite key | Tiered |
| Metrics | In-memory rolling window + periodic L2 flush | `(provider, model, strategy)` | Window-based |
