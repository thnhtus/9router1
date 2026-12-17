# Feature Specification: Plan-Execute Combo Latency & Continuation Reliability

**Feature Branch**: `035-plan-execute-latency`

**Created**: 2026-12-16

**Status**: Draft

**Input**: User description: "lên task cho phần này đi" — follow-up to the live combo-auto latency deep-dive: make the plan-execute/orchestrated combo path fast and predictable for simple requests, stop truncated-output continuation from cascading into planner timeouts or repeated planning cycles, and prevent internal orchestration prompts from leaking into client answers.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Fast, predictable auto-combo responses for simple requests (Priority: P1)

When a client sends a short, simple request through the auto/orchestrated combo, the system should not make it wait a long planning budget before a worker answers. Planning should be bounded and, when the planner is slow, empty, or fails, the system should proceed directly to a healthy worker.

**Why this priority**: Live measurement on the running instance showed worker-only combo requests completing in roughly 2-5 seconds while the auto (plan-execute) path took roughly 44-75 seconds (and one 141-second worst case under provider quota exhaustion with several concurrent sessions). The dominant added wait was the planning step rather than member failover. This is the largest avoidable latency in the default auto experience.

**Independent Test**: Send a set of unique short prompts through the auto combo against the already-running instance with at least one healthy worker; record end-to-end latency and which stage produced the answer. Then simulate a slow or unavailable planner and confirm the request falls back to a worker within the configured planning wait rather than waiting for the full budget.

**Acceptance Scenarios**:

1. **Given** a simple fresh-turn request and at least one healthy worker, **When** it is routed through the auto combo, **Then** planning adds only a bounded overhead and a worker answer is returned without waiting for the full planning timeout.
2. **Given** the planner is slow, times out, or returns empty/invalid output, **When** the planning budget is reached or the planner fails, **Then** the system proceeds directly to a worker and returns an answer rather than failing or retrying planning indefinitely.
3. **Given** a simple request that does not benefit from multi-step planning, **When** the fast-path threshold applies, **Then** the system may skip or tightly bound planning and route directly to execution.

---

### User Story 2 - No cascading truncation / continuation loops (Priority: P1)

When a planner or worker output is cut by an output limit, the system should continue the answer in a bounded way without re-triggering expensive planning or chaining across many members until a timeout. Internal planning responses should have enough output budget to be complete, and client-facing answer continuation should be bounded.

**Why this priority**: The observed worst case was amplified by a small shared output cap: planning responses were truncated, automatic continuation legs chained across planner members, the planning budget expired, and failover plus continuation repeated. This turned a short answer into a multi-minute request and produced duplicated or cut text.

**Independent Test**: Force a low output cap on a planning response and on a worker answer; send a unique-nonce request; verify the planning step is not truncated under its own budget, that answer continuation is bounded by the configured hop and time limits, and that no continuation leg restarts full planning for the same turn.

**Acceptance Scenarios**:

1. **Given** the client requests a small answer token cap, **When** the internal planning step runs, **Then** the planner receives a separate sufficient output budget so its plan is not cut and does not itself trigger continuation.
2. **Given** a worker answer is truncated, **When** continuation runs, **Then** it is limited to the configured number of legs and total added time, and the accumulated answer is returned gracefully when the limit is reached.
3. **Given** continuation is in progress for a turn, **When** more legs would be needed, **Then** the system does not start a new planning/orchestration cycle for that same client turn.

---

### User Story 3 - At most one orchestration cycle per client request (Priority: P2)

A single client turn should be planned/orchestrated at most once. Continuation, failover, or mid-stream recovery must not silently re-run the full planning cycle and duplicate work for the same request. An explicit client retry is a new, legitimate cycle and must remain distinguishable.

**Why this priority**: Trace evidence from the measured worst-case request showed two full plan-execute cycles for one client request, doubling planner waits and upstream calls. The exact outer trigger was not fully confirmed from available runtime traces, but the duplicate cycle is observable and must be bounded and traceable.

**Independent Test**: Send one unique-nonce request through the auto combo under the regression conditions; inspect combo and usage traces and count distinct planning cycles and planner attempts for that nonce. Repeat with an explicit client retry and confirm that the retry is recorded as a separate cycle.

**Acceptance Scenarios**:

1. **Given** one client request with a unique correlation id, **When** it completes, **Then** the orchestration trace records at most one planning cycle for that turn unless the client explicitly retried.
2. **Given** a continuation or recovery leg runs, **When** it executes, **Then** it is recorded as part of the same request/cycle rather than as a new independent planning cycle.
3. **Given** the client disconnects or retries, **When** the request is aborted or re-sent, **Then** background continuation for the aborted turn stops and the retry is traced as a new request.

---

### User Story 4 - Internal orchestration text never reaches the client (Priority: P3)

Planning prompts, execution-plan wrappers, routing or skill-selection text, and other internal orchestration instructions must not appear in client-visible answers. If an upstream echoes internal context instead of answering, that echo should be detected and not delivered as the model response.

**Why this priority**: During measurement one successful (HTTP 200) response contained internal routing-style text rather than only the requested answer. This is a trust and output-fidelity issue even when routing otherwise succeeds.

**Independent Test**: Run a regression set of auto/orchestrated requests, including the scenario and model that produced the observed leak, and scan client-visible content for known internal markers; verify zero leaks and that echoed-context responses are treated as recoverable upstream echoes.

**Acceptance Scenarios**:

1. **Given** an upstream returns internal planning or routing text as content, **When** the gateway detects the echo, **Then** it is not delivered as the final answer and the request fails over or retries as it does for other recoverable echoes.
2. **Given** a normal orchestrated response, **When** it is returned to the client, **Then** only the model answer and its continued text are present, with no planner prompts, plan wrappers, or selection metadata.

