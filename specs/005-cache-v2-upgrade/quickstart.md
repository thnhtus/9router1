# Quickstart & Verification Guide: Cache v2 Upgrade

**Feature**: `005-cache-v2-upgrade` | **Date**: 2026-12-07

## 1. Automated Verification

```bash
# Run targeted unit & translator tests
cd tests && npx vitest run \
  unit/prompt-cache-stability.test.js \
  unit/response-cache.test.js \
  unit/chatcore-response-cache.test.js \
  unit/cached-token-e2e.test.js

# Run ESLint on all changed files
npx eslint open-sse/config/responseCacheConfig.js open-sse/services/responseCache.js \
  open-sse/services/contextBudget.js open-sse/rtk/systemInject.js \
  open-sse/handlers/chatCore.js src/lib/db/repos/responseCacheRepo.js \
  src/app/api/response-cache/route.js \
  src/app/\(dashboard\)/dashboard/usage/components/ResponseCacheCard.js

# Verify isolated production build (do not overwrite running .next/)
NEXT_DIST_DIR=.next-verify npx next build --webpack && rm -rf .next-verify
```

## 2. Live Smoke Verification (Port 20128)

1. **Enable Response Cache v2** via Dashboard (`/dashboard/usage?tab=cache`) or `PATCH /api/response-cache`:
   ```bash
   curl -s -X PATCH http://127.0.0.1:20128/api/response-cache \
     -H "Content-Type: application/json" \
     -d '{"enabled":true,"streamEnabled":true,"singleflightEnabled":true,"l2Enabled":true}'
   ```
2. **Verify Streaming Replay (`stream: true` non-tool):**
   - Send identical `stream: true` request twice to `POST /v1/chat/completions`.
   - 1st response: `x-9router-cache: miss`, normal SSE chunks.
   - 2nd response: `x-9router-cache: hit`, `x-9router-cache-layer: l1`, synthetic SSE chunks + `[DONE]`.
3. **Verify Bypass Header:**
   - Resend with `-H "Cache-Control: no-cache"` → `x-9router-cache: bypass`.
4. **Verify L2 Persistence & Savings Telemetry:**
   - Check `GET /api/response-cache` shows `l2Size >= 1`, `savedPromptTokens > 0`, `savedCost >= 0`.
   - After server restart (L1 empty), resend same request → `x-9router-cache: hit`, `x-9router-cache-layer: l2`.
   - Run `DELETE /api/response-cache` → `size === 0` and `l2Size === 0`.
