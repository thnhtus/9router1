# Tasks: Cache v4

- [ ] T001 Create migration `src/lib/db/migrations/008-response-cache-v4.js` (add `embedding`, `promptText` to `responseCache`) and register in `src/lib/db/migrations/index.js`
- [ ] T002 Extend `open-sse/config/responseCacheConfig.js` with `maskPatterns`, `routeRules`, `semanticEnabled`, `semanticThreshold`, `l2Backend`, `redisUrl`
- [ ] T003 Implement `applyMaskPatterns`, `resolveEffectiveCachePolicy`, sparse `computeTextEmbedding`/`cosineSimilarity`, and semantic lookup in `open-sse/services/responseCache.js`
- [ ] T004 Wire per-route context `{ provider, model, endpoint }` and `promptText` through `open-sse/handlers/chatCore.js` (and `nonStreamingHandler.js`, `streamingHandler.js`, `sseToJsonHandler.js`)
- [ ] T005 Persist `embedding` & `promptText` in `src/lib/db/repos/responseCacheRepo.js` and add `listL2SemanticCandidates`
- [ ] T006 Implement zero-dependency Redis RESP2 store adapter in `src/lib/cache/redisResponseCacheStore.js` and wire backend selection in `src/instrumentation.js` / `src/app/api/response-cache/route.js`
- [ ] T007 Update `src/app/api/response-cache/route.js`, `src/app/api/settings/route.js`, and `src/app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js` with v4 controls
- [ ] T008 Add unit tests in `tests/unit/response-cache-v4.test.js`, run Vitest, ESLint, and `npm run build`
