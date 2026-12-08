# Implementation Plan: Cross-Provider & Global Cache Scope

**Branch**: `014-cross-provider-cache-scope` | **Date**: 2026-12-08 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/014-cross-provider-cache-scope/spec.md)

## Summary

Extend `cacheScope` from 2 options (`per-identity`, `per-model`) to 4 options (`per-identity`, `per-model`, `cross-provider`, `global`) across `open-sse/` engine, `/api/response-cache`, and `ResponseCacheCard.js`, and use the pre-translation client `body` in `chatCore.js` for `cross-provider` and `global` modes.

## Constitution Check

- **I. Provider-Agnostic Engine**: PASS — All keygen and config logic stays in `open-sse/`.
- **II. Format Fidelity**: PASS — `sourceFormat` remains part of every cache key.
- **III. Fail-Open**: PASS — Invalid scope falls back to `"per-identity"` in config, and `400` in API validation.
- **IV. Config-Driven**: PASS — Scope is stored in settings DB and `globalThis` runtime override.
- **V. Evidence-Verified**: PASS — Verified with Vitest, ESLint, `npm run build`, and live server on port `20128`.

## Source Changes

- `open-sse/config/responseCacheConfig.js`: expand `VALID_CACHE_SCOPES` to `per-identity`, `per-model`, `cross-provider`, `global`.
- `open-sse/services/responseCache.js`: update `normalizeBody` (strip `model` when `stripModel` / `global`) and `buildResponseCacheKey` (omit `provider` for `cross-provider`/`global`, omit `model` for `global`).
- `open-sse/handlers/chatCore.js`: use raw `body` instead of `translatedBody` for `cacheBody` when `cacheScope` is `cross-provider` or `global`.
- `src/app/api/response-cache/route.js`: expand `VALID_SCOPES` validation.
- `src/app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js`: add `Cross Provider` and `Global` options to `Cache Scope` `SegmentedControl`.
- `tests/unit/response-cache-v3.test.js`: add unit tests for `cross-provider` and `global` scopes.
