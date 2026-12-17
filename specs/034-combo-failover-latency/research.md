# Research: Combo Failover Latency Reduction

## Decision: Extend existing bench/fairness mechanism
- **Decision**: Add skip-benched, fast-fail timeout, hedging, and parallel probing on top of existing `markComboMember`, `benchOrdered`, and `fairnessOrdered`.
- **Rationale**: Existing mechanism already tracks fail streak, bench windows, and drops; extending avoids replacing proven behavior.
- **Alternatives considered**: Full rewrite of combo router; rejected due to risk and scope.

## Decision: Configurable thresholds
- **Decision**: Introduce config knobs with safe defaults; default behavior remains current.
- **Rationale**: Allows tuning without breaking existing combos.
- **Alternatives considered**: Hardcoded thresholds; rejected for operational flexibility.

## Decision: Bounded parallel probing
- **Decision**: Probe top-K healthy candidates in parallel only for combos above configured size.
- **Rationale**: Reduces time-to-first-success for large combos while limiting resource usage.
- **Alternatives considered**: Always parallel; rejected due to quota/cost risk.