# Feature Specification: Universal Prompt Cache Orchestration

**Feature Branch**: `[038-universal-prompt-cache]`

**Created**: 2026-12-18

**Status**: Draft

**Input**: User description: "lên plan để thực hiện triển khai cho phần này đi" (implement Universal Prompt Cache orchestration: a single layer that automatically selects among native prompt cache strategies, exact response cache, semantic cache, and prefix cache strategies, per provider/model capability, instead of per-provider hardcoded cache logic)

## Clarifications

### Session 2026-12-18

- Q: What fields compose the cache entry fingerprint? → A: Composite: `provider + model + tenantId + sha256(system) + sha256(tools) + sha256(conversationPrefix)` — six named components, each independently matchable; invalidation targets specific components.
- Q: What TTL and eviction policy apply to cache entries? → A: Tiered TTL: exact responses 5 min, context prefixes 1 hour, semantic hits 10 min; LRU eviction per tier.
- Q: What is out of scope for this feature? → A: Streaming responses are excluded from exact response cache; explicit context cache (Gemini cachedContents API) is included as a Phase 2+ capability; semantic cache is excluded by default for coding workflows.
- Q: What happens when the cache backend is unavailable? → A: Fail-open: request proceeds without caching, warning logged, no error returned to caller.
- Q: What is the performance budget for cache resolution? → A: Exact cache resolution ≤ 5 ms; context fingerprint computation ≤ 50 ms; both measured at p99.

## User Scenarios & Testing *(mandatory)*

<!--
  IMPORTANT: User stories should be PRIORITIZED as user journeys ordered by importance.
  Each user story/journey must be INDEPENDENTLY TESTABLE - meaning if you implement just ONE of them,
  you should still have a viable MVP (Minimum Viable Product) that delivers value.

  Assign priorities to each story (P1, P2, P3, etc.). P1 is the most critical.
-->

### User Story 1 - Unified cache behavior across providers (Priority: P1)

As a gateway operator, I want all caching behavior to be chosen automatically per provider and model, so that a single configuration works for Anthropic, OpenAI, Gemini, OpenRouter, and custom providers without per-provider code.

**Why this priority**: The core value is that operators get the best caching each provider already supports, with no provider-specific logic.

**Independent Test**: Can be fully tested by sending the same request through each provider type and observing that each request is served with the caching strategy its provider supports.

**Acceptance Scenarios**:

1. **Given** a request routed to Anthropic, **When** the gateway processes it, **Then** the request is served using Anthropic's native prompt caching capability without any provider-specific code path.
2. **Given** a request routed to OpenAI, **When** the gateway processes it, **Then** the request is served using the provider's automatic prompt caching, with no marker required.
3. **Given** a request routed to Gemini, **When** the gateway processes it, **Then** the request is served using Gemini's implicit caching, with no marker required.
4. **Given** a request routed to a provider without caching support, **When** the gateway processes it, **Then** the gateway may fall back to serving a previously stored response if it is safe to reuse.

---

### User Story 2 - Cache reuse for repeated identical requests (Priority: P2)

As a gateway operator, I want repeated identical requests to return the stored response, so that inference is skipped entirely for those requests.

**Why this priority**: This is the strongest cost reduction — the provider is not called at all.

**Independent Test**: Can be fully tested by sending the same request twice and observing the second response is the stored one with a cache hit recorded.

**Acceptance Scenarios**:

1. **Given** a deterministic, non-tool request, **When** the same request is sent again, **Then** the gateway returns the stored response without calling the provider.
2. **Given** a request containing tool calls, **When** it is repeated, **Then** the gateway does not reuse the stored response.

---

### User Story 3 - Context reuse for evolving conversations (Priority: P3)

As a coding agent operator, I want conversations that share a stable prefix (system prompt, tools schema, conversation start) to benefit from cache reuse as the conversation evolves, so that only new turns are sent to the provider.

**Why this priority**: This preserves the biggest savings for real coding agent sessions.

**Independent Test**: Can be fully tested by sending a multi-turn conversation where the system prompt and tool schema stay constant, and observing that later turns reuse the cached prefix.

**Acceptance Scenarios**:

1. **Given** a conversation with a stable system prompt and stable tool schema across turns, **When** a new turn is added, **Then** the stable prefix is treated as cached and only the changing part is processed fresh.

---

### User Story 4 - Observability of cache behavior (Priority: P2)

As a gateway operator, I want to see cache hit/miss, token savings, and cost savings per model and provider, so that I can tune cache settings.

**Why this priority**: Without visibility, operators cannot know whether caching is working or whether a strategy is wasting money.

**Independent Test**: Can be fully tested by enabling cache reporting and reading the reported metrics.

**Acceptance Scenarios**:

