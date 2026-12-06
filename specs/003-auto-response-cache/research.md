# Research: Automatic Response Cache

**Feature**: 003-auto-response-cache | **Date**: 2026-12-05

## 1. Hook point in the request lifecycle

- **Decision**: intercept in `open-sse/handlers/chatCore.js` after the translated upstream body is finalized (`finalBody`, ~L480-505) and BEFORE `executor.execute()`. Store on the non-streaming success path after a 2xx JSON response is assembled (the `handleNonStreamingResponse` path / its return), never on the streaming path.
- **Rationale**: `finalBody` is the exact payload sent upstream (post-translation, post-sanitize, post-thinking/sampling normalization) so the key matches real provider semantics. Placing lookup before `execute()` guarantees a HIT issues zero upstream calls (FR-002/SC-001). Non-streaming store point has the complete JSON body in hand.
- **Alternatives considered**:
  - Cache at `src/sse/handlers/chat.js`: too early (body not translated/normalized) and would couple cache to the Next route layer.
  - Cache at executor level: duplicates logic per provider (violates Principle I/IV) and misses the unified usage/logging path.
  - Stream-tee caching: possible but higher risk (partial/aborted streams, tool-call deltas) — deferred to a later feature (spec Out of Scope).

## 2. Cache key composition

- **Decision**: `sha256(stableStringify({ v:1, provider, model, sourceFormat, identity, body }))`, where:
  - `identity` = `credentials.connectionId || credentials.id || credentials.providerConnectionId || hash(credentials.apiKey||credentials.accessToken)` (identifier only, never the secret). This isolates tenants (FR-006 / clarification).
  - `body` = `finalBody` with volatile fields removed: `stream`, `stream_options`, and any per-request ephemeral id not semantically meaningful. `messages`/`input`/`contents`/`tools`/`tool_choice`/generation params kept verbatim.
  - `model`/`provider`/`sourceFormat` included explicitly (same text to different model/provider must NOT collide).
- **Rationale**: deterministic, no new dep (`node:crypto`), no secret persisted, stable across retries of the identical request. Using `finalBody` (not raw client body) means semantically-identical requests that normalize to the same upstream payload share a hit.
- **Alternatives considered**:
  - Hash raw client body only: misses provider/model routing differences and post-translation normalization.
  - Include full credentials: leaks secrets into memory key material / logs.
  - `JSON.stringify` without key sort: non-deterministic for equivalent objects — rejected; use a small stable stringify (sorted keys, shallow-recursive) in the service.

## 3. Storage & eviction

- **Decision**: in-process `Map<key, entry>` + per-entry `expiresAt` + lazy expiry on read + LRU touch + bounded eviction (delete oldest by insertion/LRU order when over `maxEntries`). Config: `RESPONSE_CACHE_ENABLED` (default `false`), `RESPONSE_CACHE_TTL_MS` (default `300000`, clamped `[1s, 24h]`), `RESPONSE_CACHE_MAX_ENTRIES` (default `200`, clamped `[1, 10000]`), `RESPONSE_CACHE_MAX_BODY_BYTES` (default `2097152` = 2 MiB, clamped `[1 KiB, 50 MiB]`).
- **Rationale**: matches existing in-memory TTL cache precedent (`open-sse/handlers/ttsProviders/elevenlabs.js` `_voicesCache`); zero deps; bounded memory (FR-009). Lazy + on-write eviction is enough for a single-node Map (no background timer needed, avoids leaks in tests).
- **Alternatives considered**:
  - SQLite persistence: survives restart and shares across instances, but needs schema/migration and invalidation complexity — out of scope for v1 (spec assumption).
  - LRU library (`lru-cache`): new dependency, violates "no new deps".
  - Unbounded Map: memory blow-up risk — rejected.

## 4. Bypass / non-cacheable rules

- **Decision**: BYPASS (never read, never write) when any is true: feature disabled; `clientRequestedStreaming === true` (or body requests stream); request carries tool-calling signals (`tools` non-empty, `tool_choice` forced, Responses `input` contains tool items, or the agentic/MCP loop path is active); response is non-2xx / contains `error` / contains `tool_calls` or function/tool call items; body is empty/unhashable.
- **Rationale**: directly satisfies FR-003/FR-004 and the spec edge cases (tool-calling stateful, errors must not be pinned). Streaming bypass keeps SSE semantics untouched.
- **Alternatives considered**:
  - Cache streaming by teeing the full SSE: complex and error-prone (partial streams, aborts) — deferred.
  - Cache tool-call responses: unsafe because follow-up tool results change the conversation — rejected.

## 5. Fail-open & observability

- **Decision**: every public service function wraps in try/catch and returns `null`/`false`/neutral stats on error; handler treats any cache exception as a miss and proceeds to normal provider flow. Emit `[RESPONSE_CACHE] hit|miss|bypass|store|evict reason=...` via existing `log`, and set `x-9router-cache: hit|miss|bypass` header on the response.
- **Rationale**: Principle III (fail-open) and FR-011; header + log make SC-001/SC-004 verifiable without new infra.
- **Alternatives considered**:
  - Hard-fail on cache corruption: violates fail-open.
  - Metrics endpoint/dashboard: nice-to-have, not required for v1; counters exposed via `getResponseCacheStats()` for tests and a future endpoint.

## 6. Interaction with existing prompt-cache

- **Decision**: no change to prompt-cache behavior. Response cache is an outer layer (full response reuse); prompt cache (provider-side `cache_control`/`cached_tokens`) remains and continues to reduce cost on true misses that reach the provider.
- **Rationale**: they compose (spec assumption). A response-cache HIT skips the provider entirely (best case); a MISS still benefits from prompt cache at the provider.
- **Alternatives considered**: replace prompt cache with response cache — wrong layer; prompt cache works for semantically-similar-prefix requests that response cache cannot match.
