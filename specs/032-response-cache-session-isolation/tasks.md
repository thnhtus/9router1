# Tasks: Response Cache Session & Model Isolation

**Input**: Design documents from `/specs/032-response-cache-session-isolation/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/cache-hit-headers.md, quickstart.md

**Tests**: Included. The spec's Success Criteria (SC-001, SC-004) and Constitution principle V (Evidence-Verified Change) require each fix to be proven by a Vitest case, so test tasks are written first and must fail before implementation.

**Organization**: Tasks are grouped by user story (US1–US4 from spec.md) so each story is independently implementable and testable.

**Post-analysis addendum (2026-12-16)**: T003/T004/T005 carry the session-definition fix (C1), the ≥100-combination parameterized suite (C3), and streaming header coverage (E1); T016b proves L2/process isolation (C2); T019 keeps the key-version constant in `responseCacheConfig.js` (D1); [P] markers were removed from tasks that edit the same file.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: US1–US4
- Every task names an exact file path

## Path Conventions

Single project: engine in `open-sse/`, app in `src/`, Vitest suites in `tests/unit/`.

---

## Phase 1: Setup

**Purpose**: Establish the baseline before touching the engine.

- [x] T001 Read `open-sse/AGENTS.md` and run the baseline cache suites (`npx vitest run tests/unit/response-cache.test.js tests/unit/response-cache-v3.test.js tests/unit/response-cache-v4.test.js tests/unit/response-cache-semantic-safety.test.js tests/unit/chatcore-response-cache.test.js`); record pass/fail counts so later regressions are attributable. No code change.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: One refactor that every key-related story edits, so they touch a single well-named function.

**⚠️ CRITICAL**: Complete before US1/US3.

- [x] T002 In `open-sse/services/responseCache.js`, extract the envelope object of `buildResponseCacheKey` into a helper `buildKeyEnvelope({ scope, provider, model, sourceFormat, identity, body, sessionId, ignoreFields, maskPatterns })` that returns exactly today's envelope (no behavior change); re-run `tests/unit/response-cache.test.js` to prove the keys are unchanged.

**Checkpoint**: Envelope is centralized; US1 and US3 add fields there.

---

## Phase 3: User Story 1 - A session never receives another session's answer (Priority: P1) 🎯 MVP

**Goal**: Session id participates in the key in every scope; hits expose the origin model/provider.

**Independent Test**: Two identical prompts with different session ids both reach the upstream mock; a repeat within one session hits.

### Tests for User Story 1 ⚠️ (write first, must fail)

- [x] T003 [P] [US1] In `tests/unit/response-cache.test.js`, add cases to the key-stability suite: same body with `sessionId` A vs B ⇒ different keys; same `sessionId` ⇒ equal keys; omitted vs empty `sessionId` ⇒ equal keys (field omitted from the envelope); plus a parameterized loop over session × model × provider × system prompt (≥100 combinations) asserting distinct keys whenever session or model differs (SC-001).
- [x] T004 [US1] In `tests/unit/chatcore-response-cache.test.js`, add cases: (a) two `handleChatCore` calls with the same prompt and different `x-session-id` headers ⇒ both `x-9router-cache: miss` and `executeMock` called twice; a third call repeating session A's request ⇒ `hit` without a new upstream call; (b) no session header at all ⇒ identical requests still hit (per-connection fallback must NOT be in the key).
- [x] T005 [US1] In `tests/unit/chatcore-response-cache.test.js`, assert a hit response carries `x-9router-cache-model` and `x-9router-cache-provider` equal to the origin model/provider stored with the entry, for both a non-streaming and a streaming replay.

### Implementation for User Story 1

- [x] T006 [US1] In `open-sse/services/responseCache.js`, add `sessionId` to `buildKeyEnvelope` and include it in the hashed envelope only when non-empty (depends on T002; satisfies T003).
- [x] T007 [US1] In `open-sse/handlers/chatCore.js`, pass `sessionId: resolveCacheSessionId({ headers: clientRawRequest?.headers, body, scope: provider })` into `buildResponseCacheKey` in the response-cache block (~line 500) — do not reuse `sessionSeed`, whose per-connection/one-shot fallbacks must stay out of the key (FR-001); add `resolveCacheSessionId` to `open-sse/utils/sessionManager.js` (client session id → assistant-text fingerprint → `""`).
- [x] T008 [US1] In `open-sse/services/responseCache.js`, add `x-9router-cache-model` and `x-9router-cache-provider` from the entry's `model`/`provider` in `buildCachedStreamResponse` and `buildCachedJsonResponse` (contract: `contracts/cache-hit-headers.md`).
- [x] T009 [US1] Verify the new headers survive each hit path (`open-sse/handlers/chatCore/streamingHandler.js`, `nonStreamingHandler.js`, `sseToJsonHandler.js`) and add passthrough if a handler rebuilds headers; run T003–T005.

**Checkpoint**: US1 works alone: cross-session collisions are gone and hits are attributable.

---

## Phase 4: User Story 2 - Semantic reuse never crosses models, prompts or tenants (Priority: P1)

**Goal**: A similar-prompt hit requires the same model, system prompt and tenant in every scope.

**Independent Test**: A cached answer for model X / system prompt A is never served to model Y or system prompt B under `global`.

### Tests for User Story 2 ⚠️ (write first, must fail)

- [x] T010 [P] [US2] In `tests/unit/response-cache-semantic-safety.test.js`, add a case: entry cached for model X, similar request for model Y under `cacheScope: "global"` ⇒ `getCachedResponseAsync` returns `null`.
- [x] T011 [US2] In `tests/unit/response-cache-semantic-safety.test.js`, add a case: entry cached with `tenantId` A, similar request with `tenantId` B under `global` and `cross-provider` ⇒ `null`.
- [x] T012 [US2] In `tests/unit/response-cache-semantic-safety.test.js`, add a case: entry stored with an empty `systemHash` is never returned by semantic matching.

### Implementation for User Story 2

- [x] T013 [US2] In `open-sse/services/responseCache.js`, rewrite `matchesSemanticScope`: require `sourceFormat`, non-empty equal `systemHash`, equal `model` and equal `tenantId` in every scope; compare `provider` only for `per-identity`/`per-model`. (satisfies T010–T012)
- [x] T014 [US2] In `open-sse/services/responseCache.js` `getCachedResponseAsync`, pass `model`, `systemHash` and `tenantId` from the semantic context into `l2Store.listSemanticCandidates`.
- [x] T015 [P] [US2] In `src/lib/db/repos/responseCacheRepo.js` `listL2SemanticCandidates`, add optional `model`/`systemHash` SQL filters (applied before `LIMIT`).
- [x] T016 [P] [US2] In `src/lib/cache/postgresResponseCacheStore.js` `listSemanticCandidates`, add the same optional filters.
- [x] T016b [US2] In `tests/unit/response-cache-semantic-safety.test.js`, install an in-memory L2 adapter via `installResponseCacheStore({ get, set, listSemanticCandidates })`, seed an entry for model X, query a similar prompt for model Y, and assert `null` plus that the adapter received the `model`/`systemHash` filters (FR-008, cross-process isolation).

**Checkpoint**: US2 works alone: semantic hits cannot cross model/system prompt/tenant.

---

## Phase 5: User Story 3 - Changing scope never serves entries from the old scope (Priority: P2)

**Goal**: The scope is versioned into the key, so a runtime scope change invalidates old entries immediately.

**Independent Test**: An entry cached under `global` misses after switching to `per-identity` (and after switching back).

### Tests for User Story 3 ⚠️ (write first, must fail)

- [x] T017 [P] [US3] In `tests/unit/response-cache.test.js`, add a case: identical request under `global` vs `per-identity` ⇒ different keys; same scope ⇒ equal keys.
- [x] T018 [P] [US3] In `tests/unit/chatcore-response-cache.test.js`, add a case: request cached under `global`, override switched to `per-identity`, identical request ⇒ `miss`; switch back to `global` ⇒ still `miss`.

### Implementation for User Story 3

- [x] T019 [US3] In `open-sse/config/responseCacheConfig.js` export `KEY_ENVELOPE_VERSION` and `cacheKeyVersion(scope)`; in `open-sse/services/responseCache.js` `buildKeyEnvelope` set `v: cacheKeyVersion(scope)` from `resolveEffectiveCachePolicy` instead of the constant `2` (depends on T002; satisfies T017/T018).

**Checkpoint**: US3 works alone: no stale-scope replay.

---

## Phase 6: User Story 4 - Deliberate sharing stays possible (Priority: P2)

**Goal**: Broad scopes remain available but are visibly risky, and bypass never reads or writes.

**Independent Test**: Dashboard warns on sharing scopes; a bypass request leaves no entry behind.

### Tests for User Story 4 ⚠️ (write first, must fail)

- [x] T020 [P] [US4] In `tests/unit/response-cache.test.js`, add a case: a request with `x-9router-cache-bypass: 1` is never stored (repeat without the header misses), in addition to the existing bypass-read assertions.

### Implementation for User Story 4

- [x] T021 [US4] In `src/app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js`, render an inline warning under the Cache Scope selector. Exact copy: `per-model` (mild) → "Entries are shared across accounts for the same model."; `cross-provider` → "Entries are shared across accounts and providers. Only use when the same model answers through multiple providers."; `global` → "Entries are shared across accounts, providers AND models. A request can be answered by a different model's cached response." `per-identity` shows no warning and stays the listed default.

**Checkpoint**: All four stories are functional independently.

---

## Phase 7: Polish & Cross-Cutting Concerns

- [x] T022 Run the five cache suites plus `npx eslint open-sse/services/responseCache.js open-sse/config/responseCacheConfig.js open-sse/handlers/chatCore.js src/lib/db/repos/responseCacheRepo.js src/lib/cache/postgresResponseCacheStore.js "src/app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js"`.
- [x] T023 Execute `specs/032-response-cache-session-isolation/quickstart.md` against the already-running instance on `127.0.0.1:20128` (do not start a new port), including the `x-9router-cache-bypass: 1` probe *(verified 2026-12-30: bypass header `x-9router-cache: bypass`; scope switch `global` -> `per-identity` misses old entry, `sessA` hits `l1`, `sessB` misses; restored `global`; note: under `global` with `semanticEnabled: true`, `sessB` hit `semantic` layer)*.
- [x] T024 [P] Update the response-cache section of `README.md` to document session isolation, scope versioning and the provenance headers.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (T001)**: starts immediately.
- **Foundational (T002)**: after T001; blocks US1 and US3 (both edit `buildKeyEnvelope`).
- **US1 (T003–T009)**: after T002. MVP.
- **US2 (T010–T016)**: after T001; independent of US1/US3 in the semantic path, but shares `open-sse/services/responseCache.js` with them, so it runs after US1 in a single-writer sequence.
- **US3 (T017–T019)**: after T002 and after US1's edits to `buildKeyEnvelope` (same function).
- **US4 (T020–T021)**: after T001; independent files (`ResponseCacheCard.js`, tests).
- **Polish (T022–T024)**: after all desired stories.

### Story Dependencies

- US1: none beyond Foundational.
- US2: none beyond Setup (mergeable independently; file-conflict serialization only).
- US3: depends on US1's envelope edit in the same function.
- US4: none.

### Within Each Story

Tests first (must fail) → implementation → run the story's tests.

### Parallel Opportunities

- T003 in parallel with US2 test tasks; T004 and T005 share one file → run sequentially.
- T010 first; T011 and T012 follow sequentially (same file).
- T015 and T016 in parallel (two store adapters).
- T017/T018 in parallel with T020.
- T024 in parallel with T022.

---

## Parallel Example: User Story 2

```text
T010 semantic model-mismatch test  (tests/unit/response-cache-semantic-safety.test.js)
T011 semantic tenant-mismatch test (same file → sequential with T010)
T015 L2 SQL filter                (src/lib/db/repos/responseCacheRepo.js)      [P]
T016 Postgres SQL filter          (src/lib/cache/postgresResponseCacheStore.js) [P]
```

---

## Implementation Strategy

### MVP First (US1)

1. T001 baseline → T002 envelope refactor.
2. T003–T005 tests (fail) → T006–T009 implementation.
3. Stop and validate US1 via `tests/unit/chatcore-response-cache.test.js`.

### Incremental Delivery

1. US1 (session isolation + provenance) → validate → usable.
2. US2 (semantic isolation) → validate → removes the "3 ms stale answer" path.
3. US3 (scope versioning) → validate → scope changes are trustworthy.
4. US4 (warning + bypass write guarantee) → validate → polish.
5. T022–T024 final gate.

---

## Notes

- All key-related tasks serialize on `open-sse/services/responseCache.js` (one writer).
- No storage migration: scope versioning makes old entries unreachable naturally.
- Live checks reuse the running dev instance (port 20128); never start a second port.

---

## Post-ship addendum (2026-12-18): Cross-model `global` replay envelope metadata

**Context**: Live verification after the CommandCode `reasoning_content` fix re-confirmed the 032 US3 / `global`-scope edge. Under `cacheScope: global`, an identical prompt can replay a stored entry produced by another model/provider: the body was stored byte-identical to the producer, so the replayed OpenAI envelope still carried the ORIGINAL producer `model`/`id` (observed: a `cmc/stealth/crux-alpha:free` request replayed a `deepseek/deepseek-v4-flash` body in 0.0s). T008 already exposes the true producer via `x-9router-cache-model` / `x-9router-cache-provider` response headers, but the SDK-read body fields were wrong. Same-model, `per-identity`, and `per-model` hits were already isolated and must remain byte-identical.

- [x] T025 [US3] In `open-sse/services/responseCache.js`, add `crossModelReplay(cached, requestedModel)` (producer = `cached.model || cached.body.model`; rewrite only when both are present and differ) plus a format-aware `replayIdForFormat` (`msg-cache-` / `resp-cache-` / `chatcmpl-cache-`). `buildCachedJsonResponse(cached, requestedModel)` now clones the stored JSON body immutably and rewrites top-level `model` to the current upstream model and `id` to a fresh cache replay id — the shared stored entry and its producer identity are never mutated. `buildCachedStreamResponse(cached, sourceFormat, requestedModel)` overrides the replayed SSE `model`/`id` the same way. Same-model hits and calls without `requestedModel` return `null` replay and stay byte-identical. `open-sse/handlers/chatCore.js` passes the current upstream `model` into both stored-HIT builders (`buildCachedJsonResponse` / `buildCachedStreamResponse`). Producer observability headers `x-9router-cache-model` / `x-9router-cache-provider` are intentionally preserved. Tests: `tests/unit/response-cache-cross-model-replay.test.js` (JSON + SSE cross-model rewrite, no stored-entry mutation, producer headers kept, same-model/no-arg no-op).
