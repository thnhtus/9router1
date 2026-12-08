# Tasks: Cross-Provider & Global Cache Scope

- [ ] T001 Expand `VALID_CACHE_SCOPES` in `open-sse/config/responseCacheConfig.js` to include `cross-provider` and `global`
- [ ] T002 Update `normalizeBody` and `buildResponseCacheKey` in `open-sse/services/responseCache.js` for `cross-provider` and `global` scopes
- [ ] T003 Update `cacheBody` selection in `open-sse/handlers/chatCore.js` to use pre-translation `body` when `cacheScope` is `cross-provider` or `global`
- [ ] T004 Expand `VALID_SCOPES` in `src/app/api/response-cache/route.js`
- [ ] T005 Add `Cross Provider` and `Global` options in `src/app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js`
- [ ] T006 Add unit tests in `tests/unit/response-cache-v3.test.js` and verify with Vitest, ESLint, `npm run build`, and live server on port `20128`
