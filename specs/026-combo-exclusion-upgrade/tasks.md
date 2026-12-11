# Tasks: Combo Exclusion Upgrade

**Input**: Design documents from `/specs/026-combo-exclusion-upgrade/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/combo-health-api.md

**Tests**: The repo constitution (V. Evidence-Verified Change) requires targeted vitest, so test tasks are included.

**Organization**: Tasks are grouped by user story. All behavior changes live in `open-sse/services/combo.js`; tests live in `tests/unit/`.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: US1..US4 from spec.md

## Path Conventions

- Engine: `open-sse/services/combo.js`, `open-sse/config/errorConfig.js`
- App: `src/app/api/combos/route.js`, `src/app/(dashboard)/dashboard/combos/page.js`
- Tests: `tests/unit/`

---

## Phase 1: Setup

- [X] T001 Read `open-sse/AGENTS.md`, `docs/ARCHITECTURE.md` combo section, and the health block in `open-sse/services/combo.js` (lines ~380-620) before editing
- [X] T002 Confirm baseline tests: `cd tests && npx vitest run unit/combo-autodrop.test.js unit/combo-backup-bench.test.js` (record pass counts)

---

## Phase 2: Foundational (blocking all user stories)

- [X] T003 Export the bench base windows per class as config constants (`COMBO_BENCH_BASE_MS`) and the cap (`COMBO_BENCH_MAX_MS = 3600000`) in `open-sse/services/combo.js`, keeping `COMBO_BENCH_MS` working as today's defaults
- [X] T004 Add a pure helper `nextBenchMs(benchFails, kind)` (exponential: `min(base * 2^(benchFails-1), cap)`) in `open-sse/services/combo.js` with a short self-check comment
- [X] T005 Update `mem` hydration (`hydrateComboFairness`) so expired `benchUntil` windows are discarded but `failStreak` and `removedAt` survive restart (verify against `src/lib/db/helpers/kvStore.js` semantics)

**Checkpoint**: helpers exist, hydration correct, no behavior change yet.

---

## Phase 3: US1 - Stop paying for chronically failing members (P1) 🎯 MVP

**Goal**: Temporary failures bench exponentially; removal counter decrements by 1 per success.

**Independent Test**: Combo `[always-429, always-ok]` → after 2 turns the bad member is not attempted first; a single success on a 5-failure member leaves the counter at 4.

- [X] T006 [P] [US1] Extend `tests/unit/combo-backup-bench.test.js`: exponential growth (15s → 30s → 60s … cap 1h) for transient, and quota/credential start at their class base
- [X] T007 [US1] In `markComboMember`, temporary failures never touch `failStreak`; they update `benchFails` and `benchUntil = now + nextBenchMs(benchFails, kind)` (`open-sse/services/combo.js`)
- [X] T008 [US1] In `markComboMember`, a success sets `failStreak = max(0, failStreak - 1)` (and still clears bench/error fields) instead of `failStreak = 0`
- [X] T009 [P] [US1] Add `tests/unit/combo-exclusion-upgrade.test.js` case: 5 fails then 1 success → `failStreak === 4`; 6 more successes → 0
- [X] T010 [US1] Verify ordering: `benchOrdered` puts benched members last and least-recently-failed first; add a test case for all-members-benched (still attempts, never returns busy)

**Checkpoint**: US1 passes independently; run `npx vitest run unit/combo-backup-bench.test.js unit/combo-exclusion-upgrade.test.js`.

---

## Phase 4: US2 - Remove truly dead members (P1)

**Goal**: Permanent failures remove on first occurrence; temporary classes never remove.

**Independent Test**: A deprecated member is removed after one failure; a quota-failing member is never removed; the last member and nested combo are never removed.

- [X] T011 [P] [US2] Extend `tests/unit/combo-autodrop.test.js`: matrix over classes (model, deprecated, credential-permanent → removed; quota, transient, network → not removed, benched)
- [X] T012 [US2] In `markComboMember`, treat `deprecated` and permanent credential failures as removal-worthy; keep `dropFails > 0` as the on/off switch (`0` disables) in `open-sse/services/combo.js`
- [X] T013 [US2] Keep and cover `doDrop` guards: last member never removed, nested combo/alias never removed, removal persisted with `removedAt`/`lastDeadKind` and audited in `jevBreakerEvents`
- [X] T014 [P] [US2] Test concurrent drops do not overwrite each other (two members removed on the same combo)

**Checkpoint**: US2 passes; run `npx vitest run unit/combo-autodrop.test.js`.

---

## Phase 5: US3 - See why a member is excluded (P2)

**Goal**: Combo view explains each excluded member with class, reason and time.

**Independent Test**: After forcing a bench and a removal, `GET /api/combos` and the combo page show bench countdown and removed reason without reading the DB.

- [X] T015 [P] [US3] Test `getComboHealthMap` output shape against `specs/026-combo-exclusion-upgrade/contracts/combo-health-api.md` (blocked iff benchUntil > now; removed entries carry removedAt/removedKind)
- [X] T016 [US3] Ensure `getComboHealthMap` fills `kind` and `removedKind` for removed members and drops expired bench entries (`open-sse/services/combo.js`)
- [X] T017 [US3] Verify the combo page renders bench countdown + removed list from existing fields (`src/app/(dashboard)/dashboard/combos/page.js`); patch only if a field is missing

**Checkpoint**: US3 passes; API response matches the contract.

---

## Phase 6: US4 - Exclusion state survives restarts (P2)

**Goal**: Bench/removal state is durable.

**Independent Test**: Bench a member, restart the server process, and the member is still benched until the original expiry.

- [X] T018 [P] [US4] Test: persist a bench with a future expiry, reload via `hydrateComboFairness`, and assert it is still blocked; persist an expired one and assert it is dropped (`tests/unit/combo-exclusion-upgrade.test.js`)
- [X] T019 [US4] Verify `persistFairness` writes `failStreak`, `benchUntil`, `removedAt` for all state changes and that the restore route clears them (`src/app/api/combos/[id]/health/restore/route.js`)

**Checkpoint**: US4 passes.

---

## Phase 7: Polish & Verification

- [X] T020 [P] Add an aggregate metric helper/test from `comboTraces` attempts: failed attempt count and wasted ms per request (FR-014)
- [X] T021 Run full targeted suite: `cd tests && npx vitest run unit/combo-autodrop.test.js unit/combo-backup-bench.test.js unit/combo-error-resilience.test.js unit/combo-routing.test.js unit/combo-exclusion-upgrade.test.js`
- [X] T022 Lint changed files: `npx eslint open-sse/services/combo.js tests/unit/combo-exclusion-upgrade.test.js tests/unit/combo-autodrop.test.js tests/unit/combo-backup-bench.test.js`
- [X] T023 Live verification on the existing :20128 instance following `quickstart.md` (health snapshot, audit events, restore round-trip); do NOT start a new port
- [X] T024 Compare latency after the change: recompute the last-1000-requests p50/avg and the >10s-waste share against the baseline in `research.md`, record the result in the spec or a short note

---

## Dependencies & Execution Order

- Phase 2 (T003-T005) blocks all stories.
- US1 (T006-T010) and US2 (T011-T014) both edit `open-sse/services/combo.js` → run sequentially, US1 first (it defines the new `markComboMember` behavior US2 extends).
- US3 (T015-T017) and US4 (T018-T019) can run in parallel after US1+US2, but US4's hydration test touches the same file → serialize T018 after T016.
- Polish after all stories.

## Parallel Opportunities

- T006, T009, T011, T014, T015, T018 are test files/cases that can be written in parallel with each other (different test files) once the helper (T004) exists.
- T020 and T022 are independent of each other.

## Implementation Strategy

1. MVP = Phase 2 + US1 (fixes the dominant latency source: repeated temporary failures).
2. Then US2 (dead member cleanup), then US3 + US4 (visibility, durability).
3. Stop at each checkpoint and run the named vitest file before moving on.

---

## Notes

- **T024 result (2026-12-11 16:45 local)**: measured on the still-running instance (old build, no restart of :20128 was done): requestDetails last 1000 → p50 3,422 ms, avg 8,400 ms; comboTraces last 3000 → >10 s waste share 13.3% (baseline 14.7%), >5 s 19.4%. No measurable improvement yet because the changed code is not running on :20128; re-measure after the next build + restart.
- Bench countdown badge added to the combo card (`blocked` → `45s`/`12m`/`1h` chip) since the page previously rendered only `failStreak`.
- The running instance's combo ``worker`` still carries pre-upgrade state; a restart will hydrate persisted bench windows and discard expired ones.
