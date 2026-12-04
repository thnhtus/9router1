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

- [ ] T001 Read `open-sse/AGENTS.md` and confirm the injection seam in `src/sse/handlers/chat.js:242-261` (`handleSingleModel`, `plannerModel`, `tuning`, `profiles` are all parameters of `handleOrchestrateChat` at `open-sse/services/combo.js:1623`), so no `open-sse/` → `src/` import is needed
- [ ] T002 [P] Record the pre-change baseline: `cd tests && npx vitest run unit/combo-orchestrate.test.js` (expect 8 passed) and `npx eslint src/lib/llmStats.js open-sse/services/combo.js open-sse/services/comboTrace.js src/sse/handlers/chat.js "src/app/api/llm-stats/route.js" "src/app/(dashboard)/dashboard/model-stats/page.js" "src/app/(dashboard)/dashboard/combos/page.js"` (expect exit 0)

---

## Phase 2: Foundational (blocking prerequisites)

**Purpose**: the constants, the vocabulary and the KV keys every user story reads.

- [ ] T003 In `src/lib/llmStats.js`, export the new constants next to `LEVEL_CATEGORIES` (`src/lib/llmStats.js:193`) and `LEVEL_TIERS` (`src/lib/llmStats.js:281`): `ROLE_VOCAB = ["coding","reasoning","agent","chat"]`, `ROLE_CATEGORIES = { coding:["code"], reasoning:["reasoning"], agent:["tool_calling","agents"], chat:["general","language","knowledge"] }`, `AUTO_TOP_PERCENT = 10`, `MAX_AUTO_LABELS = 3`, `CHEAP_FAST_TIERS = ["free","cheap"]`, `CATALOG_FRESH_MS = 7*864e5` (per research R9; no literals anywhere else)
- [ ] T004 In `src/lib/llmStats.js`, add the KV accessors beside `readRoles`/`writeRoles` (`src/lib/llmStats.js:246-247`): `readAutoRoles()`/`writeAutoRoles()` over key `rolesAuto` and `readAutoLabelOff()`/`writeAutoLabelOff()` over key `autoLabelOff`, both under the existing `KV_SCOPE = "llmStats"`; each must fail open to `{}` on adapter error (data-model.md)
- [ ] T005 In `src/lib/llmStats.js`, add `isCatalogFresh(catalog, now = Date.now())` and `ranksTop(entry, catalog)` (the "top N%" form of `scoreRanks` at `src/lib/llmStats.js:180`, un-inverted) so the route and the assignment code share one definition
- [ ] T006 [P] Create `tests/unit/llm-stats-roles.test.js` with the fixture helpers (a small synthetic catalog with ≥20 values per category so `MIN_CATEGORY_SIZE = 20` at `src/lib/llmStats.js:165` does not silently drop ranks) and a failing stub for `deriveRoles`/`effectiveRoles` — write the tests first, they must fail

**Checkpoint**: constants and storage exist; every later phase can build on them.

---

## Phase 3: User Story 1 — Models label themselves from ranking (P1, MVP)

**Goal**: after one ranking refresh, every ranked model carries labels with no user input; manual labels are
never touched.

**Independent Test**: `quickstart.md` Scenario 1 and Scenario 2 — one sync on a fresh install labels every
ranked model, and a typed label survives a refresh that would contradict it.