1. **Given** cache reporting is enabled, **When** a request is processed, **Then** the system records whether the request was a cache hit or miss.
2. **Given** cache reporting is enabled, **When** cached tokens or reused responses are involved, **Then** the system reports the token and cost savings attributable to the request.

---

### Edge Cases

- What happens when a provider capability changes between requests?
- How is cache data isolated between different users or sessions?
- What happens when the system prompt or tool schema changes mid-conversation?
- What happens for requests that are not deterministic (e.g., contain randomness or variable inputs)?

## Requirements *(mandatory)*

<!--
  ACTION REQUIRED: The content in this section represents placeholders.
  Fill them out with the right functional requirements.
-->

### Functional Requirements

- **FR-001**: The system MUST automatically select the caching strategy based on the provider and model capabilities, without requiring provider-specific code branches.
- **FR-002**: The system MUST prefer provider-native caching when the provider supports it.
- **FR-003**: The system MUST NOT cache responses that contain tool calls, or reuse stored responses for requests containing tool calls, unless explicitly allowed.
- **FR-004**: The system MUST isolate cache entries per user, session, model, and provider, so that private data is never shared across users.
- **FR-005**: The system MUST treat a change in the system prompt, tools schema, or model as invalidating the affected cache entries.
- **FR-006**: The system MUST report cache hit/miss, token savings, and cost savings for each request or aggregated per model and provider.
- **FR-007**: The system MUST NOT enable semantic cache by default for coding agent workflows.

### Key Entities *(include if feature involves data)*

- **Cache Strategy**: The selected caching mechanism (native, exact response, semantic, prefix).
- **Cache Entry**: A stored response or context prefix keyed by a composite fingerprint of six independently matchable components: `provider`, `model`, `tenantId`, `sha256(system)`, `sha256(tools)`, `sha256(conversationPrefix)`. Invalidation targets specific components (e.g., system hash change invalidates entries with that system hash). TTL by tier: exact responses 5 min, context prefixes 1 hour, semantic hits 10 min; LRU eviction per tier. Streaming responses excluded from exact response cache. Explicit context cache (Gemini cachedContents) is a Phase 2+ capability.
- **Provider Capability**: The set of caching features a provider/model supports.
- **Cache Metric**: Hit/miss, token savings, cost savings, latency.

## Success Criteria *(mandatory)

<!--
  ACTION REQUIRED: Define measurable success criteria.
  These must be technology-agnostic and measurable.
-->

### Measurable Outcomes

- **SC-001**: For each provider in the supported provider list, the selected strategy matches the provider's native caching capability (e.g., Anthropic uses native prompt caching, OpenAI uses automatic caching, Gemini uses implicit caching, and a provider without caching support uses the exact response cache fallback when safe).
- **SC-002**: Repeated identical deterministic requests (without tool calls) result in at least 95% of them being served from cache without calling the provider.
- **SC-003**: Responses containing tool calls are never served from cache.
- **SC-004**: Cache entries are never shared across different users; a cache lookup for one user never returns an entry stored for another user.
- **SC-005**: When the system prompt or tools schema changes, the affected cache entries are invalidated and no stale result is served.
- **SC-006**: The system reports cache hit ratio, token savings, and cost savings for each model and provider.

## Assumptions

- The supported provider list includes Anthropic, OpenAI, Gemini, OpenRouter, and custom API providers, as observed in the gateway's provider registry.
- Semantic cache is optional and disabled by default for coding agent workflows.
- Exact response cache reuse is only allowed for deterministic, non-tool requests; streaming responses are never cached.
- When an exact/global/cross-provider/semantic entry is replayed across a different model or provider (shared scope), the unified replay layer MUST normalize the outgoing response envelope to the current request — rewrite top-level response `model` to the serving upstream model and issue a fresh format-aware replay `id` (`chatcmpl-cache-` / `msg-cache-` / `resp-cache-`) — while preserving the stored content and usage and keeping producer provenance in observability headers (`x-9router-cache-model` / `x-9router-cache-provider`). The shared stored entry MUST NOT be mutated, and same-model / per-identity / per-model hits replay byte-identically. This formalizes the post-ship fix recorded in spec 032 (T025) so the composite-fingerprint redesign does not regress cross-model replay metadata.
- The system can determine provider capabilities from the existing provider registry; no new provider capability discovery is required for this feature.
- Observability data is collected from existing cache and usage tracking; no new telemetry infrastructure is required.
- Cache backend failures are fail-open: the request proceeds without caching, a warning is logged, no error is returned to the caller.
- Cache resolution must complete within 5 ms (exact cache) and 50 ms (context fingerprint) at p99.
- Explicit context cache via Gemini's `cachedContents` API is a Phase 2+ feature; the Phase 1 scope covers implicit prefix reuse only.
