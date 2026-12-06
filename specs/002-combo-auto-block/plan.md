# Implementation Plan: Combo Auto-Block Failed Models (with Jev Fallback)

**Branch**: `002-combo-auto-block` | **Date**: 2026-12-06 | **Spec**: [spec.md](./spec.md)  
**Input**: Feature specification from `/specs/002-combo-auto-block/spec.md`

## Summary

Automatically bench (demote to the tail of candidate ordering) combo members that experience repeated recoverable failures (`transient`, `network`, `quota`, `credential`) for kind-specific hold windows (`15s` / `5m` / `10m`), independent of whether Jev (smart router) is active or paused. Permanent `model` (404) failures continue counting toward `COMBO_DROP_FAILS = 5` removal, while `benchUntil` state persists across restarts via `fairnessKv` and surfaces in the dashboard health map (`ComboErrorsCard.js`). Core benching is implemented in commit `bc5b8316`; Phase 2+ items (dedicated 1-click Restore action, 30-day block/unblock audit log, and live `:20128` verification) remain tracked in `tasks.md`.

## Technical Context

**Language/Version**: JavaScript (ESM, Next.js 16.4.6 / React 19.2.4, Node >= 22.5)  
**Primary Dependencies**: Existing only — no new package (`open-sse/config/errorConfig.js`, `src/lib/db/helpers/kvStore.js`, `src/lib/db/repos/combosRepo.js`, `src/lib/jevLogs.js`)  
**Storage**: SQLite `kv` table (scope `"comboFairness"`, key = `<comboName>`) via `fairnessKv`; breaker/audit events in `jevLogs`  
**Testing**: `cd tests && npx vitest run unit/combo-backup-bench.test.js unit/combo-credit-fallback.test.js`; `npx eslint <changed-files>`  
**Target Platform**: Local-first Node server + Next.js dashboard (port `20128`)  
**Project Type**: Single project — Next.js app (`src/`) + engine (`open-sse/`)  
**Performance Goals**: In-memory `Map` lookup/sort (`O(members)` per turn); async `fairnessKv.set()` persistence never blocks the request path  
**Constraints**: Fail-open (never drop last remaining member; all-benched combo still executes in fallback order); no new dev port; no new dependencies  
**Scale/Scope**: 2–12 models per combo; dozens of combos per local instance

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Verdict |
|---|---|---|
| I. Provider-Agnostic Engine | `open-sse/` must not import `src/app/` or widen `src/` coupling | **PASS (pre-existing seam recorded below)** — `open-sse/services/combo.js` already imports `kvStore`, `combosRepo`, `jevLogs`, and `automations` from `src/lib/`. This feature reuses `fairnessKv` and `getCombos` without adding any `src/app/` or new `src/` imports. |
| II. Format Fidelity Through Translators | No translator touched | **PASS** — Combo ordering operates purely on candidate model lists and HTTP/stream outcomes. |
| III. Fail-Open, Degrade Gracefully | Routing enhancement must never fail a request | **PASS** — `benchOrdered` and `fairnessOrdered` only reorder candidates; if all members are benched, all still remain eligible; `hydrateComboFairness` and `getComboHealthMap` catch DB errors and fall back to memory. |
| IV. Config-Driven, Never Hardcoded | Thresholds/windows in config constants | **PASS** — `COMBO_BENCH_MS`, `COMBO_BENCH_MIN_FAILS`, `COMBO_DROP_FAILS`, and `ERROR_KIND` live in `open-sse/services/combo.js` and `open-sse/config/errorConfig.js` (no inline magic numbers in handlers/UI). |
| V. Evidence-Verified Change | Targeted vitest + lint + live `:20128` check | **PASS** — `tests/unit/combo-backup-bench.test.js` covers 5xx, 429, thrown network errors, persistence, fairness window outliving, and combo deletion; live `:20128` verification tracked in `tasks.md`. |

## Project Structure

### Documentation (this feature)

```text
specs/002-combo-auto-block/
├── spec.md                              # Clarified feature specification
├── plan.md                              # This file
├── research.md                          # Phase 0 decisions & remaining gaps
├── data-model.md                        # ComboMemberHealth, rules, state transitions
├── quickstart.md                        # Automated + live :20128 verification guide
├── contracts/
│   └── combo-health.contract.md         # Engine & dashboard API contracts
├── checklists/
│   └── requirements.md                  # Spec quality checklist (16/16 passing)
└── tasks.md                             # Story-based task breakdown
```

### Source Code (repository root)

```text
open-sse/services/combo.js                              # COMBO_BENCH_MS, benchMsFor, markComboMember, benchOrdered, fairnessOrdered, getComboHealthMap, purgeComboHealth
src/app/api/combos/route.js                             # GET /api/combos returns health map
src/app/api/combos/[id]/route.js                        # PUT/DELETE clearComboMemberHealth
src/app/(dashboard)/dashboard/combo-errors/ComboErrorsCard.js  # Blocked badge, kind, benchUntil display
tests/unit/combo-backup-bench.test.js                   # Unit tests for no-Jev benching & health map
```

## Phase 0 & Phase 1 Design Summary

- **Phase 0**: See [research.md](./research.md) — separates recoverable benching (`COMBO_BENCH_MIN_FAILS = 2`) from permanent `MODEL` drops (`COMBO_DROP_FAILS = 5`), enforces ordering in both `fairnessOrdered` (shuffle ON) and `benchOrdered` (shuffle OFF), and persists `benchUntil` across restarts with expiry pruning on hydrate.
- **Phase 1**: See [data-model.md](./data-model.md) and [contracts/combo-health.contract.md](./contracts/combo-health.contract.md) — defines `ComboMemberHealth`, `ComboHealthMapEntry`, and the remaining Phase 2+ restore/audit endpoint contract.

## Complexity Tracking

| Violation / Pre-Existing Coupling | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| `open-sse/services/combo.js` imports `src/lib/db/helpers/kvStore.js` & `repos/combosRepo.js` | Pre-existing combo persistence & health-map architecture | Refactoring `combo.js` to dependency-inject persistence is out of scope for `002-combo-auto-block`; no new `src/` imports were added. |