- [ ] T007 [US1] Implement `deriveRoles(catalog)` in `src/lib/llmStats.js`: for each catalog model compute `ranksTop`, map qualifying categories through `ROLE_CATEGORIES` with `AUTO_TOP_PERCENT`, add `cheap-fast` when `costTier` (`src/lib/llmStats.js:154`) is in `CHEAP_FAST_TIERS` (never for `unknown`), fall back to `chat` when nothing else qualified (FR-004), sort strongest-rank first, cap at `MAX_AUTO_LABELS` (FR-003/005/006), skip ids in `autoLabelOff` (FR-011), and write the whole map via `writeAutoRoles` so withdrawn labels disappear (FR-009)
- [ ] T008 [US1] Implement `effectiveRoles(models)` in `src/lib/llmStats.js`: merge `readRoles()` (manual, first, wins) with `readAutoRoles()`, dedupe, honour `autoLabelOff`, never throw (contracts/assignment.contract.md)
- [ ] T009 [US1] Wire derivation into `src/app/api/llm-stats/route.js`: after `writeCatalog()` in the `{action:"sync"}` branch (`src/app/api/llm-stats/route.js:114`) call `deriveRoles(models)`; on failure keep the 200 and add `labelError` (≤200 chars) so a catalog sync never fails because labelling failed
- [ ] T010 [US1] Add the `{action:"autolabel"}` branch to `POST` in `src/app/api/llm-stats/route.js` with the status/body matrix from contracts/llm-stats-api.contract.md (200 with `{labelled, skipped, fetchedAt}`; 400 `"No ranking data yet — run sync first"` when there is no catalog; `stale:true` when past `CATALOG_FRESH_MS`)
- [ ] T011 [US1] Add the `{suppressAutoLabel:{id, off}}` branch to `POST` in `src/app/api/llm-stats/route.js`: validate `id` (non-empty, ≤200 chars, same cap as the roles branch at `src/app/api/llm-stats/route.js:106-111`) and a boolean `off`; `off:true` also clears `rolesAuto[id]` in the same write
- [ ] T012 [US1] Extend the `GET` projection in `src/app/api/llm-stats/route.js` (the `.map(([id, info]) => ...)` at `src/app/api/llm-stats/route.js:70`) with `ranksTop`, `fit`, `matched`, `labelsManual`, `labelsAuto`, `labels`, `autoLabelOff`; keep `role` as the manual label only so posting it back round-trips; add top-level `catalogFresh` and `catalogAgeMs`
- [ ] T013 [US1] In `src/app/(dashboard)/dashboard/model-stats/page.js`, render the effective labels as chips with a source marker (automatic vs manual) in the Role column beside `RoleTags` (`src/app/(dashboard)/dashboard/model-stats/page.js:167-170`), add a per-row automatic-labelling toggle, and show "not ranked yet — refresh ranking" inline for `matched === false` (FR-025: the reason must be on the surface, not a `title` tooltip)
- [ ] T014 [US1] In the same page, show a staleness banner when `catalogFresh === false` with an inline refresh action, and an "Auto-label now" action that posts `{action:"autolabel"}` (`src/app/(dashboard)/dashboard/model-stats/page.js:148` is where the save action lives today)
- [ ] T015 [US1] Complete `tests/unit/llm-stats-roles.test.js` for `deriveRoles`/`effectiveRoles`: top-10% boundary in/out, `chat` fallback, `cheap-fast` tiers (free + cheap yes, mid/premium/unknown no), cap at 3, withdrawal on a smaller catalog, suppression, manual-before-auto precedence, and a KV-failure path that yields `{}` (FR-003…FR-011, SC-005)

**Checkpoint**: US1 is shippable alone — labels exist, are visible, and survive manual edits.

---

## Phase 4: User Story 2 — Orchestration assigns subtasks by ranking (P2)

**Goal**: each subtask goes to the worker that fits its required capability and difficulty within a price
ceiling; when ranking is unavailable the request behaves exactly as before.

**Independent Test**: `quickstart.md` Scenario 3 and Scenario 4.

- [ ] T016 [US2] Implement `pickWorkerFor(input)` in `src/lib/llmStats.js` exactly per contracts/assignment.contract.md: eligibility from `LEVEL_TIERS[level]` (drop the tier filter rather than empty the set), capability filter on `effectiveRoles`, best `ranksTop[need]` or `fitScore` for the level's band, `FIT_SPREAD` acceptance, tie-break cheaper tier → lower `load` → roster order, and `resolution`/`reason` for planner-kept / ranking-driven / overruled / fell-back / no-need; return `null` (never throw) when the catalog is absent, stale, or fewer than two workers match
- [ ] T017 [US2] Implement `pickPlanner(workers, catalog, roles)` in `src/lib/llmStats.js`: best `fitScore(entry, catalog, "L3-L4")` among `reasoning`-labelled workers, else among all catalogued workers, ties by cheaper tier then roster order, `null` when nothing is ranked
- [ ] T018 [US2] Update the planner prompt in `open-sse/services/combo.js:1484` (`buildPlannerPrompt`) to ask for an optional `"need"` from `coding|reasoning|agent|chat` (one added sentence; profiles continue to carry the human-readable rank hints)
- [ ] T019 [US2] Extend `parsePlan` in `open-sse/services/combo.js:1500` to sanitize `need` against a passed-in vocabulary (unknown/absent → `null`) while keeping the existing `worker` coercion `workers.includes(s.worker) ? s.worker : workers[i % workers.length]` as the terminal fallback (FR-015, research R8)
- [ ] T020 [US2] In `open-sse/services/combo.js`, accept injected `assign` and `pickPlanner` in the `handleOrchestrateChat` options (`open-sse/services/combo.js:1623`) and use them: planner default becomes `pickPlanner?.() || workers[0]` (`open-sse/services/combo.js:1625`), and after `parsePlan` (`open-sse/services/combo.js:1691`) resolve each subtask's worker through `assign`, incrementing a per-worker load map. Both must be optional — when absent, behaviour is byte-for-byte today's
- [ ] T021 [US2] In `src/sse/handlers/chat.js:242-261` (and the second call site at `src/sse/handlers/chat.js:433-452`), build and pass `assign`/`pickPlanner` from `readCatalog()` + `effectiveRoles(comboModels)` for orchestrate only, reusing the catalog the request already loads for `getRoutingProfiles` (no extra fetch, no new import in `open-sse/`)
- [ ] T022 [US2] Add to `tests/unit/llm-stats-roles.test.js`: assignment ladder, tier ceiling (a low-difficulty subtask never gets `premium` while a free/cheap worker fits), tie-break order, `load` spreading, `null` on stale/absent catalog, and `pickPlanner` reasoning-first
- [ ] T023 [US2] Extend `tests/unit/combo-orchestrate.test.js` with two cases that keep the old assertion intact: (a) `assign` absent → the existing call order `["p/brain","p/w1","p/w2","p/w1","p/brain"]` at `tests/unit/combo-orchestrate.test.js:39` still holds; (b) `assign` present and returning a different worker → that worker is called and the plan's `worker` is overruled. Existing 8 tests must stay green

