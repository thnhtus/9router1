# Tasks: Universal Prompt Cache Orchestration

**Input**: Design documents from `/specs/038-universal-prompt-cache/`

**Prerequisites**: plan.md (required), spec.md (required for user stories), research.md, data-model.md, contracts/, quickstart.md

**Tests**: Vitest unit suites under `tests/unit/` (config: `tests/vitest.config.js`); run with `cd tests && npx vitest run <path>`.

**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (e.g., US1, US2, US3, US4)

---

## Phase 1: Setup & Foundational (Blocking Prerequisites)

**Purpose**: Composite-fingerprint config constants and storage layer that all user stories depend on

- [ ] T001 [US1] Update `open-sse/config/responseCacheConfig.js`: add tiered TTL constants (exact 5 min, prefix 1 h, semantic 10 min), fingerprint component list, and LRU-per-tier eviction settings; keep scope enum, key-version, and existing behavior intact.
- [ ] T002 [US1] Extend `src/lib/db/repos/responseCacheRepo.js` and `src/lib/cache/postgresResponseCacheStore.js`: L2 candidate/query filters and entry columns for the new fingerprint components (`tenantId`, `toolsHash`, `conversationPrefixHash`, `tier`), plus tiered TTL/eviction rules.

**Checkpoint**: Foundational config and storage ready.

---

## Phase 2: User Story 1 - Unified cache behavior across providers (Priority: P1) 🎯 MVP

**Goal**: Automatically select caching strategy based on provider and model capabilities, preferring native caching when supported and falling back to exact response cache when safe; fail-open on any error, no per-provider code branches.

**Independent Test**: Send the same request through Anthropic, OpenAI, Gemini, and a no-cache custom provider; observe each is served with its provider's supported strategy and that responses carry the strategy/hit headers.

### Tests for User Story 1

- [ ] T003 [P] [US1] Create `tests/unit/universal-prompt-cache.test.js` covering: Anthropic → `NATIVE` with marker metadata; OpenAI → `NATIVE` (auto); Gemini → `NATIVE` (implicit); no-cache provider + deterministic request → `EXACT`; tool-call request → never `EXACT`/`SEMANTIC`; streaming → never `EXACT`; empty `tenantId` → `NONE`; thrown capability error → `NONE` (fail-open).

### Implementation for User Story 1

- [ ] T004 [US1] Implement `open-sse/services/universalPromptCache.js`: `selectStrategy(ctx, capability)` with the precedence chain (native → exact → prefix → semantic opt-in → none), the composite fingerprint builder (`sha256` of system, tools, conversation prefix), and a fail-open wrapper returning a `NONE` strategy on any error.
- [ ] T005 [US1] Integrate `UniversalPromptCache` into the `open-sse/handlers/chatCore.js` request pipeline so strategy selection drives the cache path without per-provider branches; keep `open-sse/translator/concerns/cacheAnchor.js` unchanged (called through the façade).
- [ ] T006 [US1] Surface `x-cache-strategy` and `x-cache-hit` headers in `open-sse/handlers/chatCore/streamingHandler.js`, `open-sse/handlers/chatCore/nonStreamingHandler.js`, and `open-sse/handlers/chatCore/sseToJsonHandler.js` (consistent with the existing `x-9router-cache*` header conventions).

**Checkpoint**: User Story 1 fully functional and testable independently.

---

## Phase 3: User Story 2 - Cache reuse for repeated identical requests (Priority: P2)

**Goal**: Repeated identical non-tool deterministic requests return the stored response without calling the provider, while tool-bearing requests are never reused from cache.

**Independent Test**: Send the same deterministic prompt twice; verify the second response is served from cache. Send a request with tool calls twice; verify the second request calls the provider again.

### Tests for User Story 2

- [ ] T007 [P] [US2] Extend `tests/unit/response-cache.test.js` and `tests/unit/chatcore-response-cache.test.js` to verify: exact cache hit on repeat without upstream call; same-model / per-identity / per-model hits replay byte-identically; cross-model shared-scope replay rewrites response `model`, issues a fresh format-aware replay `id`, and preserves provenance headers; tool-call requests never reused.

### Implementation for User Story 2

- [ ] T008 [US2] Update `open-sse/services/responseCache.js`: extend `buildResponseCacheKey` and lookup/replay logic to the new key envelope including the 6-component composite fingerprint (`provider`, `model`, `tenantId`, `systemHash`, `toolsHash`, `conversationPrefixHash`), enforcing tool-call safety, streaming exclusion, and cross-model replay normalization.

**Checkpoint**: User Stories 1 AND 2 working independently.

---

## Phase 4: User Story 3 - Context reuse for evolving conversations (Priority: P3)

**Goal**: Multi-turn conversations sharing a stable system prompt and tool schema benefit from cache reuse as new turns are added; only the changing part is processed fresh.

