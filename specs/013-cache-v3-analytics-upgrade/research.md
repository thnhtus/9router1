# Research: Cache Tab & Response Cache v3 Upgrade

**Feature**: `013-cache-v3-analytics-upgrade` | **Date**: 2026-12-08

## 1. Engine Decoupling (`open-sse/` vs `src/`)

- **Constraint (Constitution I)**: `open-sse/` MUST remain independent of Next.js (`src/app/`, `src/lib/`).
- **Existing Pattern**: `open-sse/services/responseCache.js` uses `installResponseCacheStore(adapter)` (registered at boot in `src/instrumentation.js`) to delegate L2 persistence without importing `src/lib/db/`.
- **Decision**: Extend the store adapter contract with optional methods:
  - `recordTelemetry(delta)` / `getTelemetry({ period })` (for persistent telemetry buckets)
  - `listEntries({ q, provider, model, limit, offset })` / `deleteByFilter({ key, provider, model })` (for Cache Inspector & selective invalidation)
  - `resolveCost` callback or pricing hook injected via `installResponseCachePricing(fn)` (or resolved in `chatCore.js` / `usageRepo.js`) so `open-sse/` never imports `src/lib/db/repos/pricingRepo.js`.

## 2. Persistent Response Cache Telemetry

- **Current Gap**: `globalThis["__9routerResponseCacheState"].stats` in `open-sse/services/responseCache.js` resets on process restart; `GET /api/response-cache` ignores `period`.
- **Decision**:
  - Add SQLite table `responseCacheTelemetry` bucketed by `hourKey` (`YYYY-MM-DDTHH` UTC or local ISO hour) so `today`, `24h`, `7d`, `30d`, `60d`, `all` queries are fast and bounded in row count.
  - Buffer/flush telemetry deltas asynchronously (or fire-and-forget `Promise.resolve(store.recordTelemetry(...)).catch(() => {})` on hit/miss/singleflight) to preserve fail-open and zero hot-path latency impact.
  - `GET /api/response-cache?period=...` aggregates `responseCacheTelemetry` for the requested period while reading live L1/L2 entry counts & byte sizes from memory/DB.

## 3. Accurate `savedCost` & Prompt Cache Net Savings

- **Existing Pricing Helpers**:
  - `src/lib/db/repos/pricingRepo.js` → `getPricingForModel(provider, model)`
  - `open-sse/providers/pricing.js` → `calculateCostFromTokens(tokens, pricing)`
- **Prompt Cache Net Savings**:
  - For each usage bucket/dimension, we have `promptTokens`, `cachedTokens`, `cacheCreationTokens`, and `cost`.
  - Using `getPricingForModel(provider, model)`:
    - `inputRate = pricing.input` ($ per 1M tokens)
    - `cachedRate = pricing.cached ?? pricing.cacheRead ?? inputRate`
    - `cacheWriteRate = pricing.cacheWrite ?? pricing.cacheCreation ?? inputRate`
    - `promptCacheSavings = ((cachedTokens * (inputRate - cachedRate)) - (cacheCreationTokens * Math.max(0, cacheWriteRate - inputRate))) / 1_000_000`
  - Fallback to `0` when pricing is unavailable or negative edge cases occur; never throw.
- **Response Cache `savedCost`**:
  - In `chatCore.js` (singleflight leader + normal upstream handlers), compute `savedCost` from `usage` + pricing before `recordCachedResponse` and before returning `sf.result` to waiting callers.

## 4. Streaming Singleflight Coalescing

- **Current Gap**: `runWithSingleflight` in `chatCore.js` only runs when `!clientRequestedStreaming`.
- **Decision**:
  - Add `runStreamingWithSingleflight(key, leaderFn)` in `open-sse/services/responseCache.js`.
  - When a streaming leader runs, it tees/broadcasts raw SSE chunks (or assembled `ResponseCacheEntryV2`) to an in-memory subscriber list (`Set<ReadableStreamDefaultController>`).
  - If the leader succeeds, all subscribers receive the stream in real time and the assembled body is cached once; if the leader errors or aborts, subscribers fail-open or close cleanly without hanging.

## 5. L2 Compression & Backward Compatibility

- **Current Gap**: `setL2CachedResponse` in `src/lib/db/repos/responseCacheRepo.js` stores raw JSON strings in `responseCache.body`.
- **Decision**:
  - Use Node's built-in `node:zlib` (`gzipSync` / `gunzipSync`, zero new dependencies — satisfies Constitution IV).
  - Store compressed payload with a deterministic prefix or column/encoding marker (e.g., `encoding = 'gzip'` column in `responseCache`, default `'none'` for legacy rows).
  - On read: if `encoding === 'gzip'`, decompress (`Buffer.from(..., 'base64')` or `BLOB`) before `JSON.parse`; if `'none'`, parse directly as before. Any decompression error fails open (`return null`).

## 6. Cache Scope (`per-identity` vs `per-model`)

- **Decision**:
  - Add `cacheScope` (`"per-identity"` | `"per-model"`) to `responseCacheConfig.js` (default `"per-identity"`, env `RESPONSE_CACHE_SCOPE`, setting `responseCacheScope`).
  - In `buildResponseCacheKey`, when `policy.cacheScope === "per-model"`, set `identity = "shared"` instead of `resolveCacheIdentity(credentials)` while still stripping sensitive headers (`authorization`, `cookie`, API keys) on cache write/replay.
