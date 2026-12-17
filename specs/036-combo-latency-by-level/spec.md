# Feature Specification: Combo Latency Trace by Task Difficulty

**Feature Branch**: `036-combo-latency-by-level`

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "có cơ chế để trace thời gian trả lời của các combo tùy theo độ khó của câu hỏi chưa" — follow-up: "nếu jev không hoạt động thì phải có cơ chế để backup"; "lên plan trước đi".

## Clarifications

### Session 2026-12-17

- Q: Where should the difficulty level be stored on a combo trace? → A: New top-level `level` + `levelSource` fields on the trace record (one small additive DB migration; exposed top-level in API/UI, not buried in attempts JSON).
- Q: What values should `levelSource` take? → A: 3 values: `router` | `fast-path` | `heuristic` (router LLM and formula picks count as `router`; the trivial-prompt fast path is `fast-path`; local heuristic fallback is `heuristic`).
- Q: Where should per-level latency statistics be computed? → A: Server-side in the existing combo-traces API response as an additive summary (count/avg/worst per level, and per combo-level), so existing consumers are unaffected and results are testable.
- Q: How should the level surface in the dashboard? → A: Each run shows a level badge (+ provenance tooltip) on the existing combo monitor, with client-side level filter chips; no new dashboard page.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Record task difficulty on every combo trace (Priority: P1)

An operator reviewing combo runs wants each recent run to show the difficulty level of the request (L1 trivial … L4 high-stakes architecture) so latency can be attributed to question difficulty rather than only to the combo/strategy.

**Why this priority**: Today combo traces include per-attempt duration, cost, tokens and health, but not the task level. Without it, operators cannot tell whether slow answers come from hard questions or from slow members.

**Independent Test**: Send requests representing trivial, simple-edit, multi-step, and high-stakes prompts through a combo; open the combo monitor/trace list and confirm each run carries a level that matches the request's difficulty.

**Acceptance Scenarios**:

1. **Given** a combo request, **When** the run finishes, **Then** the run's trace records the task difficulty level (L1–L4) alongside duration and attempts.
2. **Given** a request classified as a trivial turn, **When** traced, **Then** the level is L1; a high-stakes/irreversible request is L4.
3. **Given** persisted traces, **When** the service restarts, **Then** historical traces keep their recorded level.

---

### User Story 2 - Difficulty classification still works when the smart router (Jev) is down (Priority: P1)

When the intelligent router that normally classifies turns is unavailable, slow, or erroring, the system still assigns a difficulty level using its fast local heuristic, and marks that the level came from the fallback rather than from the router.

**Why this priority**: The smart router can be rate-limited, down, or timing out. A trace must never lose difficulty information because an external classifier failed, and operators must be able to see which classifier produced the level.

**Independent Test**: Disable/force-fail the router (no credentials or error responses) and repeat the trace test above; verify runs still record a level with fallback provenance and combos still answer.

**Acceptance Scenarios**:

1. **Given** the router is unavailable or times out, **When** a combo request runs, **Then** the trace records a level derived from the local heuristic and marks its source as the fallback.
2. **Given** the router responds successfully, **When** a combo request runs, **Then** the trace records the router-provided level and marks its source as the router.
3. **Given** the router is failing repeatedly, **When** the circuit breaker is open, **Then** requests skip the router without waiting and still record a fallback level.

---

### User Story 3 - Latency viewable/groupable by difficulty (Priority: P2)

An operator wants to see average and worst-case combo latency per difficulty level (and per combo) to decide whether routing policy for a given level is too slow.

**Why this priority**: Recording level and duration only matters if the operator can compare levels. This is a read-only view over recorded traces.

**Independent Test**: With several runs across levels, view the trace/monitor data and confirm latency can be compared per level (e.g., L1 vs L4).

**Acceptance Scenarios**:

1. **Given** several runs at different levels, **When** the operator views combo traces, **Then** each run shows its level and latency, and the data can be filtered/grouped by level.
2. **Given** runs at the same level, **When** summarized, **Then** the count and average/worst latency for that level are derivable.

