# Feature Specification: Combo Failover Latency Reduction

**Feature Branch**: `034-combo-failover-latency`

**Created**: 2026-12-16

**Status**: Draft

**Input**: User description: "Upgrade combo failover so failed member handling does not make request too slow: fail-fast, skip benched members, controlled hedging, faster dead-member drop, pre-flight health cache, and parallel probing for large combos."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Faster failover on member errors (Priority: P1)

When a combo member fails during a request, the system should move to the next healthy member quickly instead of waiting for long timeouts.

**Why this priority**: Long request latency is the primary pain point when a combo contains failing providers.

**Independent Test**: Can be tested by routing a request through a combo where the first member is configured to fail; verify the response completes within the configured fast-fail window and uses a healthy member.

**Acceptance Scenarios**:

1. **Given** a combo whose first member fails immediately, **When** a chat request is sent, **Then** the system tries the next healthy member and returns a successful response without waiting for the full default timeout.
2. **Given** a member has recently failed and is benched, **When** a new request is routed, **Then** that member is not attempted first unless all healthy members have failed.

### User Story 2 - Reduced impact of known-bad members (Priority: P2)

Members that have recently failed should be temporarily skipped or deprioritized, and members confirmed gone should be removed sooner.

**Why this priority**: Prevents paying repeated latency and cost to members already known to be unhealthy.

**Independent Test**: Can be tested by marking a member as benched, sending requests, and verifying it is skipped or attempted last; verify dead members are removed after fewer consecutive failures.

**Acceptance Scenarios**:

1. **Given** a member is benched, **When** a request is processed, **Then** healthy members are tried first and the benched member is only used as fallback.
2. **Given** a member returns a model-gone error repeatedly, **When** the configured dead-failure threshold is reached, **Then** the member is removed from the combo.

### User Story 3 - Controlled parallel probing for large combos (Priority: P3)

For combos with many members, the system should probe a small set of healthy candidates in parallel to reduce time-to-first-success.

**Why this priority**: Large combos such as `worker` can have dozens of members, making sequential probing slow.

**Independent Test**: Can be tested with a large combo and multiple healthy candidates; verify time-to-first-success is lower than sequential probing while resource usage remains bounded.

**Acceptance Scenarios**:

1. **Given** a combo with more than a configured threshold of members, **When** a request is routed, **Then** the system probes up to a configured number of healthy candidates in parallel and uses the first successful response.
2. **Given** parallel probing is enabled, **When** one candidate succeeds, **Then** outstanding candidate requests are cancelled.

## Edge Cases

- What happens when all members are benched or unhealthy? The system should still try benched members as fallback rather than failing immediately.
- How does the system handle a member that succeeds after being benched? Its fail streak and bench state should be cleared or reduced.
- What happens when parallel probing candidates all fail? The system should fall back to sequential probing of remaining members.
- How does the system avoid quota exhaustion from hedging? Hedging must be bounded by configured limits and cancelled on first success.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST support a configurable fast-fail timeout for combo member attempts.
- **FR-002**: System MUST allow latency-critical requests to skip benched members on the first pass.
- **FR-003**: System MUST retain benched members as fallback when no healthy member succeeds.
- **FR-004**: System MUST support controlled hedging with a configurable delay and maximum number of in-flight requests.
- **FR-005**: System MUST cancel outstanding hedged requests when the first successful response is received.
- **FR-006**: System MUST support a configurable dead-member removal threshold lower than the current default for confirmed model-gone errors.
- **FR-007**: System MUST maintain a short-lived health cache for member outcomes to avoid repeated immediate retries.
- **FR-008**: System MUST support parallel probing of a bounded number of healthy candidates for combos above a configured size.
- **FR-009**: System MUST preserve existing behavior for request-scoped validation errors so they do not count as member failures.
- **FR-010**: System MUST expose bench, health, and probe state for observability.

### Key Entities *(include if feature involves data)*

- **Combo Member Health**: Tracks fail streak, bench window, last error, removal state, and last success time for a member.
- **Probe Candidate Set**: The subset of healthy members selected for parallel probing in large combos.
- **Hedge Policy**: Configuration for delay, maximum in-flight requests, and cancellation behavior.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For combos with at least one healthy member, 95% of requests complete within the configured fast-fail budget instead of waiting for full member timeouts.
- **SC-002**: Benched members are not attempted first in at least 95% of requests while healthy members are available.
- **SC-003**: Combos with more than 20 members show at least 30% reduction in time-to-first-success when parallel probing is enabled.
- **SC-004**: No increase in quota exhaustion incidents attributable to hedging beyond configured limits.
- **SC-005**: Dead members are removed within the configured threshold of consecutive failures, with no empty combos created.

## Assumptions

- Existing combo fairness, bench, and drop mechanisms remain the foundation; this feature extends them rather than replacing them.
- Configuration values have safe defaults so existing combos behave as before unless explicitly tuned.
- Parallel probing is opt-in or threshold-gated to avoid unnecessary resource usage.
- Request-scoped validation errors continue to be excluded from member failure tracking.