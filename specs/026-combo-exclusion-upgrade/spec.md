# Feature Specification: Combo Exclusion Upgrade

**Feature Branch**: `026-combo-exclusion-upgrade`

**Created**: 2026-12-11

**Status**: Draft

**Input**: User description: "lên plan để nâng cấp cơ chế loại trừ giúp tôi" (upgrade the combo model exclusion mechanism). Evidence gathered before this spec: of 163 tracked `worker` members, 97 kept failing (53,117 failed attempts) without being removed or durably benched; last 3000 traces wasted 786 minutes in failed attempts. Root causes: only "model gone" errors count toward removal, a single success resets the failure streak, bench windows are short (15s–10min), and quota/credential failures (the majority) never count.

## Clarifications

### Session 2026-12-11

- Q: Ngưỡng xoá khỏi combo cho model "chết hẳn" nên là bao nhiêu? → A: Permanent errors (model-gone, credential revoked, deprecated) remove immediately; temporary errors (quota/transient/network) only bench, never remove.
- Q: Khi lỗi tạm thời lặp lại, bench nên kéo dài bao lâu? → A: Exponential bench (double on repeat, cap 1h) by class: quota/credential start several minutes, transient/network start short.
- Q: Khi member vừa thành công, bộ đếm lỗi nên được xử lý thế nào? → A: Each success decrements the counter by 1 (floor 0).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Stop paying for chronically failing members (Priority: P1)

As the operator of 9Router, when a combo member keeps failing across many requests (for any failure class), I want the combo to stop putting it first in the attempt order for a meaningful period, so my requests are answered without waiting through the same broken member every turn.

**Why this priority**: This is the direct source of the latency the user observed: repeated failed attempts burn wall-clock time on every request. Benching by kind already exists but expires quickly and is bypassed by frequent successes.

**Independent Test**: Feed a combo where one member always fails with a quota-class error and another always answers; after a repeated failure the bad member must stop being attempted first, and the median response time must drop toward the good member's.

**Acceptance Scenarios**:

1. **Given** a combo member that failed with a quota-class error twice recently, **When** a new request arrives, **Then** that member is ordered after healthy members.
2. **Given** a member that failed 5 times in a row with mixed failure classes, **When** the next request arrives, **Then** it is still demoted even if it succeeded once in between.
3. **Given** every member of a combo is failing, **When** a request arrives, **Then** the system still attempts members (never returns "busy" merely because all are demoted) and the least-recently-failed member is tried first.

---

### User Story 2 - Remove truly dead members without operator action (Priority: P1)

As the operator, when a member is permanently gone (provider says the model does not exist, is deprecated, or its credential is permanently revoked), I want it removed from the combo automatically and visibly, so the combo list stays accurate.

**Why this priority**: Deprecation/dead-member handling exists but is inconsistent across failure classes; dead members with a credential error can linger forever.

**Independent Test**: With a combo containing a member whose provider reports it as permanently gone (deprecated or revoked credential), repeated requests must end with the member removed from the combo and listed as removed in the combo health view.

**Acceptance Scenarios**:

1. **Given** a member whose model was deprecated upstream, **When** it fails once, **Then** it is removed from the combo.
2. **Given** a member whose credential is permanently rejected, **When** it fails once, **Then** it is removed from the combo immediately, same as other permanent failures.
3. **Given** a member was removed, **When** the operator restores it from the combo view, **Then** its failure history is cleared and it is attempted normally again.

---

### User Story 3 - See why a member is excluded (Priority: P2)

As the operator troubleshooting latency, I want each combo member to show its current state (healthy, benched with remaining time, removed with reason and time), so I can tell whether exclusion is working.

**Why this priority**: The user already investigated manually in the database; the dashboard must explain the state without it.

**Independent Test**: Open the combo view after forcing failures on one member; it must show the member as benched with a countdown, then as removed with a reason, without reading the database.

**Acceptance Scenarios**:

1. **Given** a member is benched, **When** the combo view loads, **Then** the member shows a "benched" badge with remaining time and failure class.
2. **Given** a member is removed, **When** the combo view loads, **Then** the member is listed separately as removed with the reason.

---

### User Story 4 - Exclusion state survives restarts (Priority: P2)

As the operator, when the server restarts, I want benched/removed members to keep their state so a restart does not re-introduce the same failing members.

**Why this priority**: If state were process-memory only, every restart would reset the exclusion and reintroduce latency.

**Independent Test**: Bench a member, restart the process, and verify the member is still benched (or removed) after restart.

**Acceptance Scenarios**:

1. **Given** a benched member with remaining bench time, **When** the process restarts, **Then** the member is still benched until the original expiry.
2. **Given** a bench window expired during downtime, **When** the process restarts, **Then** the member is eligible again.

### Edge Cases

