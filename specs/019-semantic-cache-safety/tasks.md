# Tasks: Semantic Cache Safety & Accuracy

## Phase 1: Schema & L2 Persistence
- [x] T001 Create migration `src/lib/db/migrations/009-semantic-cache-safety.js` adding `systemHash TEXT DEFAULT NULL` to `responseCache` and register in `src/lib/db/migrations/index.js`.
- [x] T002 Update `src/lib/db/repos/responseCacheRepo.js` (`getL2CachedResponse`, `setL2CachedResponse`, `listL2SemanticCandidates`) to store and return `systemHash`.

## Phase 2: Core Semantic Cache Fixes (`open-sse/services/responseCache.js`)
- [x] T003 Add `extractSystemHash(body)` and update `extractPromptText(body)` to exclude system prompts and take tail 8,000 chars of non-system messages.
- [x] T004 Upgrade `SEMANTIC_DIMS` to `2048` and remove char 3-gram hashing in `computeTextEmbedding`.
- [x] T005 Update `isSemanticEligible(body, policy)` to reject tool requests (ignoring `allowToolRequests`) and multi-turn conversations (`> 2` non-system messages).
- [x] T006 Update `matchesSemanticScope`, `getCachedResponseAsync`, and `recordCachedResponse` to enforce `systemHash` matching and return `key` on semantic hits.

## Phase 3: ChatCore Integration & Observability
- [x] T007 Update `open-sse/handlers/chatCore.js` to pass `systemHash` to `getCachedResponseAsync` and log `semanticScore` + `matchedCacheKey` in `saveRequestDetail`.
- [x] T008 Update `nonStreamingHandler.js`, `streamingHandler.js`, and `sseToJsonHandler.js` to pass `systemHash` to `recordCachedResponse`.

## Phase 4: Verification
- [x] T009 Add `tests/unit/response-cache-semantic-safety.test.js` covering incident replay, `systemHash` isolation, tail `extractPromptText`, 2048-dim collision resistance, tool/multi-turn gating, and L2 `systemHash` + `key`/`semanticScore` return.
- [x] T010 Run full response-cache unit test suite with Vitest and verify all 43 tests pass.
