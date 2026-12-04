# Feature Specification: Combo Auto-Block Failed Models (with Jev Fallback)

**Feature Branch**: `002-combo-auto-block`

**Created**: 2026-12-04

**Status**: Draft

**Input**: User description: "cho feature tự động chặn failed models trong combo, thay thế nếu jev không hoạt động"

## Context

When running a multi-member combo (pool of AI models/providers), users currently see repeated failures if one member has quota limits, expired credentials, network problems, or is otherwise unable to respond. Because the ordering logic does not classify failure types, permanently-broken members continue to appear at the top of the call queue, especially when Jev (the smart routing agent) is paused, timed out, unavailable, or returns an empty/slow response. The user's experience is "Jev không làm được / model chết vẫn gọi liên tục", which wastes attempts and degrades throughput. The desired behavior is automatic blocking/benchmarking of failing combo members and a clean fallback path so calls still go to healthy providers — even when Jev is unavailable.

Additionally, users need visibility: right now blocked/demoted behavior is opaque, making diagnostics hard (why did this model keep failing? was it blocked?). The feature should expose status + actions (block/unblock, restore on timer, manual overrides) and audit trails for why each member got demoted/blocked.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Auto-block broken members inside combo (Priority: P1)

The system automatically detects failing combo members and blocks them from being picked, based on error type, while preserving healthy call flow through remaining healthy members. Users see a clear status per member and are never stuck with no provider.

**Why this priority**: This solves the primary pain point: burning attempts on dead models and confusing failure loops. Without it, other UX improvements only polish symptoms.

**Independent Test**: Run a combo of three members where one consistently returns an auth/quota/network error; verify that after the configured number/type of consecutive failures, the member stops receiving new calls but the other two continue serving requests normally. Dashboard shows the blocked status with reason.

**Acceptance Scenarios**:

1. **Given** a combo member has returned repeated failures, **When** the system reaches the configured block threshold for that failure kind, **Then** the member transitions to "blocked" state and is excluded from the picking order until either the block window expires or an operator restores it.
2. **Given** all non-dead combo members are blocked, **When** the next request comes in, **Then** the system uses the remaining healthy member (or any available pool model) instead of returning a failure due to no candidates.
3. **Given** a blocked member recovers and receives a successful response, **When** its recovery condition is satisfied (auto-unblock timer or explicit unblock), **Then** the member returns to the active selection pool.
4. **Given** Jev is busy/paused/erroring/returns late, **When** a call to the combo starts, **Then** the system still picks a healthy candidate via deterministic fallback ordering rather than stalling on Jev's answer.
5. **Given** a member fails with a permanent/recoverable flag indicating restoration after X seconds, **When** the timer elapses, **Then** the member is auto-restored for evaluation.

---

### User Story 2 - Replacement from pool when Jev cannot route (Priority: P2)

When Jev is unavailable or too slow, the system falls back to pool/model replacement rather than waiting or failing the call. Replacement must respect health scores, recent-success history, quota windows, and cost constraints.

**Why this priority**: Guarantees call continuity under degraded conditions (the exact scenario described). It also reduces Jev's blast radius as a single point of failure.

**Independent Test**: Simulate Jev timeout/pause and confirm the call completes using the fallback ordered list of healthy members without error. Verify that replaced-out model usage logs differ from normal routed calls.

**Acceptance Scenarios**:

