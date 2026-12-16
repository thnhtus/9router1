# Implementation Plan: Response Cache Session & Model Isolation

**Branch**: `032-response-cache-session-isolation` | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/032-response-cache-session-isolation/spec.md`

## Summary

The response cache in `open-sse/services/responseCache.js` keys entries on a normalized request body plus a scope-dependent subset of `{provider, model, identity}`. In the `global` scope (currently configured on this install: `responseCacheScope = "global"`, semantic matching on, tool requests cached) the key drops provider, model and identity entirely, so any two requests with the same normalized prompt collide across models, accounts and sessions. Semantic matching compounds this: `matchesSemanticScope()` returns `true` unconditionally for `global` after comparing only `sourceFormat` and `systemHash`, and the persistent-layer candidate query filters on `sourceFormat` alone.

The fix is a set of key and match dimensions: (1) session id always participates in the key when the request carries one, (2) semantic hits require the same model, the same system prompt and the same tenant in every scope, (3) the scope name is versioned into the key so entries written under an old scope never hit after a runtime scope change, (4) hits expose the origin model/provider, and (5) the dashboard warns on sharing scopes while `per-identity` stays the default. No new setting is introduced.

## Technical Context

**Language/Version**: JavaScript (ESM), Node.js 20+; Next.js 16 app shell (`src/`) around the standalone `open-sse/` engine.

**Primary Dependencies**: `open-sse/services/responseCache.js`, `open-sse/config/responseCacheConfig.js`, `open-sse/handlers/chatCore.js`, `open-sse/utils/sessionManager.js` (`resolveSessionId`), L2 store adapters in `src/lib/db/repos/responseCacheRepo.js` and `src/lib/cache/postgresResponseCacheStore.js`, dashboard card `src/app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js`.

**Storage**: L1 in-process `Map` (`globalThis` state, shared by all requests in one process); L2 SQLite table `responseCache` (default) or Postgres/Redis through the store adapters; shared across processes pointed at the same database.

**Testing**: Vitest unit suites under `tests/unit/` (`response-cache.test.js`, `response-cache-v3.test.js`, `response-cache-v4.test.js`, `response-cache-semantic-safety.test.js`, `chatcore-response-cache.test.js`).

**Target Platform**: Local/self-hosted gateway server (macOS/Linux) serving OpenAI-compatible HTTP.

**Project Type**: Single project — engine (`open-sse/`) + web app (`src/`).

**Performance Goals**: Cache hit path stays O(1) for exact lookups; semantic scan stays bounded (L1 entries within TTL, L2 candidates capped at the existing 100–200 limit) and must not add noticeable latency to a miss.

**Constraints**: Constitution gates apply (fail-open cache, config-driven constants, no dashboard state in `open-sse/`, evidence-verified tests). Existing behavior for tool-bearing requests and format fidelity must not regress. Entries created before the change may be stale after upgrade.

**Scale/Scope**: A handful of concurrent sessions per operator, dozens of providers/models, L1 ≤ 200 entries by default, L2 up to 50 MB by default.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Status |
|-----------|------|--------|
| I. Provider-Agnostic Engine | All engine changes stay in `open-sse/`; dashboard warning lives only in `src/`; no Next.js import in `open-sse/`. | PASS |
| II. Format Fidelity Through Translators | No translator change; `sourceFormat` stays in the key so replayed bodies keep the client's format. | PASS |
| III. Fail-Open, Degrade Gracefully | Key building already wraps in try/catch; new dimensions stay inside it. No throw path added to the request pipeline; semantic mismatch degrades to a normal upstream call. | PASS |
| IV. Config-Driven, Never Hardcoded | Scope/version constants live in `responseCacheConfig.js`; header names already defined in the cache service. No new setting (per clarification). | PASS |
| V. Evidence-Verified Change | Each fix is covered by a Vitest case in `tests/unit/` reproducing the collision first, then passing. | PASS |

## Project Structure

### Documentation (this feature)

```text
specs/032-response-cache-session-isolation/
├── spec.md
├── plan.md              # this file
├── research.md          # Phase 0
├── data-model.md        # Phase 1
├── quickstart.md        # Phase 1
├── contracts/
│   └── cache-hit-headers.md
└── tasks.md             # created later by /speckit.tasks
```

### Source Code (repository root)

```text
open-sse/
├── config/responseCacheConfig.js        # scope enum + key-version constant
├── services/responseCache.js            # key envelope, bypass, semantic scope match, hit headers
├── handlers/chatCore.js                 # passes session id into key building; hit path headers
└── handlers/chatCore/{streamingHandler,nonStreamingHandler,sseToJsonHandler}.js  # hit/miss headers

src/
├── lib/db/repos/responseCacheRepo.js     # L2 semantic candidate query filters
├── lib/cache/postgresResponseCacheStore.js
└── app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js  # scope warning

tests/unit/
├── response-cache.test.js
├── response-cache-semantic-safety.test.js
└── chatcore-response-cache.test.js
```

**Structure Decision**: Single-project layout. Engine behavior changes are confined to `open-sse/`; persistent-store filtering changes live in `src/lib/`; dashboard changes live in `src/app/`. Tests are Vitest files under `tests/unit/`, which already import the engine modules directly.

## Complexity Tracking

No constitution violations. No extra projects or patterns are introduced.
