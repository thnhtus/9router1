# Tasks: Cache Tab & Response Cache v3 Upgrade

**Input**: Design documents from `/specs/013-cache-v3-analytics-upgrade/`
**Prerequisites**: [plan.md](file:///Users/thanhtu1/persona/9router1/specs/013-cache-v3-analytics-upgrade/plan.md), [spec.md](file:///Users/thanhtu1/persona/9router1/specs/013-cache-v3-analytics-upgrade/spec.md), [data-model.md](file:///Users/thanhtu1/persona/9router1/specs/013-cache-v3-analytics-upgrade/data-model.md), [contracts/response-cache-api.md](file:///Users/thanhtu1/persona/9router1/specs/013-cache-v3-analytics-upgrade/contracts/response-cache-api.md)

## Phase 1: Foundational (Database & Config Infrastructure)

**Purpose**: Schema migration and runtime policy extensions shared across all stories.

- [ ] T001 Create SQLite migration `src/lib/db/migrations/007-response-cache-v3.js` adding `bodyEncoding`, `rawBytes`, `hitCount` + `idx_responseCache_provider_model` on `responseCache`, and creating `responseCacheTelemetry` table
- [ ] T002 Register migration `007-response-cache-v3.js` in `src/lib/db/migrations/index.js`
- [ ] T003 [P] Extend `open-sse/config/responseCacheConfig.js` with `cacheScope` (`per-identity` | `per-model`) and `compressL2` (`boolean`) defaults, env vars, and `applyResponseCacheSettings` mappings

**Checkpoint**: Migration and config layer ready — user story implementation can proceed.

---

## Phase 2: User Story 1 - Persistent Response Cache Telemetry & Accurate Cost Savings (Priority: P1) 🎯 MVP

**Goal**: Persist Response Cache telemetry across restarts, calculate accurate `savedCost` (including singleflight), and align `ResponseCacheCard` with the active `period`.

**Independent Test**: Trigger L1/L2/singleflight hits, restart server, open `/dashboard/usage?tab=cache`, switch periods, and verify historical hits, saved tokens, and `Est. $ Saved` persist.

- [ ] T004 [P] [US1] Implement `recordTelemetryDelta(delta)` and `getTelemetryByPeriod(period)` in `src/lib/db/repos/responseCacheRepo.js` and expose them via `createResponseCacheStoreAdapter()`
- [ ] T005 [P] [US1] Add optional `recordTelemetry` / `getTelemetry` adapter calls and `getResponseCacheStatsAsync({ period })` in `open-sse/services/responseCache.js` (fail-open, fire-and-forget writes)
- [ ] T006 [US1] Compute `savedCost` using model pricing for singleflight leader results and normal cached writes in `open-sse/handlers/chatCore.js` (plus `nonStreamingHandler.js`, `streamingHandler.js`, `sseToJsonHandler.js`)
- [ ] T007 [US1] Update `GET /api/response-cache` in `src/app/api/response-cache/route.js` to accept `?period=...` and return period-aggregated telemetry
- [ ] T008 [US1] Pass `period` from `src/app/(dashboard)/dashboard/usage/components/CacheTab.js` to `ResponseCacheCard.js` and re-fetch `/api/response-cache?period=...` when `period` changes

---

## Phase 3: User Story 2 - Prompt Cache Financial Savings Visibility (Priority: P1)

**Goal**: Compute net dollar savings from upstream Prompt Cache (`cachedTokens` discount minus `cacheCreationTokens` surcharge) and display it in `CacheTab`.

**Independent Test**: View `/dashboard/usage?tab=cache` with cached usage records and verify net Prompt Cache `$` savings appear in summary KPIs and sortable `Cache Breakdown` rows.

- [ ] T009 [P] [US2] Compute `promptCacheSavings` per model/provider and aggregate `totalPromptCacheSavings` + per-dimension `promptCacheSavings` in `src/lib/db/repos/usageRepo.js` (using `pricingRepo.js` + `open-sse/providers/pricing.js`, `$0` fallback)
- [ ] T010 [US2] Add `Prompt Cache Saved ($)` KPI card and sortable `Cache Saved` column in `src/app/(dashboard)/dashboard/usage/components/CacheTab.js`

---

## Phase 4: User Story 3 - Response Cache Entry Inspector & Selective Invalidation (Priority: P2)

**Goal**: List active L1/L2 cache entries metadata and allow deleting individual entries or invalidating by `provider`/`model`.

**Independent Test**: Populate entries for 2 models, open Cache Inspector, delete 1 model's entries, and confirm the other model's entries still hit cache.

- [ ] T011 [P] [US3] Implement `listL2CachedEntries({ q, provider, model, limit, offset })`, `deleteL2ByFilter({ key, provider, model })`, and `hitCount` increment in `src/lib/db/repos/responseCacheRepo.js`
- [ ] T012 [P] [US3] Add `listResponseCacheEntriesAsync(filter)` and `invalidateResponseCacheAsync(filter)` (clearing matching L1 + L2 entries) in `open-sse/services/responseCache.js`
- [ ] T013 [US3] Create `src/app/api/response-cache/entries/route.js` (`GET` list metadata, `DELETE` selective invalidation)
- [ ] T014 [US3] Create `src/app/(dashboard)/dashboard/usage/components/ResponseCacheInspector.js` and integrate collapsible inspector drawer/section into `ResponseCacheCard.js`

---

## Phase 5: User Story 4 - Configurable Cache Scope & Streaming Singleflight (Priority: P2)

**Goal**: Support `per-model` shared cache scope and coalesce concurrent identical streaming misses via singleflight.

**Independent Test**: Send identical requests from 2 API keys under `per-model` scope (second hits cache); send 2 concurrent identical `stream: true` requests and verify 1 upstream call.

- [ ] T015 [P] [US4] Update `buildResponseCacheKey` in `open-sse/services/responseCache.js` to support `cacheScope === "per-model"` (`identity = "shared"`) while preserving sensitive header stripping
- [ ] T016 [US4] Implement `runStreamingWithSingleflight(key, leaderFn)` in `open-sse/services/responseCache.js` and wire it in `open-sse/handlers/chatCore.js` when `clientRequestedStreaming && singleflightEnabled && streamEnabled`
- [ ] T017 [US4] Expose `cacheScope` in `PATCH /api/response-cache` (`src/app/api/response-cache/route.js`) and `src/app/api/settings/route.js`, and add scope selector in `ResponseCacheCard.js`

---

## Phase 6: User Story 5 - L2 Storage Compression & Live Telemetry Refresh (Priority: P3)

**Goal**: Compress L2 SQLite bodies with gzip (backward-compatible with uncompressed rows) and add auto-refresh toggle to `ResponseCacheCard`.

**Independent Test**: Write an entry with `compressL2: true`, verify `bytes < rawBytes` in DB and replay matches original output; toggle `Auto-refresh` in UI.

- [ ] T018 [P] [US5] Implement transparent `node:zlib` gzip compression/decompression in `setL2CachedResponse` / `getL2CachedResponse` and return `l2RawBytes` in `getL2CacheStats` (`src/lib/db/repos/responseCacheRepo.js`)
- [ ] T019 [US5] Expose `compressL2` in `PATCH /api/response-cache` (`src/app/api/response-cache/route.js`), `src/app/api/settings/route.js`, and add `L2 Compression` + `Auto-refresh` (visibility-aware) controls in `ResponseCacheCard.js`

---

## Phase 7: Verification & Polish

- [ ] T020 [P] Add unit tests in `tests/unit/response-cache-v3.test.js` covering telemetry persistence, `promptCacheSavings`, selective invalidation, `per-model` scope, streaming singleflight, and gzip L2 backward compatibility
- [ ] T021 Run `cd tests && npx vitest run unit/response-cache-v3.test.js`, `npx eslint` on all changed files, and verify live on `http://localhost:20128/dashboard/usage?tab=cache`
