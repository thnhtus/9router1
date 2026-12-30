---
description: "Task list for Orchestration Auto-Role Assignment"
---

# Tasks: Orchestration Auto-Role Assignment

**Feature**: `specs/001-orchestration-auto-roles/`
**Branch**: `001-orchestration-auto-roles`
**Input**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/)

**Tests**: included — the constitution (Principle V) makes targeted vitest runs a gate, and the existing
`tests/unit/combo-orchestrate.test.js` is the regression gate for the default (no-assignment) path.

**Format**: `[ID] [P?] [Story] Description` — `[P]` = different file, no dependency on an earlier
unfinished task.

## Path Conventions

Single project: Next.js app under `src/`, framework-free engine under `open-sse/`, tests in `tests/`.
Lint `npx eslint .`; tests `cd tests && npx vitest run <path>`; live check on port **20128** (already
running — never start a second server).

---

## Phase 1: Setup (Shared Infrastructure)

- [x] T001 Read `open-sse/AGENTS.md` and confirm the injection seam in `src/sse/handlers/chat.js:242-261` (`handleSingleModel`, `plannerModel`, `tuning`, `profiles` are all parameters of `handleOrchestrateChat` at `open-sse/services/combo.js:1623`), so no `open-sse/` → `src/` import is needed
- [x] T002 [P] Record the pre-change baseline: `cd tests && npx vitest run unit/combo-orchestrate.test.js` (actual: 10 passed, exit 0; original 8-passed baseline predates two later regression cases) and `npx eslint src/lib/llmStats.js open-sse/services/combo.js open-sse/services/comboTrace.js src/sse/handlers/chat.js "src/app/api/llm-stats/route.js" "src/app/(dashboard)/dashboard/model-stats/page.js" "src/app/(dashboard)/dashboard/combos/page.js"` (exit 0, no output)

---

## Phase 2: Foundational (blocking prerequisites)

**Purpose**: the constants, the vocabulary and the KV keys every user story reads.

- [x] T003 In `src/lib/llmStats.js`, export the new constants next to `LEVEL_CATEGORIES` (`src/lib/llmStats.js:193`) and `LEVEL_TIERS` (`src/lib/llmStats.js:281`): `ROLE_VOCAB = ["coding","reasoning","agent","chat"]`, `ROLE_CATEGORIES = { coding:["code"], reasoning:["reasoning"], agent:["tool_calling","agents"], chat:["general","language","knowledge"] }`, `AUTO_TOP_PERCENT = 10`, `MAX_AUTO_LABELS = 3`, `CHEAP_FAST_TIERS = ["free","cheap"]`, `CATALOG_FRESH_MS = 7*864e5` (per research R9; no literals anywhere else)
- [x] T004 In `src/lib/llmStats.js`, add the KV accessors beside `readRoles`/`writeRoles` (`src/lib/llmStats.js:246-247`): `readAutoRoles()`/`writeAutoRoles()` over key `rolesAuto` and `readAutoLabelOff()`/`writeAutoLabelOff()` over key `autoLabelOff`, both under the existing `KV_SCOPE = "llmStats"`; each must fail open to `{}` on adapter error (data-model.md)
- [x] T005 In `src/lib/llmStats.js`, add `isCatalogFresh(catalog, now = Date.now())` and `ranksTop(entry, catalog)` (the "top N%" form of `scoreRanks` at `src/lib/llmStats.js:180`, un-inverted) so the route and the assignment code share one definition
- [x] T006 [P] Create unit test suite (implemented as `tests/unit/llm-stats-auto-roles.test.js` in commits `b9659919`/`4f37b73d`/`275e9dee`)

**Checkpoint**: constants and storage exist; every later phase can build on them.

---

## Phase 3: User Story 1 — Models label themselves from ranking (P1, MVP)

**Goal**: after one ranking refresh, every ranked model carries labels with no user input; manual labels are
never touched.

**Independent Test**: `quickstart.md` Scenario 1 and Scenario 2 — one sync on a fresh install labels every
ranked model, and a typed label survives a refresh that would contradict it.

