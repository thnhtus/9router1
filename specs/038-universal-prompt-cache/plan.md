# Implementation Plan: Universal Prompt Cache Orchestration

**Branch**: `038-universal-prompt-cache` | **Date**: 2026-12-18 | **Spec**: [spec.md](./spec.md)

## Summary

9Router currently has caching capabilities scattered across multiple independent modules: provider capability registry (`open-sse/providers/capabilities.js`), native cache adapter (`open-sse/translator/concerns/cacheAnchor.js`), exact response cache (`open-sse/services/responseCache.js`), semantic cache (opt-in in `responseCache.js`), and cache storage backends (SQLite/Postgres/Redis via `src/lib/cache/` and `src/lib/db/repos/responseCacheRepo.js`). There is no single orchestration layer that automatically selects the optimal caching strategy per provider/model.

Universal Prompt Cache introduces a thin façade (`UniversalPromptCache`) that sits in the request pipeline and routes each request to the best available strategy based on provider capability metadata. The façade enforces: (1) prefer provider-native caching when available, (2) fall back to exact response cache for deterministic non-tool requests, (3) enable prefix caching for shared conversation prefixes, (4) keep semantic cache opt-in and disabled by default for coding workflows, (5) fail-open on any cache backend error, (6) report hit/miss, token savings, and cost savings per model/provider.

## Technical Context

**Language/Version**: JavaScript (ESM), Node.js 22+; Next.js 16 app shell (`src/`) around the standalone `open-sse/` engine.

**Primary Dependencies**:
- `open-sse/providers/capabilities.js` — `getCacheCapability(provider, model)`, `PROVIDER_CACHE` registry
- `open-sse/translator/concerns/cacheAnchor.js` — `applyPromptCachePolicy`, `resolvePromptCachePolicy`
- `open-sse/services/responseCache.js` — exact response cache (L1 Map, L2 SQLite/Postgres/Redis, scope rules, tool-call safety, semantic matching)
- `open-sse/config/responseCacheConfig.js` — scope enum, key-version, TTL constants
- `open-sse/handlers/chatCore.js` — request pipeline entry point, passes session id
- `src/lib/db/repos/responseCacheRepo.js` — L2 semantic candidate query filters
- `src/lib/cache/postgresResponseCacheStore.js` — Postgres backend
- Dashboard: `src/app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js`

**Storage**: L1 in-process `Map` (`globalThis` state); L2 SQLite table `responseCache` (default) or Postgres/Redis through store adapters; shared across processes pointing at the same database.

**Testing**: Vitest unit suites under `tests/unit/` (`response-cache.test.js`, `response-cache-v3.test.js`, `response-cache-v4.test.js`, `response-cache-semantic-safety.test.js`, `chatcore-response-cache.test.js`).

**Target Platform**: Local/self-hosted gateway server (macOS/Linux) serving OpenAI-compatible HTTP.

**Project Type**: Single project — engine (`open-sse/`) + web app (`src/`).

**Performance Goals**: Cache hit path stays O(1) for exact lookups; context fingerprint computation ≤ 50 ms p99; exact cache resolution ≤ 5 ms p99; semantic scan stays bounded (L1 entries within TTL, L2 candidates capped at existing 100–200 limit) and must not add noticeable latency to a miss.

**Constraints**: Constitution gates apply (fail-open cache, config-driven constants, no dashboard state in `open-sse/`, evidence-verified tests). Existing behavior for tool-bearing requests and format fidelity must not regress. Streaming responses excluded from exact response cache. Explicit context cache (Gemini `cachedContents` API) is Phase 2+.

