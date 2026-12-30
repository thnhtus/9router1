# Tasks: Cache v2 Upgrade (Prompt Cache Optimization & Response Cache v2)

**Input**: Design documents from `/specs/005-cache-v2-upgrade/`
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/cache-v2-contract.md](./contracts/cache-v2-contract.md)

## Phase 1: Setup & Configuration (Shared Infrastructure)

- [x] T001 Extend `open-sse/config/responseCacheConfig.js` with `streamEnabled`, `singleflightEnabled`, `l2Enabled`, `maxDiskBytes`, `ignoreFields` (env + `globalThis` override + clamping).
- [x] T002 [P] Create SQLite migration `src/lib/db/migrations/004-response-cache.js` and register it in `src/lib/db/migrations/index.js`.

---

## Phase 2: Foundational (Blocking Prerequisites)

- [x] T003 Create `src/lib/db/repos/responseCacheRepo.js` implementing `get`, `set`, `del`, `clear`, `stats`, and `pruneDiskQuota` (`maxDiskBytes` LRU + TTL cleanup) compatible with all 4 DB drivers.
- [x] T004 Add pluggable L2 store adapter hooks (`installResponseCacheStore`) and v2 stats counters (`l1Hits`, `l2Hits`, `singleflightJoined`, `savedPromptTokens`, `savedCompletionTokens`, `savedCost`) in `open-sse/services/responseCache.js`.
- [x] T005 Register `responseCacheRepo` into `open-sse/services/responseCache.js` inside `src/instrumentation.js` on `NEXT_RUNTIME === "nodejs"` boot.

**Checkpoint**: Foundation ready — Gói A (US1, US2) and Gói B (US3, US4, US5) can proceed in parallel.

---

## Phase 3: User Story 1 — Giữ ổn định KV Prompt Cache trước Token Savers & Context Budget (Priority: P1 — Gói A) 🎯

**Goal**: Prevent dynamic injections and Context Budget sliding-window folding from mutating cached KV prefixes across turns.
**Independent Test**: Run `cd tests && npx vitest run unit/prompt-cache-stability.test.js`.

- [x] T006 [P] [US1] Update `injectClaudeSystem` in `open-sse/rtk/systemInject.js` and `anchorClaudeCache` in `open-sse/translator/formats/claude.js` so dynamic prompt blocks sit after the last static `cache_control` breakpoint.
- [x] T007 [P] [US1] Add bounded per-session Caveman lock in `open-sse/handlers/chatCore.js` so `injectCaveman` does not flip-flop on/off mid-session.
- [x] T008 [US1] Upgrade `open-sse/services/contextBudget.js` with epoch/watermark batch folding (`applyContextBudget` session watermark state, hysteresis threshold, bounded LRU session map) and wire `sessionId` from `open-sse/handlers/chatCore.js`.
- [x] T009 [P] [US1] Add unit tests in `tests/unit/prompt-cache-stability.test.js` verifying post-breakpoint injection, Caveman session stability, and Context Budget epoch invariance.

---

## Phase 4: User Story 2 — Mở rộng Prompt Cache sang OpenAI/Responses, OpenRouter & `commandcode` (Priority: P1 — Gói A) 🎯

**Goal**: Preserve/inject `prompt_cache_key`, auto-anchor `cache_control` for OpenRouter & non-passthrough Claude targets, and map `commandcode` cache usage.
**Independent Test**: Run `cd tests && npx vitest run unit/prompt-cache-stability.test.js` and translator tests.

- [x] T010 [P] [US2] Preserve `prompt_cache_key` in `open-sse/translator/request/openai-responses.js` and `open-sse/translator/formats/responsesApi.js` for compatible upstreams, and inject `sessionSeed` as `prompt_cache_key` in `open-sse/handlers/chatCore.js` when supported.
- [x] T011 [P] [US2] Run `anchorClaudeCache` for all `finalFormat === FORMATS.CLAUDE` requests in `open-sse/handlers/chatCore.js` and add OpenRouter Claude/Gemini `cache_control` anchoring helper in `open-sse/translator/formats/openai.js`.
- [x] T012 [P] [US2] Update `USAGE_EXTRACTORS.commandcode` in `open-sse/translator/concerns/usage.js` to extract `cachedTokens` and `cacheCreationTokens`.
- [x] T013 [US2] Add translator & usage unit/fixture tests covering `prompt_cache_key`, OpenRouter `cache_control`, and `commandcode` usage extraction.

---

## Phase 5: User Story 3 — Streaming Replay Cache & Singleflight cho request đồng thời (Priority: P1 — Gói B) 🎯

**Goal**: Support full non-tool `stream: true` capture + synthetic SSE replay and in-flight Singleflight request coalescing.
**Independent Test**: Run `cd tests && npx vitest run unit/response-cache.test.js unit/chatcore-response-cache.test.js`.

