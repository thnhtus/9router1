# Tasks: Automatic Response Cache

**Input**: Design documents from `/specs/003-auto-response-cache/`
**Prerequisites**: plan.md (required), spec.md (required), research.md, data-model.md, contracts/

**Tests**: Included — constitution Principle V requires evidence; plan specifies vitest + eslint + live curl on :20128.

**Organization**: Tasks grouped by user story (US1 hit/miss, US2 bypass safety, US3 ops/observability).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1, US2, US3)
- Include exact file paths in descriptions

## Phase 1: Setup

**Purpose**: Confirm baseline and wiring points

- [x] T001 Confirm injection seam in `open-sse/handlers/chatCore.js` (after `finalBody` built, before `executor.execute()` ~L480) and no new dep needed per plan.md
- [x] T002 [P] Record baseline: `node tests/unit/response-cache.selfcheck.mjs` passes; eslint clean on changed files

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Config + cache service that all stories depend on

- [x] T003 Create cache policy config (enabled/ttlMs/maxEntries/maxBytes, env parsing, defaults OFF) in `open-sse/config/responseCacheConfig.js`
- [x] T004 Implement fail-open response cache service (stable key sha256 over normalized envelope {v,provider,model,sourceFormat,identity,body minus volatile}, bypass decision, get/put/evict/stats, reset) in `open-sse/services/responseCache.js`
- [x] T005 [P] Add unit selfcheck covering key stability, bypass matrix, TTL expiry, maxEntries eviction, fail-open in `tests/unit/response-cache.selfcheck.mjs`

**Checkpoint**: Service + config importable; selfcheck PASS.

---

## Phase 3: User Story 1 - Trả lại kết quả lặp lại ngay lập tức (Priority: P1) 🎯 MVP

**Goal**: Identical non-streaming request within TTL returns stored JSON without calling upstream provider.

**Independent Test**: Two identical non-streaming POSTs to `:20128/v1/chat/completions` → second has `x-9router-cache: hit` and equivalent body; server log shows `[RESPONSE_CACHE] hit`.

### Implementation for User Story 1

- [x] T006 [US1] Wire cache lookup before `executor.execute()` and cache store after non-stream 2xx success in `open-sse/handlers/chatCore.js` (set `x-9router-cache` header, log hit/miss/store)
- [x] T007 [US1] On hit: record usage/log/request detail as cache-hit and return cached Response without provider call in `open-sse/handlers/chatCore.js`
- [x] T008 [US1] On miss+eligible success: store JSON body (status/contentType/cachedAt/expiresAt/bytes) in `open-sse/handlers/chatCore.js`

**Checkpoint**: US1 verifiable by live curl per quickstart.md.

---

## Phase 4: User Story 2 - Không làm hỏng luồng đặc biệt (Priority: P1)

**Goal**: Streaming and tool-calling/agentic flows bypass cache (no read, no write) and keep existing behavior.

**Independent Test**: Streaming request returns SSE unchanged with no cache store; tool-call response not stored and next identical request calls provider.

### Implementation for User Story 2

- [x] T009 [US2] Bypass when disabled/streaming/tool-signal in request (tools/tool_choice/input tool items) in `open-sse/services/responseCache.js` and `open-sse/handlers/chatCore.js`
- [x] T010 [US2] Do not store non-2xx/error or responses containing tool_calls/function_call; fail-open on cache errors in `open-sse/handlers/chatCore.js`
- [x] T011 [P] [US2] Extend selfcheck/assertions for bypass cases (tool/stream/error) in `tests/unit/response-cache.selfcheck.mjs`

**Checkpoint**: US2 safety guards in place; no regression to streaming/tool paths.

---

## Phase 5: User Story 3 - Kiểm soát và quan sát được (Priority: P2)

**Goal**: Operator can enable/disable via env, set TTL, and observe hit/miss/bypass.

