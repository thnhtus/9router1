# Feature Specification: Prompt Cache Cost Accounting & Reliability

**Feature Branch**: `045-prompt-cache-accounting`

**Created**: 2026-12-28

**Status**: Draft

**Input**: User description: "trong 9router1 có thể triển khai Prompt caching không, đánh giá giúp tôi" → "lên spec cho phần này" — close the gaps in the existing prompt caching support: accurate cost accounting for cache reads/writes, stable session affinity, marker budget handling, and cache-hit observability.

## Context

The gateway already sends prompt-cache markers, normalizes cache token counts and prices cached/cache-write tokens separately in cost calculation. Remaining gaps: cache-read savings and cache-write amortization are not surfaced, marker-budget exhaustion is silent, cache affinity on reconnect is not guaranteed, and marker-budget overflow handling should never modify a request that already spent its budget. Orchestration of a unified cache layer across strategies is covered by spec 038 and is out of scope here.

## Clarifications

### Session 2026-12-28

- Q: Marker vượt budget xử lý thế nào? → A: Option A — leave payload untouched; không thêm, không xóa marker client gửi lên; chỉ ghi diagnostic "marker budget exhausted".
- Q: Khi client disconnect/reconnect, gateway dùng fallback strategy gì? → A: Option A — route về upstream cũ theo session affinity; nếu cache miss (TTL hết) thì fallback sang target khác nhưng ghi diagnostic, không xóa session key cũ.
- Q: "Chưa hoàn vốn" (unamortized) đo theo phạm vi nào? → A: Option A — flag dựa trên net savings cộng dồn trong window đang chọn (cùng công thức net hiện có), flag khi net ≤ 0.
- Q: Ngưỡng cảnh báo hit rate áp dụng theo chiều nào? → A: Option A — tính theo từng provider và toàn cục, hiển thị theo window đang chọn, chỉ hiển thị cảnh báo (không dedupe, không gửi notification).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Accurate cache-aware cost reporting (Priority: P1)

As a gateway operator, I want cost per request to reflect that cached input tokens are cheaper than fresh input tokens and cache writes are priced differently, so that usage and cost dashboards match real provider invoices.

**Why this priority**: Wrong cost numbers mislead budget decisions and make cache savings invisible; this is the core of the request.

**Independent Test**: Replay recorded usage records containing cache-read and cache-write token counts for a model with known prices, and confirm computed cost equals the hand-calculated sum.

**Acceptance Scenarios**:

1. **Given** a request where provider reports total input = 10,000, cached input = 8,000, cache write = 1,000, **When** cost is computed for a model with known input/cached/cache-write prices, **Then** cost = 1,000×input price + 8,000×cached price + 1,000×cache-write price + output cost.
2. **Given** a provider reports cache-inclusive input totals, **When** usage is normalized, **Then** cached tokens are not double counted as fresh input.
3. **Given** a provider reports no cache fields, **When** cost is computed, **Then** behavior is identical to before this feature.
4. **Given** a model has no cache-specific price defined, **When** cost is computed, **Then** cached tokens are billed at the model's regular input price and no error is raised.
5. **Given** historical usage records already stored, **When** the dashboard loads them, **Then** existing rows display consistent values (recomputed on the fly where needed) without data migration that loses raw token counts.

### User Story 2 - Cache savings and effectiveness visibility (Priority: P2)

As a gateway operator, I want to see how many tokens and how much money prompt caching saved, per model and provider, so I can tell whether caching is actually working.

**Why this priority**: Without savings metrics, a broken cache setup looks identical to a working one.

**Independent Test**: Load the cache dashboard with sample data and verify savings, hit rate and cache-write volume are shown and reconcile with the underlying totals.

**Acceptance Scenarios**:

1. **Given** usage with cached tokens, **When** the cache dashboard is viewed, **Then** it shows estimated savings compared to billing the same tokens as fresh input, alongside hit rate.
2. **Given** a request with cache-write tokens but zero cache reads, **When** viewing the break-even status, **Then** it is flagged as not yet amortized.
3. **Given** a filter by provider, model or date range, **When** applied, **Then** savings and hit rate follow the filter.
4. **Given** a cache hit rate below a configurable warning threshold over a selected window, **When** the dashboard renders, **Then** a warning indicator is shown.

### User Story 3 - Cache hints survive session continuity (Priority: P3)

As a gateway operator, I want reconnect/retry requests to keep the same cache affinity as the original session so that retries still hit the prompt cache instead of paying full input price again.

**Why this priority**: Improves cache hit rate during network flakiness, but caching still works in the happy path without it.

**Independent Test**: Send a request with a client-supplied session identifier, drop the connection, retry with the same identifier from a new connection, and confirm the same upstream affinity is chosen.

**Acceptance Scenarios**:

1. **Given** successive requests carry the same client-supplied session identifier, **When** routed to a provider that requires session affinity for cache hits, **Then** the same upstream account/target is preferred for the duration of the session.
2. **Given** no session identifier is supplied, **When** a request is routed, **Then** existing behavior is unchanged.
3. **Given** the session identifier is new, **When** routed, **Then** a stable target is picked and reused for later requests with that identifier.
4. **Given** the preferred target is unavailable, **When** a request is routed, **Then** fallback still succeeds and the failure is not hidden.
5. **Given** a reconnect request with the same session identifier after the cached prefix has expired, **When** the preferred target cannot hit cache, **Then** the gateway falls back to a healthy target, records a diagnostic, and keeps the session key for future requests.