- [x] T014 [P] [US3] Implement `buildCachedStreamResponse(cached, sourceFormat)` (for `openai`, `claude`, `openai-responses`) and `runWithSingleflight(key, fn)` in `open-sse/services/responseCache.js`.
- [x] T015 [US3] Update `shouldBypassResponseCache` in `open-sse/services/responseCache.js` to allow `stream: true` when `streamEnabled` is true and no tool signals exist.
- [x] T016 [US3] Tap completed clean 2xx non-tool streams in `open-sse/handlers/chatCore/streamingHandler.js` and wire stream hit replay + Singleflight execution in `open-sse/handlers/chatCore.js`.
- [x] T017 [P] [US3] Add Vitest cases in `tests/unit/response-cache.test.js` and `tests/unit/chatcore-response-cache.test.js` for SSE replay across formats, aborted stream fail-open, and concurrent Singleflight coalescing.

---

## Phase 6: User Story 4 — Bền vững L2 SQLite qua restart & Header điều khiển (Priority: P2 — Gói B)

**Goal**: Persist Response Cache entries in SQLite L2 across restarts, enforce `ignoreFields` key normalization, and honor `Cache-Control: no-cache` / `x-9router-cache-bypass`.
**Independent Test**: Clear L1 RAM while keeping L2 SQLite → verify hit returns `x-9router-cache-layer: l2`; send `no-cache` header → verify `x-9router-cache: bypass`.

- [x] T018 [P] [US4] Add `ignoreFields` normalization (`user`, `metadata`, `prompt_cache_key`) and `hasBypassHeader(headers)` in `open-sse/services/responseCache.js`.
- [x] T019 [US4] Wire async/sync L1→L2 lookup promotion, L2 write-through, `x-9router-cache-layer`, and `x-9router-cache-age` headers in `open-sse/services/responseCache.js` and `open-sse/handlers/chatCore.js`.
- [x] T020 [P] [US4] Add Vitest tests for L2 fallback/promotion after L1 clear, `maxDiskBytes` eviction, `DELETE` dual wipe, `ignoreFields`, and `no-cache` bypass headers.

---

## Phase 7: User Story 5 — Đo lường `Tokens Saved` & `$ Saved` trên API & UI (Priority: P2 — Gói B)

**Goal**: Track and expose `savedPromptTokens`, `savedCompletionTokens`, `savedCost`, L1/L2 hits, `singleflightJoined`, and v2 settings in `/api/response-cache` and `ResponseCacheCard.js`.
**Independent Test**: Trigger cache hits on an entry with `usage` + `cost` and verify `/api/response-cache` + UI `ResponseCacheCard` render updated totals.

- [x] T021 [P] [US5] Compute and store `usage` + `savedCost` on cache store in `open-sse/handlers/chatCore/nonStreamingHandler.js`, `sseToJsonHandler.js`, and `streamingHandler.js`.
- [x] T022 [US5] Extend `src/app/api/response-cache/route.js` `PATCH`/`GET`/`DELETE` validation and persistence for `streamEnabled`, `singleflightEnabled`, `l2Enabled`, `maxDiskBytes`, and `ignoreFields`.
- [x] T023 [US5] Update `src/app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js` to display `L1/L2 Hits`, `Singleflight`, `L2 Disk`, `Tokens Saved`, `Est. $ Saved`, and v2 configuration toggles/inputs.

---

## Phase 8: Verification & Polish

- [x] T024 Run full targeted Vitest suite (`cd tests && npx vitest run unit/prompt-cache-stability.test.js unit/response-cache.test.js unit/chatcore-response-cache.test.js unit/cached-token-e2e.test.js`).
- [x] T025 Run `npx eslint` on all modified/created files and `NEXT_DIST_DIR=.next-verify npx next build --webpack && rm -rf .next-verify`.
- [x] T026 Live-verify against `:20128` following `specs/005-cache-v2-upgrade/quickstart.md` *(verified 2026-12-30 on `:20128`: `GET /api/response-cache` active v2 telemetry; streaming `miss` -> `hit` `l1` -> `Cache-Control: no-cache` `bypass`; `DELETE` & restart skipped to preserve live server cache)*.

## Dependencies & Execution Order

- **Phase 1 & 2** block all Gói B stories (US3, US4, US5); **US1** and **US2** (Gói A) can start immediately in parallel.
- **US3** (Streaming Replay & Singleflight) should land before **US5** (which taps `streamingHandler.js` for `usage` + `savedCost`).
- **US4** (L2 SQLite & headers) depends on **Phase 2** (`responseCacheRepo.js`) and integrates cleanly with **US3** and **US5**.
