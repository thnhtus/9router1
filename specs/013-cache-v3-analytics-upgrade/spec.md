# Feature Specification: Cache Tab & Response Cache v3 Upgrade

**Feature Branch**: `013-cache-v3-analytics-upgrade`

**Created**: 2026-12-08

**Status**: Draft

**Input**: User description: "Nâng cấp và mở rộng cơ chế của phần dashboard/usage?tab=cache (Prompt Cache Analytics và Response Cache v2)"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Persistent Response Cache Telemetry & Accurate Cost Savings (Priority: P1)

As a 9Router operator monitoring `/dashboard/usage?tab=cache`, I want Response Cache statistics (hits, misses, singleflight joins, saved tokens, and estimated dollar savings) to persist across server restarts and align with the selected time period (`Today`, `24h`, `7D`, `30D`, `60D`, `All`), so I do not lose historical ROI metrics when the service restarts.

**Why this priority**: Currently, Response Cache telemetry resets to zero on every restart even though L2 disk entries survive, and singleflight-shared responses report zero saved cost. Persisting telemetry and calculating real savings is foundational for trustworthy cost reporting.

**Independent Test**: Enable Response Cache, trigger cache hits (including L1, L2, and singleflight), restart the server, reopen `/dashboard/usage?tab=cache`, and verify that historical hit counts, saved tokens, and saved cost remain intact and filterable by time period.

**Acceptance Scenarios**:

1. **Given** Response Cache has recorded hits, misses, and saved tokens, **When** the server restarts and the user opens `/dashboard/usage?tab=cache`, **Then** the cumulative metrics for the selected period remain visible and are not reset to zero.
2. **Given** concurrent identical non-streaming requests trigger singleflight coalescing, **When** the shared response is returned to waiting callers, **Then** the saved cost is computed from the model's pricing and included in `Est. $ Saved`.
3. **Given** the user switches the period selector (`Today`, `24h`, `7D`, `30D`, `60D`, `All`), **When** the Cache tab reloads, **Then** both Prompt Cache Analytics and Response Cache telemetry reflect the same selected time window.

---

### User Story 2 - Prompt Cache Financial Savings Visibility (Priority: P1)

As a user reviewing Prompt Cache Analytics on `/dashboard/usage?tab=cache`, I want to see the estimated dollar savings from upstream prompt caching (comparing actual billed cost with cached-read/cache-write rates against uncached input cost) in both the summary KPIs and the `Cache Breakdown` table, so I can quantify how much money prompt caching saves per provider, model, account, or API key.

**Why this priority**: Token counts and hit rates alone do not show net financial benefit because cache writes often carry a surcharge while cache reads carry a discount. Surfacing net savings directly answers whether prompt caching is paying off.

**Independent Test**: Send requests to a provider that reports `cached_tokens` / `cache_read_input_tokens` and `cache_creation_input_tokens`, open `/dashboard/usage?tab=cache`, and verify that the summary and breakdown table display net estimated savings in dollars.

**Acceptance Scenarios**:

1. **Given** usage records exist with `cachedTokens > 0` or `cacheCreationTokens > 0` for a model with known pricing, **When** the user views `/dashboard/usage?tab=cache`, **Then** a summary KPI displays the total net Prompt Cache savings for the selected period.
2. **Given** the user inspects the `Cache Breakdown` table across any dimension (`Provider`, `Model`, `Account`, `API Key`, `Endpoint`, `Combo`), **When** rows are rendered, **Then** each row displays its estimated Prompt Cache savings and supports sorting by that column.

---

### User Story 3 - Response Cache Entry Inspector & Selective Invalidation (Priority: P2)

As an administrator debugging cached responses, I want to inspect active entries stored in Response Cache (model, provider, storage layer, payload size, age, and remaining TTL) and delete individual entries or invalidate by provider/model, instead of being forced to wipe the entire cache with `Clear Cache`.

**Why this priority**: In production, a stale or undesirable response for a single model or prompt should be removable without destroying valid cached entries for all other models and users.

**Independent Test**: Populate Response Cache with entries from at least two different models, open the inspector in `/dashboard/usage?tab=cache`, filter by one model, delete a single entry or invalidate that model's entries, and verify the other model's entries still produce cache hits.

**Acceptance Scenarios**:

1. **Given** Response Cache contains active entries in L1 and/or L2, **When** the user opens the Cache Inspector panel, **Then** they see a paginated/searchable list showing model, provider, layer (`L1`/`L2`), size, created time, and remaining TTL (without exposing sensitive credentials).
2. **Given** the user selects a specific entry or chooses to invalidate by `provider` or `model`, **When** they confirm the action, **Then** only matching entries are removed from both L1 and L2 while unrelated entries remain intact.

---

### User Story 4 - Configurable Cache Scope & Streaming Singleflight (Priority: P2)

As an operator running multi-account combos or multiple API keys, I want to configure whether Response Cache keys are isolated per identity (`per-identity`) or shared across accounts/keys for the same model (`per-model`), and I want concurrent identical streaming requests to coalesce via singleflight, so I can maximize cache hit rates under high concurrency.

**Why this priority**: Currently, requests routed across different accounts in a combo or from different API keys miss each other's cache, and concurrent streaming misses still hit upstream multiple times.

**Independent Test**: Configure cache scope to `per-model`, send identical requests using two different API keys or accounts and verify the second request hits cache; send two concurrent identical streaming requests and verify only one upstream call is made.

**Acceptance Scenarios**:

1. **Given** Response Cache scope is set to `per-model`, **When** two different API keys or accounts send identical non-tool requests to the same provider/model/format, **Then** the second request hits the cached response from the first.
2. **Given** `Singleflight` and `Streaming Replay` are both enabled, **When** multiple clients send identical streaming requests concurrently on a cache miss, **Then** only one upstream request is executed and all waiting clients receive the streamed response.

