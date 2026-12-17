# Implementation Plan: Combo Failover Latency Reduction

**Branch**: `034-combo-failover-latency` | **Date**: 2026-12-16 | **Spec**: `/specs/034-combo-failover-latency/spec.md`

**Input**: Feature specification from `/specs/034-combo-failover-latency/spec.md`

## Summary

Reduce latency of combo requests when members fail by adding fail-fast timeouts, skip-first-pass for benched members, controlled hedging, faster dead-member removal, short-lived health cache, and bounded parallel probing for large combos. The change extends existing combo fairness/bench/drop mechanisms in `open-sse/services/combo.js` and combo chat handling.

## Technical Context

**Language/Version**: JavaScript (Node.js, Next.js app)
**Primary Dependencies**: Next.js, open-sse combo service, local DB repos
**Storage**: SQLite (combo health/fairness persistence)
**Testing**: Node-based unit/integration tests under `tests/`
**Target Platform**: Local 9Router server
**Project Type**: Web service + library
**Performance Goals**: 95% requests within fast-fail budget; 30% reduction time-to-first-success for large combos
**Constraints**: No empty combos; hedging bounded; request-scoped errors do not count as failures
**Scale/Scope**: Combos with up to ~60 members (e.g. worker)

## Constitution Check

GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.

- Preserve existing combo safety: never drop last member.
- Keep request-scoped validation errors excluded from failure tracking.
- Maintain observability via existing breaker events.

## Project Structure

### Documentation (this feature)

```text
specs/034-combo-failover-latency/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
└── contracts/
```

### Source Code (repository root)

```text
open-sse/services/combo.js
src/sse/handlers/chat.js
src/sse/services/model.js
tests/
```

**Structure Decision**: Extend existing combo service and chat handler; add config knobs and health cache; add tests.

## Complexity Tracking

No constitution violations. No justification required.