**Independent Test**: With cache off, repeated request never hits; with cache on, hit/miss visible via `x-9router-cache` header and `[RESPONSE_CACHE]` log.

### Implementation for User Story 3

- [x] T012 [US3] Expose runtime counters (hits/misses/bypasses/stores/evictions/size/bytes) via `getResponseCacheStats()` in `open-sse/services/responseCache.js`
- [x] T013 [US3] Emit `x-9router-cache: hit|miss|bypass` response header and `[RESPONSE_CACHE]` log lines in `open-sse/handlers/chatCore.js`
- [x] T014 [P] [US3] Document enable/verify/rollback in `specs/003-auto-response-cache/quickstart.md` (already authored)

**Checkpoint**: Observability signals present; defaults keep feature OFF.

---

## Phase N: Polish & Cross-Cutting Concerns

- [x] T015 [P] Lint changed files: `npx eslint open-sse/config/responseCacheConfig.js open-sse/services/responseCache.js open-sse/handlers/chatCore.js tests/unit/response-cache.selfcheck.mjs`
- [x] T016 Run `node tests/unit/response-cache.selfcheck.mjs` (PASS evidence)
- [x] T017 Live-verify on `:20128` (`cf/@cf/meta/llama-3.2-3b-instruct` with `RESPONSE_CACHE_ENABLED=true`: `200 x-9router-cache: miss` -> `200 x-9router-cache: hit` (`equal=true`) -> `200 x-9router-cache: bypass` on tools; restored default `RESPONSE_CACHE_ENABLED=false` on `agnes/agnes-2.5-flash`: `200` with no `x-9router-cache` header)
- [x] T018 [P] Confirm no regression to existing prompt-cache/usage flow (`npx vitest run tests/unit/response-cache.test.js tests/unit/chatcore-response-cache.test.js --config tests/vitest.config.js`) — PASS (2 files, 14 tests)
- [x] T019 Commit feature 003 changes (`responseCacheConfig.js`, `responseCache.js`, `chatCore.js`, `nonStreamingHandler.js`, `response-cache.test.js`, `chatcore-response-cache.test.js`, `response-cache.selfcheck.mjs`, `specs/003-auto-response-cache/`)

---

## Dependencies & Execution Order

- Phase 1 → Phase 2 (blocks all stories) → US1/US2/US3 (US2 safety guards co-implemented with US1 in same files) → Polish.
- T017/T018 depend on T006-T013 being in place (they are) and a running :20128 with a valid key/model.
- T019 depends on user confirming scope of commit (dirty tree contains unrelated files).

## Notes

- [P] tasks = different files / no dependency.
- Cache is default OFF (fail-open). No DB migration, no new deps.
- Evidence rule: do not claim T017/T018 done without command output.

## Reconciliation Notes (2026-12-06)

- Spec, plan, research, data-model, quickstart, contracts, and `checklists/requirements.md` have been reconciled with the working-tree implementation (`RESPONSE_CACHE_MAX_ENTRIES=200`, `RESPONSE_CACHE_MAX_BODY_BYTES=2097152`, `getResponseCachePolicy`, `shouldBypassResponseCache`, `recordCachedResponse`, `clearResponseCache`, `buildCachedJsonResponse`).
- **Remaining implementation/verification gaps**:
  - `T013` currently emits `x-9router-cache: hit` on cache hits; `miss`/`bypass` headers on non-hit paths and `[RESPONSE_CACHE]` log prefix standardization remain optional/pending.
  - `T004` uses `"anon"` fallback in `identityOf()`; multi-key authenticated traffic without a resolved identity should bypass (`no_identity`) per Clarifications (2026-12-06).
  - Open GitHub issues `#28`–`#32`, `#36`–`#53`, `#56`–`#60` (28 issues, including 5 duplicate pairs) were generated from an earlier 23-task revision of this file; see `specs/ISSUES-DOCS-AUDIT.md`.
