# Feature Specification: Semantic Cache Safety & Accuracy

**Feature Branch**: `019-semantic-cache-safety`  
**Created**: 2026-12-09  
**Status**: In Progress  
**Input**: User description: "Fix semantic cache false hits by isolating system prompts, prioritizing user messages in prompt extraction, upgrading embedding precision, gating tool and multi-turn requests, and logging semantic hit metadata"

## Background & Incident Summary

On 2026-12-09 (`requestId: 2026-12-09T03:30:40.702Z-c8vnc8-auto` / `2026-12-09T03:30:40.701Z-qup1u7-deepseek-deepseek-v4-1-flash`), a Pi coding-agent turn with user message `"hi"` received `"[]"` from semantic cache (`layer: "semantic"`), matching an unrelated internal `skill selector` cache entry (`67b5dce820b5c56a173008a1a6f6500c980b6be160d4322d2704457763f6877c`, cosine similarity `0.9342 >= 0.92`).

Root causes:
1. `matchesSemanticScope` does not isolate by `system` prompt, allowing `global` scope to match completely different tasks/personas.
2. `extractPromptText` concatenates `system` + `messages` and slices the first 8,000 characters, which truncates away the actual `user` message when `system` is long (Pi's system prompt was 84KB).
3. `computeTextEmbedding` hashes words, bigrams, and char-3grams of 8,000 chars into only `SEMANTIC_DIMS = 128` buckets, causing heavy collisions and inflated cosine similarity across unrelated English prompts.
4. `isSemanticEligible` allows semantic lookup on requests with `tools` (when `allowToolRequests` is enabled) and on multi-turn conversations (`messages.length > 2`), where responses depend on full conversation state.
5. `requestDetails` does not log `semanticScore` or `matchedCacheKey` on semantic hits, making false hits hard to diagnose.

## User Scenarios & Testing

### User Story 1 - Isolate Semantic Cache by System Prompt & User Intent (Priority: P1)

As a 9Router user with Semantic Cache enabled (even under `global` scope), a chat/agent request with one system prompt (e.g., Pi coding assistant) MUST NEVER match a cached response generated under a different system prompt (e.g., skill selector).

**Independent Test**: Seed semantic cache with a `skill selector` prompt returning `"[]"`, then query with a long coding-assistant system prompt + `"hi"`. Verify semantic lookup misses (`null`).

**Acceptance Scenarios**:
1. **Given** a cached entry with system prompt A (`"You are a skill selector..."`), **When** a request arrives with system prompt B (`"You are a coding assistant..."`) and `cacheScope: "global"`, **Then** `getCachedResponseAsync` MUST NOT return a semantic hit.
2. **Given** a cached entry with system prompt A (>8,000 chars) and user message `"explain recursion"`, **When** a request arrives with the same system prompt A and user message `"hi"`, **Then** `extractPromptText` preserves the user message rather than truncating it, so the two distinct user intents do NOT collide.

---

### User Story 2 - High-Precision Local Embedding & Gate Tool / Multi-Turn Requests (Priority: P1)

As a 9Router user, semantic cache MUST use a collision-resistant embedding representation and MUST skip semantic lookup for tool-enabled or multi-turn requests.

**Independent Test**:
- Compute similarity between two unrelated 8,000-char prompts using `computeTextEmbedding`: score must be well below `0.92`.
- Call `getCachedResponseAsync` with `tools: [...]` (even when `allowToolRequests: true`) or `messages` having > 2 non-system turns: semantic lookup must be skipped.

**Acceptance Scenarios**:
1. **Given** two unrelated long prompts, **When** `computeTextEmbedding` + `cosineSimilarity` runs, **Then** similarity is `< 0.75` (well below default threshold `0.92`).
2. **Given** a request with `tools` present and `allowToolRequests: true`, **When** `getCachedResponseAsync` runs, **Then** exact L1/L2 key lookup may still hit, but semantic lookup MUST NOT run.
3. **Given** a multi-turn conversation (`nonSystemMessages.length > 2`), **When** `getCachedResponseAsync` runs, **Then** semantic lookup MUST NOT run.

---

### User Story 3 - Semantic Hit Observability in Request Details (Priority: P2)

As an operator debugging cache behavior, `requestDetails` for a semantic cache hit MUST include `semanticScore` and `matchedCacheKey`.

**Independent Test**: Trigger a valid semantic hit through `handleChatCore` and verify `saveRequestDetail` receives `response.semanticScore` (number) and `response.matchedCacheKey` (string).

**Acceptance Scenarios**:
1. **Given** a semantic cache hit with score `0.95` on key `abc`, **When** `handleChatCore` records `requestDetails`, **Then** `response.layer === "semantic"`, `response.semanticScore === 0.95`, and `response.matchedCacheKey === "abc"`.

### Edge Cases
- Legacy L2 entries in SQLite `responseCache` that have `embedding` of length `128` (old dimension) vs new `SEMANTIC_DIMS`: `cosineSimilarity` already returns `0` when `a.length !== b.length`, so old 128-dim entries safely fail to match without crashing.
- Legacy L2 entries with `systemHash === null` or `""`: when the incoming request has a non-empty `systemHash`, entries without a matching `systemHash` MUST NOT match.
- Requests with no `system` prompt (`systemHash === ""`): only match entries that also have `systemHash === ""`.

## Requirements

### Functional Requirements

- **FR-001**: System MUST compute a deterministic `systemHash` (SHA-256 hex) from normalized system prompt text (covering `body.system` and `role === "system"` / `"developer"` messages) and attach it to cache entries in L1 and L2 (`responseCache.systemHash`).
- **FR-002**: `matchesSemanticScope` MUST require `entry.systemHash === ctx.systemHash` whenever semantic matching is evaluated (including `global` scope).
- **FR-003**: `extractPromptText(body)` MUST exclude system prompts from the semantic text window (or isolate them via `systemHash`) and prioritize the latest user/non-system messages within the 8,000-char budget.
- **FR-004**: `computeTextEmbedding` MUST increase `SEMANTIC_DIMS` to `2048` and drop character 3-gram hashing (`c:...`) so long prompts do not saturate buckets.
- **FR-005**: `isSemanticEligible(body, policy)` MUST return `false` when the request contains tool signals (regardless of `policy.allowToolRequests`) or when non-system messages exceed 2 turns (`nonSystemMessages.length > 2`).
- **FR-006**: `getCachedResponseAsync` semantic hit MUST include `key` (`matchedKey`) on the returned hit object, and `chatCore.js` MUST record `semanticScore` and `matchedCacheKey` in `saveRequestDetail`.

### Key Entities

- **ResponseCacheEntry**: Extended with `systemHash` (string, SHA-256 of normalized system prompt, `""` if none).
- **SQLite `responseCache` table**: Extended via migration `009-semantic-cache-safety` with `systemHash TEXT DEFAULT NULL` and index if needed.

## Success Criteria

- **SC-001**: Replaying the incident pair (Pi `"hi"` vs `skill selector` `"[]"`) yields a semantic miss (`null`).
- **SC-002**: All existing response-cache unit tests (`37` tests across 4 files) continue to pass, plus new unit tests covering `systemHash` isolation, user-message preservation in `extractPromptText`, 2048-dim collision resistance, tool/multi-turn semantic gating, and `semanticScore`/`matchedCacheKey` logging.
