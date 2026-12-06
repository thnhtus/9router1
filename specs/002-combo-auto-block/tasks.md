---
description: "Task list for Combo Auto-Block Failed Models (002-combo-auto-block)"
---

# Tasks: Combo Auto-Block Failed Models (with Jev Fallback)

**Feature**: `specs/002-combo-auto-block/`  
**Input**: [spec.md](./spec.md), [plan.md](./plan.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/combo-health.contract.md](./contracts/combo-health.contract.md)

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: `US1` (Auto-block broken members), `US2` (Jev fallback & replacement), `US3` (Visibility, manual restore & audit)

---

## Phase 1: Setup & Baseline

- [x] T001 Audit existing combo drop/fairness/health paths in `open-sse/services/combo.js` and `open-sse/config/errorConfig.js` (verified in commit `bc5b8316`)
- [x] T002 [P] Document feature specification, research, data model, contracts, and quickstart under `specs/002-combo-auto-block/`

---

## Phase 2: Foundational (Error Classification & Persistence)

- [x] T003 Define `COMBO_BENCH_MS`, `COMBO_BENCH_MIN_FAILS = 2`, and `benchMsFor(errKind)` in `open-sse/services/combo.js` (verified in commit `bc5b8316`)
- [x] T004 Persist `benchUntil`, `benchFails`, `lastFailKind`, `lastError`, and `lastErrorAt` in `fairnessKv` (`persistFairness`) and prune expired `benchUntil <= now` in `hydrateComboFairness` in `open-sse/services/combo.js` (verified in commit `bc5b8316`)

---

## Phase 3: User Story 1 — Auto-block broken members inside combo (Priority: P1) 🎯 MVP

**Goal**: Repeated recoverable failures bench the member to the tail of candidate order; permanent `MODEL` (404) failures drop after 5 failures; single blips never bench; last member is never dropped.

**Independent Test**: `cd tests && npx vitest run unit/combo-backup-bench.test.js`

- [x] T005 [US1] Update `markComboMember()` in `open-sse/services/combo.js` to track `benchFails`, set `benchUntil` at `COMBO_BENCH_MIN_FAILS`, reset bench state on success, and keep `dead === true` counting toward `COMBO_DROP_FAILS` (verified in commit `bc5b8316`)
- [x] T006 [US1] Classify thrown transport faults (`ERROR_KIND.NETWORK`) and zero-content 200 responses (`ERROR_KIND.TRANSIENT`) as benchable failures in `handleComboChat()` in `open-sse/services/combo.js` (verified in commit `bc5b8316`)
- [x] T007 [US1] Filter deleted combos in `getComboHealthMap()` and clear/purge health on combo edit/delete via `clearComboMemberHealth` / `purgeComboHealth` in `open-sse/services/combo.js` and `src/app/api/combos/[id]/route.js` (verified in commit `bc5b8316`)
- [x] T008 [P] [US1] Add unit tests for repeat 5xx, repeat 429/quota, thrown network errors, quota-hold outliving `FAIR_ERR_TURNS`, and combo deletion cleanup in `tests/unit/combo-backup-bench.test.js` (verified in commit `bc5b8316`)

---

## Phase 4: User Story 2 — Replacement from pool when Jev cannot route (Priority: P2)

**Goal**: When Jev is paused, timed out, or returns empty, deterministic bench-aware ordering serves requests without stalling, and opt-in `fallbackPool` provides last-resort replacement.

- [x] T009 [US2] Implement `benchOrdered()` and wire it into `handleComboChat()` when `fair === false && health === true` so benched members demote to the tail even when Jev is paused and shuffle is off in `open-sse/services/combo.js` (verified in commit `bc5b8316`)
- [x] T010 [US2] Treat active `benchUntil > now` as failed in `fairnessOrdered()` so 5–10m holds outlive `FAIR_ERR_TURNS` in `open-sse/services/combo.js` (verified in commit `bc5b8316`)
- [x] T011 [US2] Add policy validation (dedupe + `benchOrdered`) and unit tests for opt-in `fallbackPool` replacement when all combo members are benched/exhausted in `open-sse/services/combo.js` and `tests/unit/combo-backup-bench.test.js`

---

## Phase 5: User Story 3 — Visibility and controls for blocked/demoted states (Priority: P3)

**Goal**: Operators see blocked status, failure kind, and unlock time in Dashboard, can trigger manual restore in 1 click, and can inspect 30-day block/unblock audit history.

- [x] T012 [US3] Expose `kind`, `blocked`, `benchUntil`, and `benchRemainingMs` in `getComboHealthMap()` (`open-sse/services/combo.js`) and render `blocked` badge + `until <time>` + `kind` in `src/app/(dashboard)/dashboard/combo-errors/ComboErrorsCard.js` (verified in commit `bc5b8316`)
- [x] T013 [US3] Add `POST /api/combos/[id]/health/restore` endpoint (`src/app/api/combos/[id]/health/restore/route.js`) and 1-click **Restore / Unblock** button in `src/app/(dashboard)/dashboard/combo-errors/ComboErrorsCard.js` calling `clearComboMemberHealth`
- [x] T014 [US3] Record structured `bench` / `restore` / `drop` audit events in `src/lib/jevLogs.js` (`listComboHealthEvents` 30-day retention) and surface them in the Combo Errors detail drawer (`src/app/(dashboard)/dashboard/combo-errors/ComboErrorsCard.js`)

---

## Phase 6: Polish & Verification

- [x] T015 [P] Run ESLint on all touched files: `npx eslint open-sse/services/combo.js src/lib/jevLogs.js src/app/api/jev-logs/route.js "src/app/api/combos/[id]/health/restore/route.js" "src/app/(dashboard)/dashboard/combo-errors/ComboErrorsCard.js" tests/unit/combo-backup-bench.test.js`
- [x] T016 Run unit tests: `cd tests && npx vitest run unit/combo-backup-bench.test.js unit/combo-credit-fallback.test.js` (11/11 passed)
- [x] T017 Execute live verification from `specs/002-combo-auto-block/quickstart.md` against running instance on `:20128` (`POST /api/combos/[id]/health/restore` 400/404/200, `GET /api/jev-logs?stats=1&hours=24` `healthEvents` restore record, `/dashboard/combos` 200)
