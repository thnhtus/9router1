# Tasks: Combo Failover Latency Reduction

**Input**: Design documents from `/specs/034-combo-failover-latency/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md

## Phase 1: Setup

- [x] T001 Review combo failure handling code in `open-sse/services/combo.js`
- [x] T002 [P] Identify config location for combo failover settings in `src/lib/localDb` or settings

## Phase 2: Foundational

- [x] T003 Add combo failover config fields (fast-fail timeout, skip-benched, hedge delay, max in-flight, dead threshold, probe threshold, probe max parallel)
- [x] T004 [P] Add short-lived health cache helper for combo members
- [x] T005 Update `markComboMember` to record `lastSuccessAt` and support configurable dead threshold

## Phase 3: User Story 1 - Faster failover (Priority: P1)

**Goal**: Failed members do not delay requests excessively.

- [x] T006 [US1] Implement fast-fail timeout per member attempt in combo chat flow (`src/sse/handlers/chat.js` / `open-sse/services/combo.js`)
- [x] T007 [US1] Add skip-benched-first-pass option to `benchOrdered`
- [x] T008 [US1] Ensure benched members remain fallback when healthy members fail

## Phase 4: User Story 2 - Reduce impact of known-bad members (Priority: P2)

**Goal**: Benched members skipped and dead members removed sooner.

- [x] T009 [US2] Add configurable dead-member removal threshold
- [x] T010 [US2] Integrate short-lived health cache to avoid immediate retries
- [x] T011 [US2] Record and clear bench state on success

## Phase 5: User Story 3 - Controlled parallel probing (Priority: P3)

**Goal**: Faster time-to-first-success for large combos.

- [x] T012 [US3] Implement bounded parallel probing for combos above configured size
- [x] T013 [US3] Cancel outstanding probes on first success
- [x] T014 [US3] Fall back to sequential probing if all probes fail

## Final Phase: Polish & Cross-Cutting

- [x] T015 Add observability for bench, health, and probe state
- [x] T016 [P] Add tests for fast-fail, skip-benched, hedging, and parallel probing
- [x] T017 Validate no empty combos and request-scoped errors excluded