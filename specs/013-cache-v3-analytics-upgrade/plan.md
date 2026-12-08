# Implementation Plan: Cache Tab & Response Cache v3 Upgrade

**Branch**: `013-cache-v3-analytics-upgrade` | **Date**: 2026-12-08 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/013-cache-v3-analytics-upgrade/spec.md)

**Input**: Feature specification from `/specs/013-cache-v3-analytics-upgrade/spec.md`

## Summary

Upgrade `/dashboard/usage?tab=cache` across both subsystems:
1. **Prompt Cache Analytics**: Compute net financial savings (`totalPromptCacheSavings` and per-dimension `promptCacheSavings`) in `usageRepo.js` using `pricingRepo` + `open-sse/providers/pricing.js` and surface them in `CacheTab.js`.
2. **Response Cache v3**: Persist hourly telemetry (`responseCacheTelemetry` table) with period filtering, compute accurate `savedCost` (including singleflight), add `per-model` vs `per-identity` cache scope, add streaming singleflight coalescing, compress L2 SQLite payloads with `node:zlib` gzip, and add a Cache Inspector + selective invalidation API/UI in `ResponseCacheCard.js`.

## Technical Context

**Language/Version**: JavaScript (ES Modules, Next.js App Router + React 19, Node >= 22.5)
**Primary Dependencies**: Next.js, SQLite (`bun:sqlite` / `better-sqlite3` / `node:sqlite` / `sql.js` via `src/lib/db/driver.js`), `node:crypto`, `node:zlib` (no new external dependencies)
**Storage**: SQLite (`responseCache`, `responseCacheTelemetry`, `usage` tables via `src/lib/db/`)
**Testing**: Vitest (`cd tests && npx vitest run ...`) + ESLint (`npx eslint ...`) + live verification on port `20128`
**Target Platform**: Node.js server / macOS & Linux local proxy
**Project Type**: Full-stack Next.js dashboard + standalone `open-sse/` proxy engine
**Performance Goals**: Zero added latency on cache bypass/miss; `<5ms` L1 hit; `<500ms` `/api/usage/stats` & `/api/response-cache` queries
**Constraints**: Strict fail-open on all cache/compression/telemetry errors; `open-sse/` must not import from `src/`
**Scale/Scope**: Single-node proxy (up to 10k L1 entries, 512MB L2 disk cap)

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine**: PASS — `open-sse/services/responseCache.js` and `open-sse/config/responseCacheConfig.js` remain independent of `src/`. L2 persistence and telemetry continue to flow through `installResponseCacheStore(adapter)` wired in `src/instrumentation.js`; cost calculation uses a pure helper or injected resolver without importing `src/lib/`.
- **II. Format Fidelity Through Translators**: PASS — No translator changes required; `buildCachedStreamResponse` continues to emit format-specific SSE frames (`OPENAI`, `CLAUDE`, `OPENAI_RESPONSES`).
- **III. Fail-Open, Degrade Gracefully**: PASS — All cache lookup, gzip compression/decompression, streaming singleflight, and telemetry writes catch errors and fall back to normal upstream execution.
- **IV. Config-Driven, Never Hardcoded**: PASS — `cacheScope` and `compressL2` are configurable via env vars, `settings` DB, and `responseCacheConfig.js`; uses Node built-in `node:zlib` (zero new dependencies).
- **V. Evidence-Verified Change**: PASS — Plan includes Vitest unit tests, `npx eslint`, and live verification against port `20128`.

## Project Structure

### Documentation (this feature)

```text
specs/013-cache-v3-analytics-upgrade/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── response-cache-api.md
└── checklists/
    └── requirements.md
```

### Source Code (repository root)

```text
open-sse/
├── config/responseCacheConfig.js        # Add cacheScope & compressL2 policy fields
├── services/responseCache.js            # Scope keygen, streaming singleflight, telemetry hooks, entry listing/invalidation
└── handlers/chatCore.js                 # Wire streaming singleflight & accurate savedCost

src/
├── instrumentation.js                   # Register extended L2 + telemetry store adapter
├── lib/db/
│   ├── migrations/
│   │   ├── 007-response-cache-v3.js     # Alter responseCache + create responseCacheTelemetry
│   │   └── index.js                     # Register migration 007
│   └── repos/
│       ├── responseCacheRepo.js         # Gzip L2, telemetry buckets, listEntries, deleteByFilter
│       └── usageRepo.js                 # Compute promptCacheSavings per dimension & total
└── app/
    ├── api/response-cache/
    │   ├── route.js                     # Support period query + cacheScope/compressL2 PATCH
    │   └── entries/route.js             # GET listEntries + DELETE selective invalidation
    └── (dashboard)/dashboard/usage/components/
        ├── CacheTab.js                  # Display Prompt Cache $ savings KPI & column, pass period to ResponseCacheCard
        ├── ResponseCacheCard.js         # Period sync, cacheScope/compressL2 controls, auto-refresh, Cache Inspector drawer/table
        └── ResponseCacheInspector.js    # New subcomponent for inspecting & selectively invalidating entries

tests/unit/
└── response-cache-v3.test.js            # Unit tests for scope, gzip L2, telemetry, streaming singleflight, prompt cache savings
```

**Structure Decision**: Keep engine logic in `open-sse/` and persistence/UI in `src/` following the existing adapter boundary established in `003-auto-response-cache` and `005-cache-v2-upgrade`.

## Complexity Tracking

No Constitution violations. All new capabilities reuse existing SQLite driver, pricing helpers, and `installResponseCacheStore` adapter pattern.
