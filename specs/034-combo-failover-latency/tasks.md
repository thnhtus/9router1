# Tasks: Combo Failover Latency Reduction

**Input**: Design documents from `/specs/034-combo-failover-latency/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md

> **Implementation status — 2026-12-17 (completed).** All tasks below are implemented and covered by
> `tests/unit/combo-failover-latency.test.js` + `tests/unit/combo-failover-latency-034.test.js`.
> Follow-up of the partial commit `61a37a2a`: the settings defaults existed there, but skip-benched
> was never wired, probing did not exist, max-in-flight was not honored, and the health helper/tests
> were missing. This pass closes those gaps:
> - `handleComboChat` accepts `skipBenched`, `maxInFlight`, `probeThreshold`, `probeMaxParallel`.
> - `chat.js` passes those from `settings.comboFailover*` (top-level and nested combo paths).
> - `getComboMemberHealth()` (short-lived cache over the hydrated fairness map) drives ordering/probing.
> - Bounded parallel probing races the leading `probeMaxParallel` members, cancels losers, prefetches
>   the winner into the normal peek/failover loop, and falls back to sequential order when all fail.
> - Hedging is generalized to `maxInFlight` (leader + up to N-1 hedges), first success cancels the rest.
> - Trace attempts now carry `probe` state (won/cancelled/failed) via `trace.note`.
> - Verified: `npx vitest run --config tests/vitest.config.js tests/unit/combo-*.test.js` → 141 passed;
>   `npx eslint` clean on changed files; full suite vs `master` shows the same 24 pre-existing failures
>   (no new failures).

## Phase 1: Setup

- [x] T001 Review combo failure handling code in `open-sse/services/combo.js`
- [x] T002 [P] Identify config location for combo failover settings in `src/lib/db/repos/settingsRepo.js`

## Phase 2: Foundational

- [x] T003 Add combo failover config fields (fast-fail timeout, skip-benched, hedge delay, max in-flight, dead threshold, probe threshold, probe max parallel)
- [x] T004 [P] Add short-lived health cache helper for combo members (`getComboMemberHealth`, backed by the hydrated fairness map)
- [x] T005 Update `markComboMember` to record `lastSuccessAt` and support configurable dead threshold

## Phase 3: User Story 1 - Faster failover (Priority: P1)

- [x] T006 [US1] Implement fast-fail timeout per member attempt in combo chat flow (`chat.js` settings defaults + engine attempt timeout)
- [x] T007 [US1] Add skip-benched-first-pass option to `benchOrdered` and wire it through `handleComboChat`/`chat.js`
- [x] T008 [US1] Ensure benched members remain fallback when healthy members fail

## Phase 4: User Story 2 - Reduce impact of known-bad members (Priority: P2)

- [x] T009 [US2] Add configurable dead-member removal threshold (`comboFailoverDeadThreshold` → `dropFails`)
- [x] T010 [US2] Integrate short-lived health cache to avoid immediate retries
- [x] T011 [US2] Record and clear bench state on success

## Phase 5: User Story 3 - Controlled parallel probing (Priority: P3)

- [x] T012 [US3] Implement bounded parallel probing for combos above configured size
- [x] T013 [US3] Cancel outstanding probes on first success
- [x] T014 [US3] Fall back to sequential probing if all probes fail

## Final Phase: Polish & Cross-Cutting

- [x] T015 Add observability for bench, health, and probe state (health map + `probe` trace field)
- [x] T016 [P] Add tests for fast-fail, skip-benched, hedging, and parallel probing
- [x] T017 Validate no empty combos and request-scoped errors excluded (skip-benched only when a healthy member remains; request-scoped 4xx never touch health)