**Scale/Scope**: A handful of concurrent sessions per operator, dozens of providers/models, L1 ≤ 200 entries by default, L2 up to 50 MB by default.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Status |
|-----------|------|--------|
| I. Provider-Agnostic Engine | All engine changes stay in `open-sse/`; dashboard reporting lives only in `src/`; no Next.js import in `open-sse/`. UniversalPromptCache façade lives in `open-sse/services/`. | PASS |
| II. Format Fidelity Through Translators | No translator change required; `sourceFormat` stays in the key so replayed bodies keep the client's format. Prefix cache key includes `sha256(system)` and `sha256(tools)` which are format-agnostic. | PASS |
| III. Fail-Open, Degrade Gracefully | UniversalPromptCache wraps all strategy selection in try/catch; on any error it returns `null` strategy and the request proceeds without caching. Cache backend failures log warning only. | PASS |
| IV. Config-Driven, Never Hardcoded | Strategy precedence, TTL tiers, scope enum, key version, fingerprint component names all live in `responseCacheConfig.js`. No new hardcoded values. | PASS |
| V. Evidence-Verified Change | Each strategy selection path is covered by a Vitest case in `tests/unit/` reproducing the expected strategy first, then passing. Live verification against port 20128. | PASS |

## Project Structure

### Documentation (this feature)

```text
specs/038-universal-prompt-cache/
├── spec.md
├── plan.md              # this file
├── research.md          # Phase 0
├── data-model.md        # Phase 1
├── quickstart.md        # Phase 1
├── contracts/
│   ├── cache-strategy-selection.md
│   └── cache-metrics-reporting.md
└── tasks.md             # created later by /speckit.tasks
```

### Source Code (repository root)

```text
open-sse/
├── config/responseCacheConfig.js          # scope enum, key-version, TTL tiers, fingerprint components
├── services/
│   ├── universalPromptCache.js            # NEW: façade orchestrating strategy selection
│   ├── responseCache.js                   # exact response cache (extended for new key envelope)
│   └── cacheMetrics.js                    # NEW: hit/miss, token savings, cost savings aggregation
├── translator/concerns/cacheAnchor.js     # native cache adapter (unchanged, called by façade)
├── providers/capabilities.js              # getCacheCapability, PROVIDER_CACHE registry (unchanged)
├── handlers/chatCore.js                   # integrates UniversalPromptCache into request pipeline
└── handlers/chatCore/{streamingHandler,nonStreamingHandler,sseToJsonHandler}.js  # hit/miss headers

src/
├── lib/db/repos/responseCacheRepo.js       # L2 candidate query filters for new fingerprint components
├── lib/cache/postgresResponseCacheStore.js
└── app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js  # cache metrics display

tests/unit/
├── universal-prompt-cache.test.js          # NEW: façade strategy selection
├── response-cache.test.js                  # extended for new key envelope
├── cache-metrics.test.js                   # NEW: metrics aggregation
└── chatcore-response-cache.test.js         # extended for integration
```

**Structure Decision**: Single-project layout. Engine behavior changes are confined to `open-sse/`; persistent-store filtering changes live in `src/lib/`; dashboard metrics display lives in `src/app/`. Tests are Vitest files under `tests/unit/`, which already import the engine modules directly.

## Complexity Tracking

No constitution violations. No extra projects or patterns are introduced.

---

## Phase 0: Research (Output: `research.md`)

**Unknowns to resolve** (from Technical Context above):

1. **Strategy selection algorithm** — How to compose the decision tree: provider capability → native cache type (Anthropic marker, OpenAI auto, Gemini implicit) → exact response cache → prefix cache → semantic cache (opt-in). Research existing precedence in `resolvePromptCachePolicy` and `PROVIDER_CACHE` registry.

2. **Composite fingerprint computation** — Performance of `sha256(system) + sha256(tools) + sha256(conversationPrefix)` at p99 ≤ 50 ms. Research streaming vs non-streaming conversation prefix extraction; existing `normalizeForCacheKey` in `responseCache.js`.

3. **Cache key envelope migration** — Existing L2 entries use old key shape (scope + sourceFormat + systemHash). New envelope adds `provider`, `model`, `tenantId`, and the three sha256 components. Migration strategy: versioned key (`keyVersion` in config) so old entries are never hit after upgrade.

4. **Metrics aggregation design** — Per-model/provider hit ratio, token savings, cost savings. Research existing usage tracking in `src/lib/usageDb.js` and `src/lib/usageDb.ts` for cost model integration.

5. **Dashboard metrics card** — Extend `ResponseCacheCard.js` to show hit ratio, token savings, cost savings per model/provider. Research existing dashboard data flow from API to component.

