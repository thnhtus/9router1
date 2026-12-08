# Tasks: Tool-Schema Request Caching & Prompt Cache Auto-Anchor Control

- [ ] T001 Add `allowToolRequests` and `autoPromptCache` to `open-sse/config/responseCacheConfig.js`
- [ ] T002 Update `requestHasToolSignals`, `shouldBypassResponseCache`, and `getResponseCacheStats` in `open-sse/services/responseCache.js`
- [ ] T003 Gate `anchorClaudeCache` / `anchorOpenRouterCache` / `prompt_cache_key` on `autoPromptCache` in `open-sse/handlers/chatCore.js`
- [ ] T004 Expose `allowToolRequests` and `autoPromptCache` in `src/app/api/response-cache/route.js` and `src/app/api/settings/route.js`
- [ ] T005 Add `Cache Tool Requests` and `Auto Prompt Cache` toggles in `src/app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js`
- [ ] T006 Add integration tests in `tests/unit/chatcore-response-cache.test.js`, run Vitest, ESLint, and `npm run build`