---

### Edge Cases

- A request whose prompt is empty or cannot be classified: safe default level (L3) and explicit fallback source.
- Router returns a valid route but no level: retain heuristic level with fallback source.
- Router responds after the routing wait window: level for this request stays the seeded fallback; late answer may still inform the next turn's sticky selection.
- Router fast-path for trivial prompts: level is L1 with router/fast-path provenance, not fallback.
- Existing persisted traces created before this feature have no level: they must render as "unknown/—" without errors.
- Forced/strict lock lanes and non-smart combo strategies: still record a level for trace purposes.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Every newly recorded combo trace (all combo strategies, all entry paths including fast-path, re-entry-skip, and orchestrate workers) MUST include the task difficulty level (L1–L4) as a top-level trace field, not only inside attempt metadata.
- **FR-002**: The trace MUST record the provenance of the level as one of `router` (smart router LLM or its formula pick), `fast-path` (trivial-prompt router fast path), or `heuristic` (local fallback).
- **FR-003**: When the smart router is unavailable, times out, errors, or its breaker is open, the system MUST still record a level from the heuristic fallback and MUST NOT fail the request.
- **FR-004**: When the router is slow beyond the routing wait window, the level recorded for that request MUST be the heuristic fallback (the router's late level may only affect later turns).
- **FR-005**: The heuristic level MUST be consistent with the levels used by the routing decisions (trivial/simple/moderate/high-stakes classification already used to skip panels, scale subtasks, or trigger fast paths).
- **FR-006**: Persisted traces MUST retain the level and provenance across restarts (including summaries/reloads of recent runs); they live in dedicated top-level trace fields backed by an additive database column migration.
- **FR-007**: The combo trace surface (API result + monitor UI) MUST expose the level and provenance for each run — run badge + provenance tooltip and level filter chips on the existing combo monitor — and render older traces without them gracefully.
- **FR-008**: The combo-traces API MUST include an additive server-side summary of per-level (and per combo-level) latency statistics — count, average, worst — without changing existing trace fields or breaking current consumers.
- **FR-009**: Existing trace fields (attempt durations, statuses, costs, tokens, assignments, correlation and planner metadata) MUST remain unchanged for current consumers.

### Key Entities

- **Combo Run Trace**: a record of one combo request: combo name, strategy, status, total elapsed time, cost, task difficulty level, level source, and per-attempt records (model, status, duration, cost, tokens, metadata).
- **Task Difficulty Level**: L1 (trivial) – L4 (high-stakes/irreversible); attached to a run trace.
- **Level Source**: which classifier produced the level — `router`, `fast-path`, or `heuristic`.
- **Recent Trace Summary**: read-only aggregation over recent traces (per combo, per level).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of new combo runs (across all combo strategies) record a difficulty level and its source.
- **SC-002**: With the smart router disabled, 100% of combo runs still record a fallback level and complete normally within the existing routing wait budget (no added wait beyond the current 400 ms routing window).
- **SC-003**: An operator can compare latency across L1–L4 (or filter runs to one level) from the trace surface, with per-level count/average/worst available within one refresh cycle.
- **SC-004**: Existing trace consumers (monitor card, error card, persisted traces from before this change) continue working with no regression: pre-existing traces render with "no level" and all prior fields intact.
- **SC-005**: No additional router (Jev) calls are introduced by this feature: level recording reuses the level already computed per request.

## Assumptions

- The existing L1–L4 classification semantics (trivial, simple, moderate, high-stakes) are authoritative; this feature records and surfaces them, it does not change routing behaviour.
- The current trace retention window (last ~100 runs) is sufficient for the per-level latency view; long-term aggregation of combo latency by level is out of scope for v1.
- The local heuristic (prompt-text regex) is an acceptable fallback classifier; no extra LLM call is made when the router fails.
- The level stored per run is the level for the turn's routing decision (seeded heuristic unless the router answered within the wait window).
- Dashboard changes are limited to showing/filtering level and level-based stats on the existing combo monitor; no new dashboard page is required.
