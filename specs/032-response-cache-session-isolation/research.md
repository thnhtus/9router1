# Research: Response Cache Session & Model Isolation

**Feature**: 032-response-cache-session-isolation
**Date**: 2026-12-16

## Current behavior (code evidence)

| Location | Finding |
|----------|---------|
| `open-sse/services/responseCache.js` `buildResponseCacheKey` | Envelope `{v:2, provider, model, sourceFormat, identity, body}`. For `per-model`/`cross-provider`/`global` the identity becomes the literal `"shared"`; `cross-provider` blanks provider; `global` also blanks model and deletes `body.model`. No session dimension. |
| `open-sse/services/responseCache.js` `matchesSemanticScope` | Compares `sourceFormat` and `systemHash`, then `global` returns `true` immediately; only narrower scopes compare model/provider/tenant. |
| `open-sse/services/responseCache.js` `isSemanticEligible` | Skips tool-bearing and multi-turn (>2 non-system turns) requests and `temperature > 0.3`; with `allowToolRequests: true` on this install, tool-bearing requests are still excluded here but are cached exactly. |
| `src/lib/db/repos/responseCacheRepo.js` `listL2SemanticCandidates` | Selects unexpired entries with an embedding, filtered only by `sourceFormat`. |
| `src/lib/cache/postgresResponseCacheStore.js` `listSemanticCandidates` | Same filter, Postgres variant. |
| `open-sse/handlers/chatCore.js` | Computes `sessionSeed = resolveSessionId({ headers, body, connectionId, scope: provider })` (line ~130) before the cache block (line ~500); the cache block never receives it. |
| `open-sse/utils/sessionManager.js` `resolveSessionIdentity` | Priority: client session id (headers/body, Claude/Antigravity aware) → hash of accumulated assistant text → workspace id → per-connection id. Never null for a connected request. |
| `open-sse/services/responseCache.js` hit builders | Emit `x-9router-cache`, `x-9router-cache-layer`, `x-9router-cache-age`; the stored entry carries `provider`/`model` but they are not surfaced. |

## Decisions

### D1. Session dimension in the key

- **Decision**: Add a `session` field to the key envelope, filled from a cache-only session resolver (`resolveCacheSessionId`: client session id → stable assistant-text fingerprint → `""`) added next to `resolveSessionId` in `open-sse/utils/sessionManager.js`, in every scope. The per-connection and one-shot fallbacks of `resolveSessionId` are deliberately excluded. When no cache-safe session id exists the field is `""` and the key behaves exactly as today.
- **Rationale**: One dimension, applied uniformly, kills cross-session collisions without a new setting (Q1/Q3 answers). A dedicated resolver keeps the logging/provider-affinity session separate from the cache session, so a shared connection cannot collapse two conversations into one key and a missing connection cannot create one key per request.
- **Alternatives considered**: Session only in broad scopes (rejected: two conversations sharing one API key still collide under the default scope); a new `responseCacheSessionIsolation` setting (rejected by clarification: fixed behavior).

### D2. Semantic matching dimensions

- **Decision**: In `matchesSemanticScope`, require `sourceFormat`, `systemHash`, `model` and `tenantId` to match in every scope; `cross-provider` and `global` may still ignore `provider`. Entries with an empty `systemHash` never match semantically.
- **Rationale**: The system prompt and model are exactly what makes an answer wrong when reused elsewhere; provider only changes routing, not the answer's meaning.
- **Alternatives considered**: Disabling semantic matching whenever scope ≠ `per-identity` (rejected: removes a legitimate feature the operator opted into); trusting `systemHash` alone (rejected: two prompts for different models can share a system prompt).

### D3. L2 semantic candidate filtering

- **Decision**: Extend `listSemanticCandidates` (both adapters) with optional `model` and `systemHash` filters applied in SQL before the limit, passed from `getCachedResponseAsync`'s context.
- **Rationale**: Post-filtering in JS after `LIMIT 100` can return an empty candidate set while matching rows exist beyond the limit; filtering in the query keeps the bounded scan correct.

### D4. Scope versioning in the key

- **Decision**: Replace the hardcoded envelope `v: 2` with a value derived from the active scope (e.g. `v: "2:<scope>"`). Entries written under any other scope can never match.
- **Rationale**: Guarantees FR-004 without depending on an operator clearing the cache; a scope change is a deliberate act and should invalidate immediately.
- **Alternatives considered**: Deleting entries on the settings PATCH (rejected: L2 may be shared by other processes and deletion is best-effort, not atomic).

### D5. Hit provenance headers

- **Decision**: On hits, add `x-9router-cache-model` and `x-9router-cache-provider` from the stored entry origin in `buildCachedStreamResponse` and `buildCachedJsonResponse`; `sseToJsonHandler` reuses those builders, so the headers flow through there too.
- **Rationale**: Lets a client or a test notice at once that an answer came from another model. Diagnostic only; no behavior change.
- **Alternatives considered**: Body metadata (rejected: mutates the payload the client expects).

### D6. Dashboard warning

- **Decision**: In `ResponseCacheCard`, show an inline warning under the scope selector for `cross-provider` and `global` (and a milder note for `per-model`) explaining that entries are shared across accounts/models; no new control.
- **Rationale**: FR-007; the setting already exists, only the risk is invisible.

### D7. Defaults and migration

- **Decision**: Keep `per-identity` as the default for fresh installs (already the env fallback in `getResponseCachePolicy`). No data migration: old entries simply stop matching because of D4; the card's clear action remains available.
- **Rationale**: Spec assumption; scope versioning makes the upgrade safe without touching stored rows.

## Open questions

None. All spec clarifications are resolved; remaining details are implementation-level and belong in `tasks.md`.
