# Feature Specification: Cross-Provider & Global Cache Scope

**Feature Branch**: `014-cross-provider-cache-scope`

**Created**: 2026-12-08

**Status**: Draft

**Input**: User description: "Hỗ trợ cả cross-provider (cùng model/combo khác provider) và global cross-model (khác cả provider lẫn model) cho Response Cache"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Cross-Provider Same-Model / Combo Cache Sharing (Priority: P1)

As a 9Router user running multi-provider combos or routing the same model across different upstream providers (e.g., `openai` vs `openrouter`), I want a `cross-provider` cache scope so identical requests for the same model share cached responses regardless of which upstream provider serves them.

**Why this priority**: Combo fallback and multi-provider routing frequently switch upstream providers for the same logical model; sharing cache across providers prevents redundant upstream calls.

**Independent Test**: Set `cacheScope` to `cross-provider`, generate cache keys for identical client payloads routed to `provider: "openai"` and `provider: "openrouter"` with the same `model`, and verify the generated cache keys are identical.

**Acceptance Scenarios**:

1. **Given** `cacheScope` is `cross-provider`, **When** two requests have identical `model`, `sourceFormat`, and client `body` but target different `provider`s, **Then** they produce the exact same cache key and the second request hits cache.
2. **Given** `cacheScope` is `cross-provider`, **When** two requests target different `model`s, **Then** their cache keys remain distinct.

---

### User Story 2 - Global Cross-Model Cache Sharing (Priority: P1)

As a 9Router user testing or routing identical prompts across different LLMs (e.g., `gpt-4o` and `claude-sonnet-4-6`), I want a `global` cache scope so identical client prompts in the same `sourceFormat` hit cache even when `provider`, `model`, and `identity` differ.

**Why this priority**: Allows maximum cache reuse for deterministic/repeated prompts across any model or provider when explicitly opted in by the user.

**Independent Test**: Set `cacheScope` to `global`, generate cache keys for identical messages with `model: "gpt-4o"` (`provider: "openai"`) and `model: "claude-sonnet-4-6"` (`provider: "anthropic"`), and verify the generated cache keys match.

**Acceptance Scenarios**:

1. **Given** `cacheScope` is `global`, **When** two requests have identical `sourceFormat` and prompt `body` (excluding `model`) across different `provider`s and `model`s, **Then** they produce the exact same cache key and the second request hits cache.
2. **Given** `cacheScope` is `global`, **When** two requests use different `sourceFormat` (e.g. `openai` vs `claude`), **Then** their cache keys remain distinct so response replay format fidelity is preserved.

---

### User Story 3 - Dashboard Control & Raw Client Body Keying (Priority: P2)

As a dashboard user, I want to select between `Per Identity`, `Per Model`, `Cross Provider`, and `Global` directly in `ResponseCacheCard`, and have the proxy hash the original client request body (before provider-specific translation) when `cross-provider` or `global` is active.

**Why this priority**: Provider-translated request bodies differ in structure per provider; hashing the raw client body ensures cross-provider and global keys actually match in real traffic.

**Independent Test**: Switch `Cache Scope` to `Cross Provider` or `Global` in `/dashboard/usage?tab=cache`, verify `PATCH /api/response-cache` persists the setting, and verify `chatCore` passes the raw client body to `buildResponseCacheKey`.

**Acceptance Scenarios**:

1. **Given** the user opens `/dashboard/usage?tab=cache`, **When** they select `Cross Provider` or `Global` in `Cache Scope`, **Then** the setting is persisted via `/api/response-cache` and reflected immediately in `getResponseCachePolicy()`.
2. **Given** `cacheScope` is `cross-provider` or `global`, **When** a request enters `chatCore`, **Then** cache key generation uses the pre-translation client `body` rather than `translatedBody`.

---

### Edge Cases

- What happens if an invalid `cacheScope` string is passed to `/api/response-cache`? API MUST return `400` and leave runtime policy unchanged.
- What happens if `cacheScope` is `global` and `body.model` differs between two requests? `normalizeBody` MUST strip `model` in `global` mode so model name differences do not fragment the cache key.
- What happens to `sourceFormat` isolation? `sourceFormat` MUST always remain in the cache key so OpenAI clients never receive Claude-formatted cached payloads or vice versa.

## Requirements *(mandatory)*

- **FR-001**: `responseCacheConfig.js` MUST accept `cacheScope` values `"per-identity"`, `"per-model"`, `"cross-provider"`, and `"global"` (default `"per-identity"`).
- **FR-002**: `buildResponseCacheKey` MUST omit `identity` for `per-model`, omit `identity` and `provider` for `cross-provider`, and omit `identity`, `provider`, `model` (and `body.model`) for `global`, while always preserving `sourceFormat`.
- **FR-003**: `chatCore.js` MUST pass the original client `body` (before provider translation) to `shouldBypassResponseCache` and `buildResponseCacheKey` when `cacheScope` is `"cross-provider"` or `"global"`.
- **FR-004**: `/api/response-cache` `PATCH` MUST validate and persist all 4 `cacheScope` values.
- **FR-005**: `ResponseCacheCard.js` MUST expose all 4 `Cache Scope` options (`Per Identity`, `Per Model`, `Cross Provider`, `Global`).

## Success Criteria *(mandatory)*

- **SC-001**: Unit tests verify all 4 `cacheScope` behaviors (`per-identity`, `per-model`, `cross-provider`, `global`), including `body.model` stripping in `global` mode and `sourceFormat` preservation.
- **SC-002**: `npx eslint` and `npm run build` pass with 0 errors, and live `/api/response-cache` accepts and returns the new scope values.

## Assumptions

- `per-identity` remains the default scope for strict isolation; `cross-provider` and `global` are opt-in.
