# Feature Specification: Provider Cache-Aware Routing & Usage Surfacing

**Feature Branch**: `031-provider-cache-aware-routing`

**Created**: 2026-12-15

**Status**: Draft

**Input**: User description: "lên plan chi tiết để triển khai phần này, không chỉ mỗi provider commandcode mà cho các providers có hỗ trợ cached tokens luôn"

## Background

Prompt caching is where most of the cost and latency of long coding-agent sessions is won or lost: an upstream that supports it charges a fraction of the input price for the reused prefix and answers faster. Today 9Router's prompt-cache behaviour is uneven across providers:

- Only Claude-format targets and OpenRouter Claude/Gemini models get automatic cache breakpoints; OpenAI/Codex/Responses get a stable cache key. Several providers that accept cache markers (for example DashScope-backed ones) only keep markers the client already sent.
- Many providers report cached tokens in their usage, but each one uses a different field name and a different meaning (cache-inclusive vs cache-exclusive input), so cost and cache statistics are inconsistent or silently lost.
- Nothing in the product tells an operator which providers/models actually support caching, so users cannot know whether their long session will be billed at full price before they start it.

This feature makes caching a first-class, per-provider capability rather than a set of one-off exceptions.

## Clarifications

### Session 2026-12-15

- Q: Does this feature stay on upstream prompt caching, or also change 9Router's own response cache? → A: Upstream prompt cache only; response cache untouched except labelling its hits distinctly in statistics.
- Q: What should the gateway do for a provider whose caching capability is unknown? → A: Pass through only the markers the client already sent; never add new markers automatically.
- Q: When a client already placed cache markers, whose markers win if the provider's limit is reached? → A: The client's markers are preserved first; the gateway only fills the remaining quota.
- Q: What is the precedence between the global cache-marking toggle and a per-provider override? → A: Per-provider override wins over the global toggle; the global toggle wins over the default/env value.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - See which models cache before spending (Priority: P1)

An operator running a long coding session opens the model list and sees, per model, whether prompt caching is supported, whether it is applied automatically or only when requested, and how the provider reports it. They can pick a cached model deliberately instead of discovering it after the bill arrives.

**Why this priority**: Without visibility, every other improvement is invisible to the user. This story alone (a truthful capability label) already changes purchase and routing decisions.

**Independent Test**: With a test catalog covering a caching provider, a non-caching provider and an unknown provider, the model list shows supported / not supported / unknown respectively, and switching providers in the UI updates the label.

**Acceptance Scenarios**:

1. **Given** a model whose provider supports prompt caching, **When** the user views the model list, **Then** the model shows a "caching" indicator with its mode (automatic or on request).
2. **Given** a model whose provider does not support prompt caching, **When** the user views the model list, **Then** the model shows no caching indicator and no cache statistics are fabricated for it.
3. **Given** a provider whose caching capability is unknown, **When** the user views the model list, **Then** the model shows an "unknown" state rather than claiming either support or no support.

---

### User Story 2 - Reused context is actually reused on every caching provider (Priority: P1)

A user repeats a long system prompt, tool schema and conversation across turns. Whichever caching-capable provider handles the request, the gateway marks the reusable prefix so the upstream can return the cached portion, and never sends markers to providers that would reject them.

**Why this priority**: This is the core money-saving behaviour. Markers sent to the wrong upstream cause hard errors; markers missing from the right upstream waste 90% of the possible saving.

**Independent Test**: A request through each caching-capable provider contains the provider's own marker form (or key), a request through a non-caching provider contains none, and a client that already marked its own prefix is not double-marked beyond the provider's limit.

**Acceptance Scenarios**:

1. **Given** a caching-capable provider and a request with a long reusable prefix, **When** the request is sent, **Then** the reusable prefix carries the provider's marker in the provider's accepted form.
2. **Given** a provider that does not accept cache markers, **When** a client sends markers anyway, **Then** the markers are removed before the request leaves the gateway.
3. **Given** a client that already placed its own markers, **When** the gateway applies its automatic anchoring, **Then** the total markers never exceed the provider's documented limit, the client's markers are preserved first, and the gateway only fills the remaining quota.

---

### User Story 3 - Cached usage is recorded, priced and displayed consistently (Priority: P2)

After a cached request, the request details show how many input tokens were served from cache and how many were newly written to cache, the cost calculation charges the cached portion at the cached rate, and the usage/cache dashboard aggregates them across providers.

**Why this priority**: Accurate numbers make caching measurable and trustworthy; without them, users cannot verify the saving or compare providers.

**Independent Test**: Send synthetic upstream responses with each provider's cache field shapes; the stored usage row and the request-details panel show the same cached and cache-creation token counts, and the computed cost uses the cached rate for the cached portion.

**Acceptance Scenarios**:

1. **Given** an upstream usage payload that reports cached tokens under a provider-specific field, **When** the response is processed, **Then** the cached token count appears in the stored usage and in the request details.
2. **Given** an upstream that reports input tokens cache-inclusive, **When** cost is computed, **Then** the cached portion is not charged twice.
3. **Given** a provider that reports no cache fields, **When** the response is processed, **Then** cached tokens are recorded as zero, not as missing or as an error.