1. **Given** Jev is paused or times out, **When** the current call requires routing, **Then** the system selects the highest-ranked healthy member according to configured fallback ordering rules.
2. **Given** the primary combo is exhausted (all blocked/dead), **When** a call is issued, **Then** the system optionally replaces with a model from the broader pool (not only the combo's members).
3. **Given** replacement occurs, **When** the original member becomes available again, **Then** routing resumes using the standard ordered list (no permanent stickiness change unless explicitly configured).
4. **Given** replacement selection violates a business policy (quota limit exceeded, wrong provider tier), **When** the call is placed, **Then** the system rejects and picks another valid candidate rather than silently using a disallowed one.

---

### User Story 3 - Visibility and controls for blocked/demoted states (Priority: P3)

Users can view which members are blocked, why, how long they will remain blocked, and take manual action (unblock, pin, re-evaluate). An activity log records every block/unblock event and the decision rationale.

**Why this priority**: Improves operational trust and makes troubleshooting faster. Operators can override or tune thresholds without digging into internals.

**Independent Test**: From the dashboard, trigger a member block (e.g., by causing N simulated errors) and verify the UI surface appears, displays reason/timer, and allows manual unblock — which immediately clears the block state in subsequent call decisions.

**Acceptance Scenarios**:

1. **Given** a member is blocked, **When** the user views the member detail, **Then** the UI shows current status, block reason classification, start time, estimated unlock time, and count of consecutive failures.
2. **Given** a member is blocked, **When** the operator chooses "Restore", **Then** the member moves back into the selection pool on the next call.
3. **Given** blocking occurs repeatedly across sessions, **When** the operator reviews the log, **Then** historical block events (including timestamps and outcomes) are visible for at least [configured retention, e.g., 30 days].
4. **Given** a previously-blocked member subsequently succeeds, **When** viewing its stats, **Then** success/failure ratios reset or account for the new recovery state appropriately (no stale degradation penalty).

---

### Edge Cases

- All members in a combo are blocked simultaneously; how do we avoid a total outage? System MUST retain at least one viable candidate (lowest-cost fallback) or return a controlled rejection with clear status rather than a hard timeout.
- Partial Jev responses arriving late; does a later-in-time correct response override an earlier fallback selection? Define a window/cancellation rule to avoid double-calls.
- Recovery vs temporary flaps: short-lived transient failures (network blips) should NOT cause persistent blocks unless a minimum consecutive-fail threshold is reached; conversely, quota-based blocks must respect provider-side reset windows and must not unblock prematurely before the next cycle.
- Mixed scenarios where Jev fails AND the fallback list contains unhealthy members: fallback must consider health scoring; prefer a slower healthy call over a fast incorrect attempt.
- Concurrent requests during member state transitions: blocking/unblocking must be serialized per member so a member isn't called concurrently while transition occurs.
- Re-block after partial success: if an allowed-recovery member blocks again within a cooldown window, accelerate re-blocking or escalate to longer hold period.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST classify each incoming failure into a category (transient, quota/credit, credential/auth, network, protocol mismatch, dead/permanent) and associate it with the responsible member.
- **FR-002**: System MUST apply different auto-block thresholds per failure category (shorter for transient/net, longer for quota/credential, immediate for dead when confirmed).
- **FR-003**: System MUST remove blocked members from the active call-picking order and place them behind healthy members until their block window expires or they are manually restored.
- **FR-004**: System MUST maintain a fallback pick sequence independent of Jev's real-time decision; when Jev is paused/late/unavailable/empty, this sequence serves calls.
- **FR-005**: System MUST surface a read-only health score/status for each member and allow operators to override block state via unblock/restore action.
- **FR-006**: System MUST record block/unblock events with timestamp, reason, threshold hit count, and acting user/operator (or auto-generated system action token).
- **FR-007**: System MUST ensure that no call originates from a member known to be in a blocked or dead state unless no alternative exists and operator has elected to force-send.
- **FR-008**: System MUST prevent blocking the last usable provider unless explicitly configured by operator; when all providers are blocked, present a graceful degradation pathway (retry-after window or explicit wait).
- **FR-009**: System MUST support optional pool-level replacement so combo calls can be routed to an external provider list when internal combo members exhaust availability.
- **FR-010**: System MUST persist member failure tracking state across restarts so blocking windows and thresholds survive process changes.

*Example of marking unclear requirements:*

- None required; scope is sufficiently bounded by default assumptions documented below.

### Key Entities *(include if feature involves data)*

- **Member**: Represents a provider/model slot inside a combo (has fields: id, name/provider alias, status active/blocked/dead/quota-hold/recovering, health score, consecutive_fail_count, block_reason_class, block_start_time, block_until_time, last_success_at, last_failure_at, retry_policy).
- **FailureEvent**: A discrete outcome from a call attempt capturing timestamp, error code/message, classification (transient/qualitative/credential/dead/etc.), latency, request_id, and originating combo/member context.
- **PoolModel**: A provider entry outside the combo used for replacement; carries same status/schema as Member plus pool-level quota and cost tiers.
- **BlockRule**: Configuration object defining thresholds per failure category (consecutive_failures_to_block, max_consecutive_before_dead_flag, auto_unblock_seconds, mandatory_wait_between_unblocks, last_alive_buffer, etc.).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: When a member exhibits class-typical failures above threshold, it transitions to blocked status within one business cycle (defined as ~[configurable] consecutive failures or [time_window]) and remains blocked until the auto-unblock timer fires or operator restores it.
- **SC-002**: Under degraded Jev conditions (timeout/pause/empty response), at least [X]% of calls complete via fallback routing within the existing SLA/target latency budget compared to baseline behavior without fallback.
- **SC-003**: No call is served by a member classified as blocked/dead under normal operation, except under operator-forced mode; measurable by monitoring outgoing call metadata for blocked-state invocations.
- **SC-004**: The dashboard exposes accurate per-member block status and reason within [Y] seconds of the triggering event reaching the system.
- **SC-005**: After restoration, the member's prior failure counts are accounted for such that its risk profile reflects post-unblock reality (no phantom high-degradation lingering beyond [Z] recovery window).
- **SC-006**: Total support tickets / operator escalations related to repeated combo member failures decrease by at least [measured]% within [measurement window] after adoption of this feature versus baseline.

*(Metrics placeholders like X/Y/Z may be tuned to site-specific baselines prior to release.)*

## Assumptions

- The existing orchestration layer already maintains a request-scoped benchmark ("bench") that suppresses members temporarily after a small cluster of failures; this feature extends bench semantics into the full combo pipeline including when Jev is unavailable.
- Failure kinds relevant to combos map cleanly onto provider API signals (HTTP codes, payload shapes, retry headers) and can be categorized without invasive inspection of application-level business logic.
- Operators will review dashboards periodically rather than reacting in real-time to each transient flap, so minor misclassification tolerance is acceptable.
- Jev unavailability is interpreted broadly as: paused (operator-initiated), timed out, crashed/missing, returned empty/no ranking, or responded after a configured cutoff window.
- Persistence strategy for member state uses the project's chosen data store (SQL/document cache); implementation specifics are deferred to planning.
- Default thresholds reflect typical enterprise model-provider patterns (e.g., short hold for quota exhaustion, medium hold for transient net issues, immediate dead-flag for auth expiry) unless overridden by configuration.
- No mobile/web UI redesign is part of this feature; only the operational dashboard surfaces needed are extended.
- Replacement behavior prefers lowest-cost healthy member first; secondary tiebreakers include health score and recent-success history.
- Operator override is a deliberate exception and recorded in logs with the overriding identity for auditability.