---

### User Story 5 - L2 Storage Compression & Live Telemetry Refresh (Priority: P3)

As an operator running Response Cache under a fixed disk budget, I want L2 cached payloads to be compressed transparently on disk and the dashboard card to support optional live auto-refresh, so I can store more responses within `Max Disk (MB)` and observe hit rates in real time.

**Why this priority**: LLM responses are text-heavy and compress well; transparent compression increases effective cache capacity without raising disk limits, while auto-refresh improves operational ergonomics.

**Independent Test**: Store a large response in L2, verify compressed disk footprint is smaller than raw JSON byte length while replay returns identical uncompressed output, and toggle auto-refresh in the UI to observe automatic metric updates.

**Acceptance Scenarios**:

1. **Given** L2 persistence is enabled, **When** a response is written to L2 and later read back on a cache hit, **Then** the stored disk footprint is compressed and the replayed response matches the original output identically.
2. **Given** the user enables `Auto-refresh` on the Response Cache card, **When** new requests hit or miss the cache, **Then** the card metrics update automatically at a regular interval without manual clicks.

---

### Edge Cases

- What happens when a model's pricing metadata is missing or incomplete when computing Prompt Cache or Response Cache savings? System MUST fall back to `$0` savings for that record without throwing or breaking the dashboard.
- How does the system handle compressed vs. uncompressed legacy rows in L2 SQLite after upgrading? System MUST remain backward-compatible and read both legacy uncompressed rows and newly compressed rows seamlessly (fail-open).
- What happens if a streaming singleflight leader fails or disconnects mid-stream? Waiting followers MUST fail open or receive the error cleanly without hanging indefinitely.
- What happens when `per-model` cache scope is active and a request contains sensitive user-specific headers? Response Cache MUST continue stripping `authorization`, `cookie`, and provider credentials from cached headers and keys.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST persist Response Cache telemetry events/aggregates (hits by layer, misses, singleflight joins, saved prompt/completion tokens, saved cost) so metrics survive server restarts.
- **FR-002**: System MUST support querying Response Cache telemetry by the active usage period (`today`, `24h`, `7d`, `30d`, `60d`, `all`).
- **FR-003**: System MUST calculate `savedCost` for all Response Cache hits and singleflight-shared responses using model pricing metadata when available.
- **FR-004**: System MUST compute and display estimated net financial savings from upstream Prompt Cache (`Cache Read` discount minus `Cache Write` surcharge relative to standard input pricing) in `CacheTab` summary KPIs and `Cache Breakdown` rows.
- **FR-005**: System MUST provide an authenticated dashboard capability to list active Response Cache entries (metadata only: key prefix, provider, model, layer, bytes, createdAt, expiresAt) with search/filter and pagination.
- **FR-006**: System MUST allow selective invalidation of Response Cache entries by individual key or by filter (`provider`, `model`) across both L1 RAM and L2 disk storage.
- **FR-007**: System MUST support a configurable cache isolation scope (`per-identity` default, `per-model` optional) exposed in Response Cache settings and UI controls.
- **FR-008**: System MUST support singleflight coalescing for concurrent identical streaming requests when both `singleflightEnabled` and `streamEnabled` are active, while preserving fail-open behavior on upstream errors.
- **FR-009**: System MUST compress L2 cached response bodies transparently on write and decompress on read, while remaining backward-compatible with existing uncompressed L2 entries.
- **FR-010**: System MUST provide an optional auto-refresh control in `ResponseCacheCard` that pauses when the browser tab is hidden.
- **FR-011**: All cache enhancements MUST preserve fail-open guarantees: any cache read, write, compression, or telemetry failure MUST NOT fail or delay the client's LLM request beyond normal upstream execution.

### Key Entities

- **ResponseCacheEntry**: Represents a cached LLM response (key, scope/tenantId, provider, model, sourceFormat, compressed/uncompressed body, status, safe headers, usage, savedCost, rawBytes, diskBytes, createdAt, expiresAt, lastAccessedAt).
- **ResponseCacheTelemetryBucket**: Represents persisted time-bucketed cache performance metrics (bucket timestamp, hits, l1Hits, l2Hits, misses, bypasses, singleflightJoined, savedPromptTokens, savedCompletionTokens, savedCost).
- **PromptCacheSavingsSummary**: Derived analytical view combining usage token totals (`promptTokens`, `cachedTokens`, `cacheCreationTokens`) with model pricing to yield net savings per dimension and period.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of recorded Response Cache hits, misses, saved tokens, and saved cost remain intact across a server restart.
- **SC-002**: Prompt Cache net savings ($) render within 500ms for any selected period alongside existing `Cache Breakdown` metrics, with 0 UI errors when model pricing is unavailable.
- **SC-003**: Administrators can locate and selectively invalidate a specific model's cached entries in under 10 seconds without affecting cache hit rates for other models.
- **SC-004**: Under `per-model` scope, identical requests sent across different accounts/API keys achieve a cache hit on the second request; under concurrent identical streaming misses, only 1 upstream request is dispatched.
- **SC-005**: L2 disk storage footprint for typical text LLM responses is reduced by at least 40% via compression while maintaining 100% response fidelity on replay.

## Assumptions

- Existing pricing metadata in the project's model/pricing registry is sufficient to estimate Prompt Cache and Response Cache savings, with `$0` fallback for unpriced/custom models.
- `per-identity` remains the default cache scope to preserve strict tenant/account isolation unless the operator explicitly opts into `per-model` sharing.
- The `open-sse/` engine remains decoupled from Next.js dashboard state, communicating through runtime policy overrides and storage adapters.