### User Story 4 - No silent cache-marker overflow (Priority: P3)

As a gateway operator, I want to know when a request cannot carry cache markers because the request already consumed the provider's marker budget, instead of silently getting no caching.

**Why this priority**: Diagnoses "why is my cache hit rate zero" cases at low cost.

**Independent Test**: Send a request already containing the maximum allowed markers and confirm the request succeeds, a diagnostic is recorded, and it is visible without reading raw logs.

**Acceptance Scenarios**:

1. **Given** a client request that already uses all allowed cache markers, **When** the gateway processes it, **Then** the request succeeds unchanged and a cache-marker-skipped event is recorded with the reason.
2. **Given** a request contains markers that exceed the provider's remaining marker budget, **When** forwarded, **Then** the client's markers are left untouched (none added, none removed), no new gateway marker is added, and the response still streams normally.
3. **Given** marker-skip events exist in the selected window, **When** the operator opens the cache diagnostics view, **Then** the count and top reasons are shown.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Cost calculation for a request MUST separately price cached input tokens, cache-write tokens and remaining fresh input tokens using the model's cache-specific prices when defined, and this behavior MUST be preserved/verified for every provider usage shape.
- **FR-002**: Usage normalization MUST ensure cached tokens are never billed as fresh input and are never double counted across the total/cached fields, regardless of whether the upstream reports inclusive or exclusive totals.
- **FR-003**: When a model defines no cache-read or cache-write price, the system MUST fall back to the regular input price for those tokens without failing the request.
- **FR-004**: The system MUST compute and expose estimated cost savings attributable to cached input tokens compared with billing them at the regular input price, for each request and in aggregates.
- **FR-005**: The usage/cache dashboard MUST show savings, hit rate, cache-write volume, and a cache hit rate warning indicator using a configurable threshold.
- **FR-006**: Dashboard aggregates MUST respect existing filters (date range, provider, model, account).
- **FR-007**: Routing MUST prefer the same upstream target for requests sharing a client-supplied session identifier, and fall back normally when that target is unavailable.
- **FR-008**: Requests without a session identifier MUST keep existing routing behavior.
- **FR-009**: When a request already consumes all allowed cache markers for its provider, the gateway MUST forward the request without adding or removing markers, succeed, and record a diagnostic event with the reason.
- **FR-010**: Diagnostics for skipped cache markers MUST be counted and surfaced in the cache view by window and reason.
- **FR-011**: Existing stored usage records MUST remain readable and display consistent cost/savings without losing raw token fields.
- **FR-012**: All cache behavior MUST remain fail-open: cache pricing, savings or affinity failures never cause request failures.
- **FR-013**: The unamortized (break-even) flag MUST be computed from cumulative net savings within the selected window using the existing net formula, and shown when net ≤ 0.
- **FR-014**: The cache hit-rate warning MUST be evaluated per provider and globally against the configured threshold for the selected window, rendered in the dashboard only (no notification, no dedupe).

### Key Entities

- **Usage record**: Per-request token counts (fresh input, cached input, cache write, output), model, provider, session identifier, and derived cost/savings.
- **Model price entry**: Input price, cached-input price, cache-write price per model/provider where available.
- **Session affinity**: Mapping from client session identifier to preferred upstream target, with expiry.
- **Cache diagnostic event**: Timestamp, provider, model, reason (marker budget exhausted, marker relocated, etc.).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For every tested provider shape, computed request cost matches hand-calculated expected cost to the cent for 100% of sample cases, including inclusive and exclusive cache totals.
- **SC-002**: Recomputing cost for any stored usage record never counts cached tokens as fresh input; verified across all supported providers in tests.
- **SC-003**: Savings shown on the dashboard equals the sum of per-request savings for the same filter within rounding to one cent.
- **SC-004**: Session-affinity retries hit the same upstream target in 100% of tests when that target is available.
- **SC-005**: Marker-budget exhaustion produces a visible diagnostic in 100% of tests instead of an unexplained zero hit rate.
- **SC-006**: No cache accounting, savings or affinity computation adds more than 50 ms p99 to request handling.

## Assumptions

- Price table entries for cached and cache-write tokens cover major providers; any model without them falls back to regular input price (FR-003).
- "Savings" is defined as (cached tokens × (input price − cached price)); cache-write premium is reported separately and shown as unamortized until reads exceed write cost.
- Session identifier is accepted from an existing client header/field already used for connection affinity; no new client protocol is required.
- Cache hit rate warning threshold defaults to 10% over a rolling 24h window and is operator-configurable.
- Out of scope: unified cross-strategy cache layer (spec 038), semantic/exact response caching, explicit context caching APIs.

## Dependencies

- Existing provider capability registry, cache anchor insertion, usage mapping, pricing table, usage storage and cache dashboard.
