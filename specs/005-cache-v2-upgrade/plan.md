# Implementation Plan: Cache v2 Upgrade (Prompt Cache Optimization & Response Cache v2)

**Branch**: `005-cache-v2-upgrade` | **Date**: 2026-12-07 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/005-cache-v2-upgrade/spec.md`

## Summary

Upgrade 9Router's two-layer caching architecture without breaking existing behavior:
- **Gói A (Prompt Cache Optimization):** Stop dynamic token-saver injections (`systemInject.js`, `caveman.js`) and sliding-window folding (`contextBudget.js`) from mutating already-cached KV prefixes across turns; preserve and auto-inject `prompt_cache_key` for OpenAI/Responses; auto-anchor `cache_control` for OpenRouter Claude/Gemini and non-passthrough Claude targets; and map cache usage fields in `commandcode`.
- **Gói B (Response Cache v2):** Add `stream: true` non-tool capture + synthetic SSE replay, in-flight Singleflight request coalescing, Hybrid L1 (RAM) + L2 (SQLite `responseCache` table via injected store adapter), configurable ignored body fields (`user`, `metadata`, `prompt_cache_key`), per-request `no-cache` / `x-9router-cache-bypass` headers, observability headers (`x-9router-cache-layer`, `x-9router-cache-age`), and `savedPromptTokens` / `savedCompletionTokens` / `savedCost` telemetry in `/api/response-cache` + `ResponseCacheCard.js`.

## Technical Context

**Language/Version**: JavaScript (ESM, Node >= 22.5, Next.js 16.5.0 App Router, React 19)  
**Primary Dependencies**: None new (Node built-ins `crypto`, existing `open-sse/` utilities, `src/lib/db/` SQLite driver chain)  
**Storage**: Hybrid L1 in-memory `Map` + L2 SQLite table `responseCache` in `data.sqlite` (via `src/lib/db/migrations/004-response-cache.js` and `src/lib/db/repos/responseCacheRepo.js`)  
**Testing**: Vitest (`cd tests && npx vitest run <path>`), ESLint (`npx eslint <changed-files>`), isolated Next.js build (`NEXT_DIST_DIR=.next-verify npx next build --webpack`)  
**Target Platform**: macOS / Linux server (Next.js standalone + `open-sse/` engine on port 20128)  
**Project Type**: Web app + standalone SSE/translation engine (`open-sse/` + `src/`)  
**Performance Goals**: L1 hit < 5ms, L2 SQLite hit < 20ms, zero upstream calls on hit or coalesced Singleflight waiter, zero prefix mutation within a Context Budget epoch  
**Constraints**: All cache & mutator paths MUST be fail-open; `open-sse/` MUST NOT import from `src/`; no secrets in cache keys/logs/DB; preserve backward compatibility with `003-auto-response-cache`  
**Scale/Scope**: Single-node process; L1 bounded by `maxEntries` (default 200) & `maxBodyBytes` (default 2 MiB); L2 bounded by `maxDiskBytes` (default 50 MiB, clamped `[1 MiB, 512 MiB]`)

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine** — **PASS.** All Gói A & Gói B runtime logic stays inside `open-sse/`. L2 SQLite persistence is implemented in `src/lib/db/repos/responseCacheRepo.js` and registered into `open-sse/services/responseCache.js` via `installResponseCacheStore()` inside `src/instrumentation.js` (mirroring `installCatalogSource()`). Zero `src/` imports inside `open-sse/`.
- **II. Format Fidelity Through Translators** — **PASS.** Translator updates (`openai-responses.js`, `responsesApi.js`, `openai.js`, `claude.js`, `usage.js`) use schema constants from `open-sse/translator/schema/` and `open-sse/config/`, and will be covered by fixture tests under `tests/translator/` and unit tests under `tests/unit/`.
- **III. Fail-Open, Degrade Gracefully** — **PASS.** Every cache lookup, L2 SQLite call, SSE tap/replay, Singleflight waiter, Caveman session lock, and Context Budget epoch operation catches errors and degrades to normal uncached upstream execution.
- **IV. Config-Driven, Never Hardcoded** — **PASS.** All v2 policy knobs (`streamEnabled`, `singleflightEnabled`, `l2Enabled`, `maxDiskBytes`, `ignoreFields`) live in `open-sse/config/responseCacheConfig.js` (backed by env vars + `settings` DB overrides), with no new npm dependencies.
- **V. Evidence-Verified Change (NON-NEGOTIABLE)** — **PASS.** Plan includes explicit Vitest paths, ESLint on changed files, `tests/__baseline__/verify-no-regression.mjs`, and live verification against `:20128` without opening a second server port.

**Post-Phase-1 Re-check**: Zero violations; Complexity Tracking remains empty.

## Project Structure

### Documentation (this feature)

```text
specs/005-cache-v2-upgrade/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── checklists/
│   └── requirements.md
├── contracts/
│   └── cache-v2-contract.md
└── tasks.md
```

### Source Code (repository root)

```text
open-sse/
├── config/
│   └── responseCacheConfig.js          # Extend policy with stream/singleflight/l2/maxDiskBytes/ignoreFields
├── handlers/
│   ├── chatCore.js                     # Caveman session lock, non-passthrough Claude anchor, bypass headers, Singleflight, L1/L2 + stream replay
│   └── chatCore/
│       ├── streamingHandler.js         # Tee/tap completed non-tool SSE stream into responseCache
│       ├── nonStreamingHandler.js      # Pass usage + cost when storing responseCache entry
│       └── sseToJsonHandler.js         # Pass usage + cost when storing responseCache entry
├── rtk/
│   └── systemInject.js                 # Append dynamic blocks AFTER last cache_control breakpoint
├── services/
│   ├── contextBudget.js                # Add epoch/watermark batch folding per session
│   └── responseCache.js                # L1+L2 adapter, Singleflight, SSE replay builder, ignoreFields, savings telemetry
└── translator/
    ├── concerns/usage.js               # Map commandcode cache fields
    ├── formats/
    │   ├── claude.js                   # Preserve static prefix breakpoint before trailing dynamic blocks
    │   ├── openai.js                   # OpenRouter Claude/Gemini cache_control helper
    │   └── responsesApi.js             # Preserve prompt_cache_key for compatible upstreams
    └── request/
        └── openai-responses.js         # Preserve/inject prompt_cache_key