---

### User Story 4 - Operators can tune cache behaviour (Priority: P3)

An operator can turn automatic cache marking on or off globally (as today) and, additionally, per provider, so an upstream with a known-bad cache implementation can be excluded without disabling caching everywhere.

**Why this priority**: Operational safety valve; valuable once Stories 1–3 exist, not before.

**Independent Test**: Toggling a per-provider override changes only that provider's outgoing requests; the global toggle still governs the rest.

**Acceptance Scenarios**:

1. **Given** the global cache-marking preference is on and one provider is overridden off, **When** requests are sent, **Then** only that provider's requests lack markers.
2. **Given** the global cache-marking preference is off and one provider is overridden on, **When** requests are sent, **Then** only that provider's requests carry markers.
3. **Given** all overrides are cleared, **When** requests are sent, **Then** behaviour returns to the global preference.

### Edge Cases

- A provider accepts markers only in a specific position (e.g. only after a tool block, or only on message content, not on tool definitions).
- A provider rejects more than N markers, or rejects a marker with a TTL value it does not support.
- The upstream reports cached tokens larger than the input token count (bad upstream math) — the displayed numbers must stay internally consistent and never produce a negative non-cached count.
- A cached response served by 9Router's own response cache must be distinguishable from an upstream prompt-cache hit in the statistics.
- Cache markers must not change the request's semantic content, so a non-caching provider receiving a stripped request must produce the same answer as today.
- A provider whose capability is unknown: client-sent markers are passed through unchanged and the gateway adds none of its own.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST maintain a per-provider prompt-cache capability record (supported / not supported / unknown, marker style, marker limit, whether marking is applied automatically or only passed through from the client).
- **FR-002**: The model listing and any model-detail UI MUST expose that capability so a user can tell whether a given model caches before sending a request.
- **FR-003**: When the provider supports caching and automatic marking is enabled, the system MUST place markers on the reusable prefix in the provider's accepted form and position.
- **FR-004**: When the provider does not support caching, the system MUST strip any cache markers from the outgoing request.
- **FR-005**: The system MUST never exceed a provider's documented marker limit; client-supplied markers MUST be preserved first and the gateway MUST only fill the remaining quota.
- **FR-006**: The system MUST normalise cached and cache-creation tokens from every provider's usage payload into one canonical form, respecting whether the provider's input count is cache-inclusive or cache-exclusive.
- **FR-007**: Cost computation MUST charge the cached portion at the cached rate and MUST NOT double-charge it.
- **FR-008**: The request-details view and the usage/cache dashboard MUST display cached and cache-creation tokens per request and aggregated per provider.
- **FR-009**: Providers that report no cache fields MUST be recorded as zero cached tokens, never as an error or as absent data.
- **FR-010**: The existing global automatic-marking preference MUST keep working, and a per-provider override MUST be able to enable or disable automatic marking for one provider only. Precedence: per-provider override > global preference > default/env value.
- **FR-011**: All cache handling MUST fail open: if a marker cannot be placed or a cache field cannot be parsed, the request MUST still be sent and the response still returned.
- **FR-012**: For a provider whose cache capability is unknown, the system MUST pass through client-supplied markers unchanged and MUST NOT add markers of its own.
- **FR-013**: This feature MUST NOT change 9Router's own response-cache behaviour; it MUST only make an upstream prompt-cache hit distinguishable from a response-cache hit in the recorded statistics.

### Key Entities

- **Provider cache capability**: per-provider record of support state, marker style, marker limit, marking mode, and how the provider reports cached usage.
- **Cache marker**: a request-side annotation that tells the upstream where a reusable prefix ends.
- **Usage cache fields**: cached input tokens and cache-creation tokens, canonicalised from provider-specific payloads.
- **Cache policy**: global and per-provider operator settings controlling automatic marking.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For every provider that supports prompt caching, a long repeated-prefix session shows a cache hit on the second and later turns in at least 90% of turns (verified against recorded usage).
- **SC-002**: Zero requests are rejected by an upstream because of a cache marker sent to a provider that does not support it (down from any current rejections).
- **SC-003**: The cached-token number shown in request details matches the provider's reported number for 100% of sampled responses across at least three providers with different field shapes.
- **SC-004**: The computed cost of a cached request is lower than the same request without cache for every provider that reports cached tokens, with the difference equal to the cached portion times the price difference.
- **SC-005**: An operator can determine, for any model in the list, whether it caches within 5 seconds of opening the model list.

## Assumptions

- Provider-specific cache behaviour is described by public provider documentation and may change; the capability record is data, not code, so it can be corrected without restructuring.
- The existing global "auto prompt cache" preference and response-cache settings remain the outer controls; this feature extends, not replaces, them.
- Where a provider's cache behaviour is undocumented, the capability is recorded as "unknown" and the gateway behaves conservatively (pass through only what the client sent, strip nothing it cannot justify).
- Pricing of cached tokens is already available for the models the product prices; where it is not, the cost of the cached portion falls back to the regular input price and this is visible in the details.