- A combo with a single member: it must never be removed (a combo must keep at least one member).
- A member that is itself a combo/alias (no provider prefix): it must not be removed from its parent combo; failures belong to its own members.
- A member with alternating success/failure: demotion must reflect recent failure density, not a streak reset by one success.
- Client aborted request: must not penalize the member.
- Request-scoped rejections (invalid parameters, context overflow): must not count toward removal or long benches, because another member may serve the same request.
- Concurrent drops: two removals at the same time must not overwrite each other.
- Restore of a removed member: clears its state, never resurrects the bench silently.
- All members benched: requests must still be attempted, in order of least-recent failure.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST track per-member health per combo: consecutive failures, recent failure density, last failure class, last error text/time, bench expiry, and removal timestamp/reason.
- **FR-002**: The system MUST count failures of every non-request-scoped class (transient, network, quota, credential, model-gone) toward demotion, while only permanent classes (model-gone, permanently revoked credential, deprecated) count toward removal.
- **FR-003**: The system MUST NOT reset a member's removal counter on a single success; each success decrements the counter by one (never below zero), so a member recovers only through sustained success.
- **FR-004**: The system MUST bench a repeat-failing member for a class-dependent minimum window (quota and credential at least several minutes; transient and network shorter), and MUST extend the window exponentially while failures continue, capped at one hour.
- **FR-005**: The system MUST order attempts to try healthy members before benched members, and least-recently-failed members before recently-failed ones when all are benched.
- **FR-006**: The system MUST remove a member from the combo on its first permanent failure (model-gone, permanently revoked credential, deprecated), persist that removal, and NEVER remove the last member of a combo or a nested combo/alias member. Temporary failure classes (quota, transient, network) MUST never trigger removal, only benching.
- **FR-007**: The system MUST persist exclusion state durably so it survives process restart, and MUST discard expired bench windows on load.
- **FR-008**: The system MUST expose per-combo member health (state, remaining bench time, failure class, reason, removal time) through the dashboard and the combo API.
- **FR-009**: The system MUST allow the operator to restore a removed member; restoring MUST clear that member's failure state.
- **FR-010**: The system MUST record an audit event for each bench, removal, and restore, with combo, member, class, and failure count.
- **FR-011**: The system MUST NOT count client-aborted or request-scoped failures toward any member penalty.
- **FR-012**: The system MUST keep attempt ordering stable for members with no failure history (no behavior change for healthy combos).
- **FR-013**: The system MUST allow per-combo configuration to disable automatic removal (removal threshold 0 = off); when enabled, permanent failures remove on the first occurrence.
- **FR-014**: The system MUST record, for each request, the number of failed attempts and the time spent in them, so the effect of exclusion can be measured.

### Key Entities

- **Combo Member Health**: per combo + member: consecutive failure count, total success/failure counts, recent failure timestamps, last failure class and error, bench expiry, removal timestamp and reason, deprecated flag.
- **Exclusion Event**: audit record of a bench, removal, or restore action with combo, member, class, failure count, and timestamp.
- **Combo Strategy Settings**: per-combo configuration including removal threshold (0 = off) and any bench window overrides.
- **Request Attempt Trace**: per request, ordered attempts with model, status, failure class, duration, and success.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Median total response time for combo-routed requests drops by at least 30% compared with the measured baseline (median 2.9 s, average 5.7 s over the last 1000 requests), under the same traffic.
- **SC-002**: The share of requests whose failed attempts consume more than 10 seconds drops from the measured baseline (about 15% of requests) to below 5%.
- **SC-003**: Members with a failure-to-success ratio worse than 10:1 stop being attempted first within one request after their second repeated failure, verified for every failure class.
- **SC-004**: 100% of members that the provider reports as permanently gone (model-gone, revoked credential, deprecated) are removed from their combo on the first such failure, and the removal is visible in the combo view.
- **SC-005**: No combo ever ends up with zero members, and no nested combo/alias is ever removed from its parent.
- **SC-006**: After a restart, no member with unexpired bench state is attempted before healthy members.
- **SC-007**: An operator can determine, from the combo view alone, why each excluded member is excluded (class + reason + time) for 100% of excluded members.

## Assumptions

- Single server instance using the existing shared local database; multi-instance concurrency beyond the current in-process lock is out of scope for this feature.
- The existing failure-class classification (transient, network, quota, credential, model) is the basis; no new upstream error taxonomy is introduced.
- Existing combo strategies (fallback, round-robin, smart, fusion, orchestrate, plan-execute) all benefit from the same member-health ordering; no strategy is removed.
- The dashboard combo page already renders member health fields and is extended rather than rebuilt.
- Removal is reversible by the operator (restore action exists).
- Permanent failures remove immediately (threshold applies only as an on/off switch: 0 disables removal); the new behavior is primarily about counting classes correctly, decaying instead of resetting, and extending bench windows for temporary failures.
- Baseline metrics come from the local request history (last 1000 requests) measured on 2026-12-11.