src/
├── instrumentation.js                  # Register responseCacheRepo store adapter on server boot
├── lib/db/
│   ├── migrations/
│   │   ├── index.js                    # Register 004-response-cache
│   │   └── 004-response-cache.js       # NEW: responseCache SQLite table + indexes
│   └── repos/
│       └── responseCacheRepo.js        # NEW: L2 get/set/delete/clear/stats + LRU disk cap enforcement
├── app/api/response-cache/route.js     # Extend PATCH/GET/DELETE for v2 policy + L2 + savings telemetry
└── app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js  # Display L1/L2, Singleflight, Tokens/Cost Saved + v2 controls

tests/
├── translator/                         # Fixture tests for prompt_cache_key & OpenRouter cache_control
└── unit/
    ├── prompt-cache-stability.test.js  # NEW: post-breakpoint inject, Caveman session lock, ContextBudget epochs
    ├── response-cache.test.js          # Extend: ignoreFields, SSE replay, Singleflight, L2 adapter, savings
    └── chatcore-response-cache.test.js # Extend: stream hit/miss, bypass headers, Singleflight, savings
```

**Structure Decision**: Engine logic stays under `open-sse/` (Principle I); SQLite persistence lives in `src/lib/db/migrations/` + `src/lib/db/repos/` and is wired at boot via `src/instrumentation.js`; dashboard controls extend the existing `/api/response-cache` + `ResponseCacheCard.js`.

## Complexity Tracking

> No constitution violations. Table intentionally empty.

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| — | — | — |