**Independent Test**: Send a multi-turn conversation keeping system prompt and tools constant; observe later turns reuse the cached prefix.

### Tests for User Story 3

- [ ] T009 [P] [US3] Add unit test cases in `tests/unit/universal-prompt-cache.test.js` and `tests/unit/response-cache-v4.test.js` verifying that `conversationPrefixHash` is stable when only the last message changes while `systemHash`/`toolsHash` stay constant, and that a change to system prompt or tools invalidates affected entries (no stale hit).

### Implementation for User Story 3

- [ ] T010 [US3] Implement conversation prefix slicing + hashing in `open-sse/services/universalPromptCache.js` and wire the prefix tier lookup into `open-sse/services/responseCache.js`.

**Checkpoint**: User Stories 1, 2, and 3 independently functional.

---

## Phase 5: User Story 4 - Observability of cache behavior (Priority: P2)

**Goal**: Record and report cache hit/miss, token savings, and cost savings per model and provider via `open-sse/services/cacheMetrics.js` and the API/dashboard surface.

**Independent Test**: Enable cache reporting, send cache hit/miss requests, query the metrics API and dashboard card.

### Tests for User Story 4

- [ ] T011 [P] [US4] Create `tests/unit/cache-metrics.test.js` covering: hit + miss recording and aggregation; `groupBy` by model/provider; window filtering excludes old events; `resetCacheMetrics()` clears state; malformed events do not throw.

### Implementation for User Story 4

- [ ] T012 [US4] Implement `open-sse/services/cacheMetrics.js`: `recordCacheMetric()`, `aggregateCacheMetrics()`, `resetCacheMetrics()` with fail-open, non-throwing behavior.
- [ ] T013 [P] [US4] Create Next.js API route `src/app/api/v1/cache/metrics/route.js` exposing `GET /api/v1/cache/metrics` with `groupBy`/`window` query params, per `contracts/cache-metrics-reporting.md`.
- [ ] T014 [P] [US4] Extend `src/app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js` to display hit ratio, token savings, and cost savings per model and provider.

**Checkpoint**: All user stories functional and observable.

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Validate tests, linting, performance budget, live behavior, and baseline non-regression

- [ ] T015 [P] Run unit test suites: `cd tests && npx vitest run tests/unit/universal-prompt-cache.test.js tests/unit/cache-metrics.test.js tests/unit/response-cache.test.js tests/unit/chatcore-response-cache.test.js tests/unit/response-cache-v4.test.js`.
- [ ] T016 [P] Run linter on all changed files: `npx eslint open-sse/services/universalPromptCache.js open-sse/services/cacheMetrics.js open-sse/config/responseCacheConfig.js open-sse/services/responseCache.js open-sse/handlers/chatCore.js open-sse/handlers/chatCore/streamingHandler.js open-sse/handlers/chatCore/nonStreamingHandler.js open-sse/handlers/chatCore/sseToJsonHandler.js src/lib/db/repos/responseCacheRepo.js src/lib/cache/postgresResponseCacheStore.js src/app/api/v1/cache/metrics/route.js "src/app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js" tests/unit/universal-prompt-cache.test.js tests/unit/cache-metrics.test.js`.
- [ ] T017 [P] Assert the performance budget (exact cache resolution ≤ 5 ms p99; fingerprint computation ≤ 50 ms p99) in `tests/unit/universal-prompt-cache.test.js` via a micro-benchmark assertion.
- [ ] T018 Verify no regression against `tests/__baseline__/known-fails.txt`: rerun baseline-known failing tests and confirm the list has not grown.
- [ ] T019 Verify server behavior on the live gateway port `:20128` (no new port opened) following `specs/038-universal-prompt-cache/quickstart.md` scenarios 1–8.
- [ ] T020 Update `CHANGELOG.md` with a conventional commit entry for this feature.

---

## Dependencies & Execution Order

### Phase Dependencies
- **Phase 1 (Setup & Foundational)**: BLOCKS all user stories.
- **Phase 2 (US1, P1)**: MVP — can start after Phase 1; no dependency on other stories.
- **Phase 3 (US2, P2)**: Depends on US1 (strategy selection drives the exact path).
- **Phase 4 (US3, P3)**: Depends on US2 (prefix tier reuses the exact response cache storage).
- **Phase 5 (US4, P2)**: Independent of US2/US3 once Phase 1 is done; integrates metrics into all paths at the end.
- **Phase 6 (Polish)**: Depends on all user stories.

### Within Each User Story
- Tests (T003, T007, T009, T011) written before or alongside implementation.
- Core services (`universalPromptCache.js`, `cacheMetrics.js`) before routing/integration.
- API and UI components after metrics/service logic.

### Parallel Opportunities
- T003, T007, T009, T011 unit test tasks can be written in parallel.
- T012, T013, T014 can be developed independently of core engine strategy selection once Phase 1 is complete.
- T015, T016, T017, T018 can run in parallel during Phase 6.