**Dependencies to research**:
- `better-sqlite3` / `node:sqlite` driver fallback chain in `src/lib/db/driver.js` for new query filters.
- Existing semantic matching logic in `responseCache.js` (`matchesSemanticScope`, `semanticMatchThreshold`).
- Provider capability registry structure: `cache: { native: true, type: 'marker' | 'auto' | 'implicit', markerField?: string }`.

**Tasks**:
- Task R1: Research strategy selection algorithm (read `cacheAnchor.js`, `capabilities.js`, `responseCacheConfig.js`)
- Task R2: Research composite fingerprint performance (benchmark sha256 on typical system/tool/conversation sizes)
- Task R3: Research cache key envelope migration (read `responseCacheRepo.js`, `responseCacheConfig.js`)
- Task R4: Research metrics aggregation (read `usageDb.js`, `usageDb.ts`, `ResponseCacheCard.js`)
- Task R5: Research dashboard data flow (trace API route → component)

## Phase 1: Design & Contracts (Outputs: `data-model.md`, `contracts/*`, `quickstart.md`)

### Entities for `data-model.md`

1. **CacheStrategy** — Enum: `NATIVE`, `EXACT`, `PREFIX`, `SEMANTIC`, `NONE`. Fields: `provider`, `model`, `capability`, `selectedAt`.
2. **CacheEntry** — Key: composite fingerprint (6 components). Value: response body + metadata. Fields: `tier` (exact/prefix/semantic), `ttlMs`, `createdAt`, `accessCount`, `provider`, `model`, `tenantId`, `systemHash`, `toolsHash`, `conversationPrefixHash`, `sourceFormat`, `scope`, `keyVersion`.
3. **ProviderCapability** — From registry: `native`, `type`, `markerField`, `supportedModels[]`.
4. **CacheMetrics** — Aggregated: `model`, `provider`, `hitCount`, `missCount`, `tokenSavings`, `costSavings`, `p99LatencyMs`, `windowStart`, `windowEnd`.
5. **InvalidationEvent** — `component` (system|tools|conversationPrefix), `oldHash`, `newHash`, `affectedEntryCount`.

### Contracts for `/contracts/`

1. **`cache-strategy-selection.md`** — Interface: `selectStrategy(requestContext, providerCapability) → CacheStrategy`. Request context: `{ provider, model, tenantId, sessionId, systemPrompt, tools, messages, isStreaming, hasToolCalls }`. Returns strategy + metadata (native marker position, prefix hash, etc.).
2. **`cache-metrics-reporting.md`** — Interface: `recordMetrics(metric: CacheMetrics)`, `aggregateMetrics(window: 'hour' | 'day' | 'model' | 'provider') → CacheMetrics[]`. Dashboard API: `GET /api/v1/cache/metrics?groupBy=model|provider&window=1h|24h`.

### Quickstart validation scenarios for `quickstart.md`

1. **Scenario 1**: Send request to Anthropic → verify native prompt cache marker added in upstream request → verify response includes `x-cache-strategy: NATIVE` header.
2. **Scenario 2**: Send request to OpenAI → verify no marker needed, response includes `x-cache-strategy: NATIVE` (auto).
3. **Scenario 3**: Send request to provider without caching → send identical request again → verify `x-cache-strategy: EXACT` and `x-cache-hit: true` on second request.
4. **Scenario 4**: Multi-turn conversation with stable system/tools → verify later turns show `x-cache-strategy: PREFIX` and only changing tokens counted.
5. **Scenario 5**: Request with tool calls → verify `x-cache-strategy: NONE` (or EXACT but no reuse on repeat).
6. **Scenario 6**: Read dashboard `/api/v1/cache/metrics?groupBy=model` → verify hit ratio, token savings, cost savings returned.
7. **Scenario 7**: Change system prompt mid-conversation → verify cache invalidation (no stale hit).
8. **Scenario 8**: Simulate cache backend failure (stop DB) → verify request succeeds without caching, warning logged.

---

## Re-evaluation Gate

After Phase 1 design artifacts are produced, re-run the Constitution Check table above with the detailed design. Any new violation MUST be recorded in Complexity Tracking with justification.