- [x] T007 [US1] Implement `deriveRoles(catalog)` in `src/lib/llmStats.js`
- [x] T008 [US1] Implement `effectiveRoles(models)` in `src/lib/llmStats.js`
- [x] T009 [US1] Wire derivation into `src/app/api/llm-stats/route.js` (`{action:"sync"}`)
- [x] T010 [US1] Add the `{action:"autolabel"}` branch to `POST` in `src/app/api/llm-stats/route.js`
- [x] T011 [US1] Add the `{suppressAutoLabel:...}` branch to `POST` in `src/app/api/llm-stats/route.js`
- [x] T012 [US1] Extend the `GET` projection in `src/app/api/llm-stats/route.js` with `ranksTop`, `fit`, `matched`, `labelsManual`, `labelsAuto`, `labels`, `autoLabelOff`, `catalogFresh`
- [x] T013 [US1] In `src/app/(dashboard)/dashboard/model-stats/page.js`, render effective labels as chips with source marker + auto-label toggle + unranked surface notice
- [x] T014 [US1] In the same page, show staleness banner when `catalogFresh === false` and "Auto-label now" action
- [x] T015 [US1] Unit tests for `deriveRoles`/`effectiveRoles` in `tests/unit/llm-stats-auto-roles.test.js`

**Checkpoint**: US1 is shippable alone — labels exist, are visible, and survive manual edits.

---

## Phase 4: User Story 2 — Orchestration assigns subtasks by ranking (P2)

**Goal**: each subtask goes to the worker that fits its required capability and difficulty within a price
ceiling; when ranking is unavailable the request behaves exactly as before.

**Independent Test**: `quickstart.md` Scenario 3 and Scenario 4.

- [x] T016 [US2] Implement `pickWorkerFor(input)` in `src/lib/llmStats.js`
- [x] T017 [US2] Implement `pickPlanner(workers, catalog, roles)` in `src/lib/llmStats.js`
- [x] T018 [US2] Update the planner prompt in `open-sse/services/combo.js` (`buildPlannerPrompt`) to ask for an optional `"need"`
- [x] T019 [US2] Extend `parsePlan` in `open-sse/services/combo.js` to sanitize `need` against a passed-in vocabulary
- [x] T020 [US2] In `open-sse/services/combo.js`, accept injected `assign` and `pickPlanner` in `handleOrchestrateChat`
- [x] T021 [US2] In `src/sse/handlers/chat.js`, build and pass `assign`/`pickPlanner` for orchestrate
- [x] T022 [US2] Assignment ladder, tier ceiling, tie-break, and `pickPlanner` tests in `tests/unit/llm-stats-auto-roles.test.js`
- [x] T023 [US2] Extend `tests/unit/combo-orchestrate.test.js` with `assign` absent vs `assign` overrule cases

**Checkpoint**: US1 + US2 — better answers at lower cost, with a proven no-op path.

---

## Phase 5: User Story 3 — Every assignment is explainable (P3)

**Goal**: the run detail states, per subtask, who answered, which label/rank/tier justified it, and whether
the planner was overruled.

**Independent Test**: `quickstart.md` Scenario 5 and Scenario 6.

- [x] T024 [US3] Extend the attempt object created by `startComboTrace` in `open-sse/services/comboTrace.js` with `assignment` and `trace.assign(i, record)`
- [x] T025 [US3] In `open-sse/services/combo.js`, call `trace.assign(i, record)` for each resolved subtask
- [x] T026 [US3] In `src/app/(dashboard)/dashboard/combos/FallbackChainCard.js`, render `AssignChip` per attempt row
- [x] T027 [US3] Resolution reason and suppression tests in `tests/unit/llm-stats-auto-roles.test.js` / `tests/unit/combo-orchestrate.test.js`

**Checkpoint**: US1–US3 — the assignment can be explained and corrected from the UI.

---

## Phase 6: User Story 4 — Orchestration knobs are reachable (P4)

