# Feature Specification: Cache v4 — Semantic Cache, Route Rules, Pattern Masking & Distributed L2

**Feature Branch**: `016-cache-v4-enterprise`

**Created**: 2026-12-08

**Status**: Draft

**Input**: User description: "Nâng cấp toàn bộ 4 phần: Semantic Cache, Per-Route Cache Rules, Dynamic Pattern Masking, và Distributed L2 Adapter (Redis/Valkey)"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Dynamic Pattern Masking in Cache Key Normalization (Priority: P1)

As an operator whose clients embed volatile timestamps or UUIDs inside `system` or `messages`, I want configurable regex/preset pattern masking applied only during cache key generation, so semantically identical prompts with different timestamps or request IDs hit cache without altering the upstream payload.

**Independent Test**: Enable `iso_timestamp` and `uuid` masking, generate cache keys for two requests differing only by an ISO timestamp and UUID inside `messages[0].content`, and verify the keys match while the original request body sent upstream remains untouched.

**Acceptance Scenarios**:

1. **Given** `maskPatterns` includes `iso_timestamp` and `uuid` (or custom regex), **When** two requests differ only by timestamps/UUIDs in prompt text, **Then** `buildResponseCacheKey` produces identical keys.
2. **Given** an invalid regex pattern is configured in `maskPatterns`, **When** `buildResponseCacheKey` runs, **Then** the invalid pattern is safely ignored (fail-open).

---

### User Story 2 - Per-Route Cache Rules (Priority: P1)

As an administrator, I want to define per-model, per-provider, or per-endpoint cache rules (`bypass` or custom `scope`/`ttlMs`/`allowToolRequests`), so I can aggressively cache summarization/translation models while bypassing reasoning/coding models.

**Independent Test**: Configure a rule `{ match: { model: "gpt-4o-mini" }, action: "cache", scope: "global", ttlMs: 3600000 }` and `{ match: { model: "o3*" }, action: "bypass" }`, and verify `resolveEffectiveCachePolicy` returns the matching overrides.

**Acceptance Scenarios**:

1. **Given** a matching `bypass` rule for `model: "o3*"`, **When** a request for `o3-mini` arrives, **Then** Response Cache bypasses it (`reason: "route_rule"`).
2. **Given** a matching `cache` rule with `scope: "global"` and `ttlMs: 120000`, **When** a request matches that rule, **Then** those overrides govern key generation and TTL without affecting other models.

---

### User Story 3 - Semantic Cache Lookup (Priority: P2)

As a user running varied phrasings of the same question, I want an opt-in Semantic Cache layer (`semanticEnabled`, `semanticThreshold`) that matches incoming prompts by cosine similarity (`>= threshold`) when exact SHA-256 lookup misses, so near-identical queries still hit cache.

**Independent Test**: Enable `semanticEnabled: true` with `semanticThreshold: 0.85`, store a response for `"Explain how Response Cache works in 9Router"`, query `"Please explain how Response Cache works in 9Router?"`, and verify a semantic hit (`x-9router-cache: hit`, `x-9router-cache-layer: semantic`).

**Acceptance Scenarios**:

1. **Given** `semanticEnabled` is `true` and exact lookup misses, **When** a stored non-expired entry in the same `sourceFormat` and scope has cosine similarity `>= semanticThreshold`, **Then** it returns a cache hit with `layer: "semantic"`.
2. **Given** a request has `temperature > 0.3` or forced `tool_choice`, **When** semantic lookup is evaluated, **Then** semantic matching is skipped to avoid inaccurate hits.

---

### User Story 4 - Distributed L2 Adapter (Redis / Valkey) (Priority: P2)

As an operator scaling 9Router across multiple instances, I want a configurable L2 backend (`sqlite` default or `redis` via `redisUrl`) implementing the `installResponseCacheStore` contract with fail-open fallback, so multiple nodes can share L2 cache and telemetry.

**Independent Test**: Verify the Redis L2 adapter implements `get`, `set`, `del`, `deleteByFilter`, `listEntries`, `clear`, `stats`, `recordTelemetry`, `getTelemetry`, and fails open (returns `null` / `false`) when Redis is unreachable.

**Acceptance Scenarios**:

1. **Given** `l2Backend` is `"redis"` with an unreachable `redisUrl`, **When** cache lookup/write runs, **Then** it fails open without throwing or failing the LLM request.
2. **Given** `l2Backend` is `"sqlite"`, **When** settings are updated, **Then** SQLite L2 continues operating unchanged.

## Requirements *(mandatory)*

- **FR-001**: `responseCacheConfig.js` MUST support `maskPatterns` (array of preset names/regexes), `routeRules` (array of rule objects), `semanticEnabled` (boolean, default `false`), `semanticThreshold` (number `0.5..0.99`, default `0.92`), `l2Backend` (`"sqlite" | "redis"`, default `"sqlite"`), and `redisUrl` (string).
- **FR-002**: `normalizeBody` MUST apply `maskPatterns` only to the cloned key-generation object, never mutating the upstream request body.
- **FR-003**: `resolveEffectiveCachePolicy(ctx)` MUST evaluate `routeRules` (supporting exact and `*` wildcard matching on `provider`, `model`, `endpoint`) and override policy per request.
- **FR-004**: `responseCache.js` MUST compute deterministic sparse n-gram+token embeddings (with optional `installSemanticEmbedder(fn)` hook), store them in L1 + L2 (`embedding` column in migration `008-response-cache-v4.js`), and perform cosine-similarity lookup on exact miss when `semanticEnabled` is `true`.
- **FR-005**: `src/lib/cache/redisResponseCacheStore.js` MUST implement a zero-dependency RESP2 TCP/TLS client matching the `installResponseCacheStore` adapter contract with fail-open error handling.
- **FR-006**: `/api/response-cache`, `/api/settings`, and `ResponseCacheCard.js` MUST expose controls for `maskPatterns`, `routeRules`, `semanticEnabled`/`semanticThreshold`, and `l2Backend`/`redisUrl`.

## Success Criteria *(mandatory)*

- **SC-001**: Unit tests verify pattern masking, per-route rules (`bypass` and override), semantic cache hit/miss/threshold, and Redis adapter fail-open behavior.
- **SC-002**: `npx eslint` and `npm run build` pass with 0 errors and zero new npm dependencies.
