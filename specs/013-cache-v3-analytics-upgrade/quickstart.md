# Quickstart & Verification Guide: Cache Tab & Response Cache v3

1. **Run Unit & Integration Tests**:
   ```bash
   cd tests && npx vitest run unit/response-cache*.test.js
   ```
   (Verify no regressions against `tests/__baseline__/verify-no-regression.mjs`.)

2. **Lint**:
   ```bash
   npx eslint src/app/\(dashboard\)/dashboard/usage/ src/app/api/response-cache/ src/lib/db/repos/responseCacheRepo.js src/lib/db/repos/usageRepo.js open-sse/services/responseCache.js open-sse/config/responseCacheConfig.js open-sse/handlers/chatCore.js
   ```

3. **Live Verification (existing running server on port 20128)**:
   - Open `http://localhost:20128/dashboard/usage?tab=cache`.
   - Toggle Response Cache **Enabled**, set `cacheScope` to `per-model`, enable `Singleflight` and `Streaming Replay`.
   - Send two identical requests to `http://localhost:20128/v1/chat/completions` and inspect `x-9router-cache: hit` on the second response.
   - Verify `ResponseCacheCard` shows non-zero `Hits`, `Tokens Saved`, `Est. $ Saved`, and compression ratio; inspect entries in Cache Inspector and selectively delete by model.