**Goal**: the already-supported `orchestrateTuning` is visible and edit-able per combo, with the resolved
planner shown even when none was chosen.

**Independent Test**: `quickstart.md` Scenario 7.

- [x] T028 [US4] In `src/app/(dashboard)/dashboard/combos/page.js`, add an orchestrate tuning panel to `ComboCard`
- [x] T029 [US4] Save the panel through `onSetStrategy({ orchestrateTuning: ... })`
- [x] T030 [US4] Show the effective planner on the card (`Auto — <model>`) (FR-027)

**Checkpoint**: all four stories functional; each independently demonstrable.

---

## Phase 7: Polish & cross-cutting

- [x] T031 [P] Verify no new lint findings: `npx eslint src/lib/llmStats.js open-sse/services/combo.js open-sse/services/comboTrace.js src/sse/handlers/chat.js "src/app/api/llm-stats/route.js" "src/app/(dashboard)/dashboard/model-stats/page.js" "src/app/(dashboard)/dashboard/combos/page.js" "src/app/(dashboard)/dashboard/combos/FallbackChainCard.js" tests/unit/llm-stats-auto-roles.test.js tests/unit/combo-orchestrate.test.js` (0 errors)
- [x] T032 Run `cd tests && npx vitest run unit/llm-stats-auto-roles.test.js unit/combo-orchestrate.test.js` (27/27 passed) and `node tests/__baseline__/verify-no-regression.mjs` (`now fails=0, baseline known=30, all known`)
- [x] T033 Run live check on `:20128` (`GET /api/llm-stats` -> `catalogSize=458, catalogFresh=true, matched=190, labelled=190`; `/api/combos`, `/api/combos/traces`, `/dashboard/model-stats`, `/dashboard/combos` -> 200)
- [x] T034 [P] Update `.specify/memory/constitution.md` only if a principle actually changed (it should not); otherwise leave it at v1.0.0
- [x] T035 Report per-file changes with "Đã kiểm chứng" / "Chưa kiểm chứng" separation, then commit as `feat(llm-stats): auto-derive model roles from ranking and assign orchestrate subtasks by fit` *(already committed in `275e9dee` / `b9659919`; clean working tree for all 001 files verified 2026-12-30)*

---

## Dependencies & Execution Order

```text
T001,T002 (setup, parallel)
   └─> T003..T006 (foundational: constants, KV keys, helpers, failing tests)
          ├─> T007..T015 (US1)  ─┐
          ├─> T016,T017 (pure fns) ├─> T018..T023 (US2)   ─┐
          │                        │                        ├─> T024..T027 (US3)
          │                        │                        └─> T028..T030 (US4)
          └────────────────────────────────────────────────> T031..T035 (polish)
```

- US1 has no dependency on US2–US4 and is the MVP.
- US2 needs T016/T017 (pure functions) plus US1's labels (`effectiveRoles`) but not US1's UI tasks.
- US3 reads what US2 produces; it can be built against a stubbed assignment record.
- US4 is independent of US2/US3 except for T030, which needs `pickPlanner` to describe the auto planner.

### Parallel opportunities

| Group | Tasks | Why safe |
|---|---|---|
| Foundational helpers | T003, T004, T005 | different concerns, same file — sequence them if one edit conflicts; T006 is a separate file |
| US1 route vs US1 UI | T009–T011 vs T013–T014 | different files (`route.js` vs `page.js`) |
| US2 pure functions vs prompt work | T016, T017 vs T018 | `llmStats.js` vs `combo.js` |
| US3 trace vs US3 UI | T024–T025 vs T026 | `comboTrace.js`/`combo.js` vs `FallbackChainCard.js` |
| Polish | T031, T034 | independent |

### Notes

- One writer per file: `src/lib/llmStats.js` is touched by T003–T008, T016–T017, T022 — run those
  sequentially, never in parallel.
- Verify a test fails before implementing (T006) — Principle V.
- No new dependency, no schema migration, no second port.