---

### Edge Cases

- All workers or planner members are unhealthy or rate-limited: the system must still fail open to a single best-available answer or a clear graceful response, never create an empty combo, and never loop forever.
- The planner returns empty, malformed, or tool-call-only output: execution proceeds directly to a worker.
- The client disconnects mid-continuation: outstanding continuation and hedged legs are cancelled and do not keep consuming upstream quota.
- A genuinely long answer exceeds even the continuation budget: the best accumulated partial answer is returned with a normal stop rather than restarting planning.
- Streaming and non-streaming requests both honor the same planning, continuation, and leak-filtering bounds.
- Explicit client retries are allowed to start a new cycle; the one-cycle bound applies per client turn, not across intentional retries.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The planning/orchestration step MUST have a dedicated, sufficient output budget that is independent of the client's answer token limit, so internal plans are not routinely truncated.
- **FR-002**: Planning wait time MUST be bounded by a configurable budget; on planner timeout, empty result, or failure, the system MUST proceed directly to an available worker instead of waiting longer or retrying planning indefinitely.
- **FR-003**: The system MUST support a configurable fast path for simple/fresh turns that tightly bounds or skips planning and routes directly to execution; complex or agentic turns may still use full planning.
- **FR-004**: For a single client turn, the system MUST NOT start more than one end-to-end planning/orchestration cycle unless the client explicitly retries; answer continuation and mid-stream recovery MUST NOT restart planning for the same turn.
- **FR-005**: Output continuation MUST be bounded by a configurable maximum number of legs and a maximum added time; when either bound is reached, the system MUST return the best accumulated answer gracefully.
- **FR-006**: Planning, continuation, and recovery failures MUST fail open: the request degrades to a single answering model or a clear graceful response and never turns a recoverable truncation or planner failure into a hard request failure.
- **FR-007**: Internal planning prompts, execution wrappers, routing/selection metadata, and other orchestration instructions MUST be stripped from client-visible output; detected upstream echoes of internal context MUST be blocked from delivery and handled as recoverable echoes.
- **FR-008**: Orchestration traces and usage records MUST expose enough information to verify per-request cycle count, planner outcome, worker fallbacks, continuation leg count, timeout/fallback reasons, and any blocked internal-echo.
- **FR-009**: The member-level failover, benching, hedging, health-cache, and parallel-probing behavior delivered in the preceding combo-latency feature MUST remain unchanged and non-regressed; this feature addresses the distinct planning/orchestration and continuation path.
- **FR-010**: All new budgets, thresholds, fast-path rules, and bounds MUST be configuration-driven with safe defaults that preserve existing behavior unless tuned; no new hardcoded operational thresholds.

### Key Entities *(include if feature involves data)*

- **Orchestration Budget**: Configurable limits for planner wait time, planner output budget, simple-turn fast-path threshold, continuation hop count, and continuation added time.
- **Request Orchestration Trace**: Per-request record of planning cycle count, planner status and budget, worker fallbacks, continuation legs, timeouts, and echo-block events; extends existing combo and usage trace records.
- **Continuation State**: Accumulated answer text, truncation reason, leg/hop count, and seam/overlap information used to bound and join continued output.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On the already-running instance, for simple requests through the auto combo while at least one worker is healthy, median end-to-end latency is at most 15 seconds and at least 95% of requests do not wait the full planning timeout budget, measured over a documented unique-nonce sample.
- **SC-002**: In orchestration traces, 100% of sampled non-retried client turns show at most one planning cycle; the previously observed duplicate full cycle is not reproduced under the same regression conditions.
- **SC-003**: Under a forced low output cap, no request exceeds the configured continuation hop limit and zero planner timeouts are caused by truncated planner output; a client answer is still returned.
- **SC-004**: Across a regression set covering the observed internal-echo scenario and model, 0 client responses contain internal planning, execution-wrapper, or routing-selection text.
- **SC-005**: When planning or all continuation legs fail, 100% of requests still receive either a worker answer or a clear graceful response, with no empty combo and no unbounded retry loop.
- **SC-006**: Targeted tests and live checks show no regression to the preceding member-failover, bench, hedging, or response-cache usage behavior.

## Assumptions

- The plan-execute strategy remains the configured strategy for combo `auto`; changing the default combo strategy to a non-planning mode such as smart routing is an operational configuration alternative and is not part of this feature's code scope.
- The preceding combo failover-latency feature (fast-fail member attempts, benched-member skipping, hedging, dead-member threshold, health cache, bounded parallel probing) is already delivered; this feature targets the separate planning/orchestration and output-continuation path and does not re-implement member failover.
- The exact external trigger of the single observed duplicate planning cycle was not fully confirmed from available database traces; FR-004 and SC-002 bound and verify the behavior, and runtime server logs may be used during implementation to confirm the trigger; if a specific outer retry is later proven, a narrow follow-up may be required.
- Evidence baseline was measured on 2026-12-16 against the running local instance (port 20128): worker-only combo requests roughly 2-5 seconds versus auto combo roughly 44-75 seconds, with one 141-second worst case during provider quota exhaustion and concurrent agent sessions; an observed planning wait near the configured 60-second budget; and one internal-routing echo on a free Gemini model. Targets are conservative and intended to be re-measured during implementation.
- No new provider credentials, databases, or external services are required; the feature reuses existing combo settings, usage/request-detail records, and combo trace storage.
- Per project governance, changes under the routing engine remain provider-agnostic, fail open, are config-driven, and are verified with targeted tests plus a live check on the already-running instance; no second server or port is started.
