# Implementation Plan: Cache v4 — Semantic Cache, Route Rules, Pattern Masking & Distributed L2

**Branch**: `016-cache-v4-enterprise` | **Date**: 2026-12-08 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/016-cache-v4-enterprise/spec.md)

## Summary

Implement Cache v4 in 4 clean, fail-open layers:
1. **Migration `008-response-cache-v4.js`**: Add `embedding TEXT DEFAULT NULL` and `promptText TEXT DEFAULT NULL` to `responseCache`.
2. **Engine (`open-sse/`)**:
   - `responseCacheConfig.js`: Add `maskPatterns`, `routeRules`, `semanticEnabled`, `semanticThreshold`, `l2Backend`, `redisUrl`.
   - `responseCache.js`: Add `applyMaskPatterns` in `normalizeBody`, `resolveEffectiveCachePolicy`, zero-dependency sparse trigram+token `computeTextEmbedding` + `cosineSimilarity` (plus `installSemanticEmbedder` hook), and `semantic` fallback lookup in `getCachedResponseAsync`.
   - `chatCore.js`: Pass `{ provider, model, endpoint }` context to `shouldBypassResponseCache`, `buildResponseCacheKey`, `getCachedResponseAsync`, and `recordCachedResponse`.
3. **Distributed L2 (`src/lib/cache/redisResponseCacheStore.js`) & `src/instrumentation.js`**:
   - Zero-dependency RESP2 client over `node:net` / `node:tls` implementing the `installResponseCacheStore` contract, selectable via `l2Backend: "redis"` + `redisUrl` with fail-open fallback.
4. **API & Dashboard UI**:
   - Update `/api/response-cache`, `/api/settings`, and `ResponseCacheCard.js` with controls for Semantic Cache, Pattern Masking, Route Rules, and L2 Backend.

## Constitution Check

- **I. Provider-Agnostic Engine**: PASS — All keygen, masking, rule matching, and semantic vector logic stays in `open-sse/`.
- **II. Format Fidelity**: PASS — Semantic lookup still isolates by `sourceFormat`.
- **III. Fail-Open**: PASS — Invalid regexes, corrupt embeddings, and unreachable Redis all fail open.
- **IV. Config-Driven / Zero New Deps**: PASS — Uses only Node built-ins (`node:net`, `node:tls`, `node:crypto`, `node:zlib`).
- **V. Evidence-Verified**: PASS — Covered by Vitest, ESLint, and `npm run build`.