**Checkpoint**: US1 + US2 — better answers at lower cost, with a proven no-op path.

---

## Phase 5: User Story 3 — Every assignment is explainable (P3)

**Goal**: the run detail states, per subtask, who answered, which label/rank/tier justified it, and whether
the planner was overruled.

**Independent Test**: `quickstart.md` Scenario 5 and Scenario 6.

- [ ] T024 [US3] Extend the attempt object created by `startComboTrace` in `open-sse/services/comboTrace.js:10` with an optional `assignment` field (`{need, label, rankTop, tier, proposed, resolution, reason}`) and a `trace.assign(i, record)` method; keep the ring at `MAX = 50` (`open-sse/services/comboTrace.js:5`) and the process-local design (research R6)
- [ ] T025 [US3] In `open-sse/services/combo.js`, call `trace.assign(i, record)` for each subtask where the worker is resolved (next to the `trace.trying(i, worker)` in `callWorker`) so `src/app/api/combos/traces/route.js` returns it unchanged
- [ ] T026 [US3] In `src/app/(dashboard)/dashboard/combos/FallbackChainCard.js`, render the assignment per attempt row: label, "top N%", tier, planner's proposal, and the overrule reason — the same place the run's per-model rows already appear
- [ ] T027 [US3] Add to `tests/unit/llm-stats-roles.test.js` / `tests/unit/combo-orchestrate.test.js`: the three resolutions produce the documented `reason` strings, and a suppressed model never appears as `label` in an assignment record

**Checkpoint**: US1–US3 — the assignment can be explained and corrected from the UI.

---

## Phase 6: User Story 4 — Orchestration knobs are reachable (P4)

**Goal**: the already-supported `orchestrateTuning` is visible and edit-able per combo, with the resolved
planner shown even when none was chosen.

**Independent Test**: `quickstart.md` Scenario 7.

- [ ] T028 [US4] In `src/app/(dashboard)/dashboard/combos/page.js`, add an orchestrate tuning panel to `ComboCard` (the `isFusion` block at `src/app/(dashboard)/dashboard/combos/page.js:697` is the natural home): number inputs for `maxSubtasks` (1–12), `plannerTimeoutMs` (5000–600000), `workerTimeoutMs` (5000–1200000), `maxTokens` (≥0, 0 = unlimited) and a 0/1/2 select for `reviewRounds`, each showing its `ORCHESTRATE_DEFAULTS` value (`open-sse/services/combo.js:1472`) as the placeholder
- [ ] T029 [US4] Save the panel through the existing strategy setter (`onSetStrategy({ orchestrateTuning: {...} })`) and display the configured value next to the level-scaled effective value, because `open-sse/services/combo.js:1637` multiplies `maxSubtasks` ×2 at L4 (`cfg.maxSubtasks = level <= 2 ? 1 : level >= 4 ? cfg.maxSubtasks * 2 : cfg.maxSubtasks`)
- [ ] T030 [US4] Show the effective planner on the card: an explicit pick, or "Auto — <model>" when the combo has none, so a user can tell which of the two is in effect (FR-027)

**Checkpoint**: all four stories functional; each independently demonstrable.

---

## Phase 7: Polish & cross-cutting

- [ ] T031 [P] Verify no new lint findings: `npx eslint src/lib/llmStats.js open-sse/services/combo.js open-sse/services/comboTrace.js src/sse/handlers/chat.js "src/app/api/llm-stats/route.js" "src/app/(dashboard)/dashboard/model-stats/page.js" "src/app/(dashboard)/dashboard/combos/page.js" tests/unit/llm-stats-roles.test.js`
- [ ] T032 Run `cd tests && npx vitest run unit/llm-stats-roles.test.js unit/combo-orchestrate.test.js` and `node tests/__baseline__/verify-no-regression.mjs`; confirm no new entry in `tests/__baseline__/known-fails.txt`
- [ ] T033 Run `quickstart.md` Scenarios 1–7 against the already-running instance on port 20128; capture the concrete evidence (label counts, the assignment `reason` string, the tune-change effect)
- [ ] T034 [P] Update `.specify/memory/constitution.md` only if a principle actually changed (it should not); otherwise leave it at v1.0.0
- [ ] T035 Report per-file changes with "Đã kiểm chứng" / "Chưa kiểm chứng" separation, then commit as `feat(llm-stats): auto-derive model roles from ranking and assign orchestrate subtasks by fit`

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
