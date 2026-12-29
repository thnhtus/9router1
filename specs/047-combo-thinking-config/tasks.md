# Tasks: 047-combo-thinking-config

**Input**: Design documents from `/specs/047-combo-thinking-config/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/combo-thinking-contract.md

**Tests**: Included — unit tests for the pure helpers and cache-key helper (TDD: write first, must FAIL), plus one integration test exercising `handleComboChat`. Run via `cd tests && npx vitest run <file>` (existing combo tests live in `tests/unit/combo-*.test.js`).

**Organization**: Tasks grouped by user story for independent implementation/testing.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallelizable (different files, no dependency on in-flight tasks)
- **[Story]**: US1 / US2 / US3 (Setup, Foundational, Polish have no story label)
- **Spec mapping**: `[US1]` = spec US-001 (cost-optimized config) + US-002 (override precedence) + US-005 (nested isolation, T015) + FR-008 failover (T032); `[US2]` = spec US-003 (graceful degradation); `[US3]` = spec US-004 (UI picker) + US-006 (model discovery/reconcile).

## Path Conventions (verified against repo)

- **Backend combo engine**: `open-sse/services/combo.js` (`handleComboChat`, `handleFusionChat`, `handleOrchestrateChat`, `handlePlanExecuteChat`)
- **Provider thinking helpers**: `open-sse/providers/thinkingLevels.js` (`getThinkingLevels`), `open-sse/providers/capabilities.js` (`getCapabilitiesForModel`), `open-sse/translator/concerns/thinkingUnified.js` (`applyThinking`)
- **Cache key**: `open-sse/handlers/chatCore.js` (L535 `buildResponseCacheKey`), `open-sse/services/responseCache.js` (L303 `buildKeyEnvelope`)
- **Combo trace/requestDetails**: `open-sse/services/comboTrace.js`
- **DB layer**: `src/lib/db/repos/combosRepo.js`, `src/lib/db/migrations/0NN-*.js` (naming: `017-workflow-reliability.js`)
- **API routes (Next.js)**: `src/app/api/combos/route.js` (GET list + POST create), `src/app/api/combos/[id]/route.js` (GET/PUT/DELETE)
- **UI**: `src/app/(dashboard)/dashboard/combos/page.js` (`ComboFormModal`, `ModelItem` ~L1392, `handleSave` ~L1545)
- **Tests**: `tests/unit/` (vitest). No `open-sse/scripts/tests/e2e/` directory.
- **Migrations**: applied by `runMigrationOnce` in `src/lib/db/migrate.js` (skip-version safe) on DB init — no `npm run db:migrate`.

---

## Phase 1: Setup (Shared Infrastructure)

- [x] T001 Verify conventions before starting: confirm `src/lib/db/migrations/` naming is `NNN-<name>.js` (latest is `017-workflow-reliability.js`) and that `runMigrationOnce` stamps `_meta.schemaVersion`; confirm combo tests live in `tests/unit/combo-*.test.js` and run with `cd tests && npx vitest run`.
- [x] T002 [P] Verify combo-cooldown/penalty constants exist in `open-sse/services/combo.js` (search `COMBO_TIMEOUT_MS`, `cooldown`, `penalty`) to bound the fail-open/no-penalty assertions for US2.

---

## Phase 2: Foundational (Blocking Prerequisites)

**⚠️ CRITICAL**: All user stories depend on this phase.

- [x] T003 [P] Create migration `src/lib/db/migrations/018-combo-thinking-config.js` (version 18, name `combo-thinking-config`, `up(db)` using `PRAGMA table_info(combos)` + `ALTER TABLE combos ADD COLUMN thinking TEXT`, mirroring `016-combo-trace-level.js`; repo migrations only implement `up`) and register it in `src/lib/db/migrations/index.js` (import m018 + append to `MIGRATIONS`). No data migration.
- [x] T004 [P] Add `thinking TEXT` (nullable, default NULL) to the `combos` TABLES entry in `src/lib/db/schema.js` so fresh installs get the column from the base schema.
- [x] T005 [P] Extend `src/lib/db/repos/combosRepo.js` create/update to accept, validate, and persist `thinking` (validate: `null` or plain object whose keys are non-empty strings and values are `null | "auto" | <string level>`; reject arrays/nested objects → treat as null).
- [x] T006 Add `thinking` to accepted request body in `src/app/api/combos/route.js` (POST create) and pass through to `combosRepo` create.
- [x] T007 Add `thinking` to accepted request body in `src/app/api/combos/[id]/route.js` (PUT update) and pass through to `combosRepo` update.
- [x] T008 [P] Add `thinking` to the response shape in `src/app/api/combos/route.js` (GET list) and `src/app/api/combos/[id]/route.js` (GET single) so the UI can round-trip per-member configs.
- [x] T009 [P] Create pure helper `src/lib/db/repos/comboThinking.js` exporting `parseComboThinking(raw)` (returns `Record<string,string|null>` or `null`; tolerates `null`/legacy `undefined`) and `thinkingMapForModel(models, thinking)` (returns `{ [model]: level|null }` filtered to the combo's active `models`; `"auto"`/inherited → `null`). No I/O — importable in Node test and browser.
- [x] T010 [P] Unit test `tests/unit/combo-thinking-parse.test.js` (TDD — must FAIL before T009): `parseComboThinking` on `null`/`undefined`/legacy → null; valid map; invalid values (array, nested object, empty-string key) rejected/coerced to null; `thinkingMapForModel` filters to active models and maps `"auto"`/`null` → null.
- [x] T011 Verify migration applies cleanly: boot the dev DB (or run the existing combo test that initializes the DB, e.g. `cd tests && npx vitest run tests/unit/combo-credit-fallback.test.js`) and confirm `combos.thinking` exists and is nullable; confirm a fresh install also creates the column from `schema.js`.

**Checkpoint**: column + repo validation + API routes + pure helpers in place. Foundational ready.

---

## Phase 3: User Story 1 - Per-member thinking injected into each member's request (Priority: P1) 🎯 MVP

**Goal**: Set a distinct thinking level per model in a combo; each per-member request receives the configured level before calling the provider; per-member config takes precedence over request-level `reasoning_effort`/`enable_thinking`.

**Independent Test**: A combo `{"claude-opus-4-5":"high","gpt-5.4":"medium"}`: a chat call using that combo → Claude member gets `thinking` at `high`; OpenAI member gets `reasoning_effort:"medium"`. A request with `enable_thinking:false` still yields the configured per-member levels. Verify via `comboTrace`/requestDetails.

### Tests for US1 (TDD — write first, must FAIL)

- [x] T012 [P] [US1] Integration test `tests/unit/combo-thinking-injection.test.js`: for a combo with per-member thinking levels, assert each per-member request body sent to the provider includes the configured thinking field at the configured level; assert `auto`/`null` members fall back to request-level reasoning; assert a specific per-member level wins over request-level `enable_thinking:false` (FR-002/003/004/006); and failover case (FR-008): when member A fails pre-commit and `handleComboChat` rotates to backup member B, assert B receives B's own per-member thinking level (not A's), and an unsupported backup gets thinking stripped; also assert the shared per-member wrapper is used by the fusion/orchestrate/plan-execute entry points (each dispatched member gets its own level). Mock the provider call like the existing `tests/unit/combo-*.test.js` files.

### Implementation for US1

- [x] T013 [P] [US1] In `open-sse/services/combo.js`, add a shared per-member thinking dispatch wrapper used by all combo entry points (`handleComboChat`, `handleFusionChat`, `handleOrchestrateChat`, `handlePlanExecuteChat`): load the combo row via `getComboByName(comboName)` (already imported from `src/lib/db/repos/combosRepo.js`; fail-open if absent), resolve the member level via `thinkingMapForModel(combo.models, combo.thinking)` (`src/lib/db/repos/comboThinking.js`) and `getThinkingLevels(provider, model)` using `parseModel(modelStr)` from `open-sse/services/model.js`. For a specific level: clone `body` per member (`{ ...body }`), set `reasoning_effort = level` and delete conflicting request-level thinking fields (`thinking`, `enable_thinking`, `thinking_budget`, `thinkingConfig`, `output_config`, `reasoning`), so the existing `captureThinking()`→`applyThinking()` path in `open-sse/translator/index.js` (L94/L138, L439) formats the per-member intent for the target provider with no new translator code. Do not mutate shared `body`, do not change `modelStr` (keeps fairness/bench/health keys intact), and do not add a new `buildComboRequest` helper (does not exist). Resolve the member level inside the per-attempt dispatch path so each rotated member reads its own entry, never the failed member's (FR-008).
- [x] T014 [US1] Implement precedence (depends on T013): a specific per-member level overrides request-level `reasoning_effort`/`enable_thinking`; `auto`/`null` members inherit request-level. When no member has a per-member config, fall back to the existing combo-level `reasoning_effort`/`enable_thinking`/`thinking` handling (FR-006).
- [x] T015 [US1] Guard nested combos: outer per-member config MUST NOT apply to models inside a nested combo (FR-010, EC-001) — confirm `handleComboChat`'s recursion boundary so inner combo members keep their own logic.
- [x] T016 [US1] Record the applied per-member thinking level per member in `open-sse/services/comboTrace.js` (comboTrace/requestDetails) so quickstart scenario A can assert injection without parsing provider logs (FR-009).

**Checkpoint**: US1 fully functional and independently testable.

---

## Phase 4: User Story 2 - Unsupported members gracefully stripped (Priority: P2)

**Goal**: A member that does not support thinking has thinking omitted without 4xx, without penalty, without cooldown, plus a debug log entry.

**Independent Test**: A combo containing a non-reasoning member with request-level thinking enabled → member's outgoing body has no `thinking`/`reasoning_effort` fields; response is 200; combo cooldown/penalty unchanged; debug log emitted.

### Tests for US2 (TDD — write first, must FAIL)

- [x] T017 [P] [US2] Integration test `tests/unit/combo-thinking-unsupported.test.js`: combo containing an unsupported (non-reasoning) member with request-level thinking enabled → assert member's outgoing body has no thinking fields, request returns 200, and no combo cooldown/penalty recorded (FR-005, EC-004/005).

### Implementation for US2

- [x] T018 [P] [US2] Implement fail-open strip in `open-sse/services/combo.js`: for each member where `getThinkingLevels(provider, model)` (`open-sse/providers/thinkingLevels.js:110`, provider parsed via `parseModel(modelStr)`) returns null/empty (or `getCapabilitiesForModel(provider, model)` reports `reasoning: false`), strip thinking/reasoning fields from the per-member body and `console.debug` the FR-003 canonical message `Member <model> has no thinking support; thinking stripped`; do NOT return 4xx, do NOT apply combo cooldown or penalty (FR-005). This strip path also applies when failover rotates to an unsupported member (FR-008).
- [x] T019 [US2] Verify the strip path does not trip health failover/cooldown: an unsupported member must NOT be marked "down" or penalized (assert against `open-sse/services/combo.js` cooldown/penalty state in T017's test).

**Checkpoint**: US1 AND US2 both work independently.

---

## Phase 5: User Story 3 - UI picker for per-member thinking in the combo editor (Priority: P3)

**Goal**: In the combo editor, a thinking-level picker (dropdown) per member model: options `Auto` + available levels from `getThinkingLevels(provider, model)` (provider from `parseModel(model)`).

**Independent Test**: Combo with members Claude Opus 4.5 + GPT-5.4: each member row shows a dropdown. Claude → `Auto, minimal, low, medium, high`; GPT-5.4 → `Auto, off, low, medium, high`; a non-reasoning member shows a disabled `—`. Selecting `high` for Claude persists on save and reloads.

### Tests for US3 (TDD — write first, must FAIL)

- [x] T020 [P] [US3] Unit test `tests/unit/combo-thinking-ui.test.js`: `thinkingOptionsForModel(model, getCaps)` returns `["Auto", ...getThinkingLevels(provider, model)]` (provider from `parseModel(model)`) (FR-004); `modelLabelWithLevel(model, level)` appends ` (level)` when a specific level is set, `Auto`/inherited → no suffix (FR-004); and `reconcileThinkingForModel(prevLevel, provider, model)` keeps `prevLevel` only if it is in `getThinkingLevels(provider, model)`, otherwise returns `null` (`Auto`) (US-006).
- [x] T021 [P] [US3] Component/render test `tests/unit/combo-thinking-picker.test.js`: `ComboFormModal` renders one thinking dropdown per model item; options come from `thinkingOptionsForModel`; a non-reasoning model renders a disabled `—` (no options); editing a member's model string refreshes the dropdown options to the new model's `getThinkingLevels(provider, model)` and keeps the prior level only if still valid, else resets to `Auto` (US-006).

### Implementation for US3

- [x] T022 [P] [US3] Add `thinkingOptionsForModel(model, getCaps)`, `modelLabelWithLevel(model, level)` and `reconcileThinkingForModel(prevLevel, provider, model)` helpers to `src/app/(dashboard)/dashboard/combos/page.js` (or a colocated `comboThinking.js` it imports), using `getThinkingLevels(provider, model)`/`getCapabilitiesForModel(provider, model)` (from `open-sse/providers/thinkingLevels.js` / `open-sse/providers/capabilities.js` or the dashboard's existing caps accessor `getCaps`).
- [x] T023 [US3] Extend `ComboFormModal`'s `modelItems` shape (currently `{ uid, model }`) to `{ uid, model, thinking }` (default `null`); render the per-member thinking dropdown next to each `ModelItem` (≈ `src/app/(dashboard)/dashboard/combos/page.js` L1392–L1716); disable/`—` for non-reasoning members (FR-004, FR-003); when a member's model string is edited (`ModelItem` `onEdit`), recompute options via `thinkingOptionsForModel` and reconcile its stored level via `reconcileThinkingForModel` (keep if valid, else `Auto`) (US-006).
- [x] T024 [US3] Update `handleSave` (≈ L1545) to serialize the `thinking` map (model → level, omit `auto`/`null` entries to keep the payload clean) and send it with the create/update API call; populate the dropdowns from a loaded combo's `combo.thinking` (FR-001, FR-004).
- [x] T025 [US3] Add the `(level)` suffix to the displayed model label in the combo card/list when a specific level is set for that member (FR-004); `Auto`/inherited → no suffix.

**Checkpoint**: All user stories independently functional — injection (US1), graceful strip (US2), UI picker (US3).

---

## Phase 6: Cache-key & Cross-cutting

**Purpose**: per-member thinking must not silently serve stale cached responses; docs stay in sync.

- [x] T026 [P] Update the combo-request response cache key so it includes the per-member thinking map: in `open-sse/handlers/chatCore.js` (near L535 `buildResponseCacheKey`) and `open-sse/services/responseCache.js` (`buildKeyEnvelope` L303), include a normalized hash of the per-member thinking config for combo requests; when no member has a config, emit an inherit marker (e.g., `thinking_inherit`) so request-level thinking still participates (FR-007; see data-model.md "Cache-key shape-awareness").
- [x] T027 [P] Unit test `tests/unit/combo-thinking-cache.test.js`: two combo requests differing only in per-member `thinking` produce different cache keys; identical per-member thinking → same key; a combo with no per-member config emits the inherit marker.
- [x] T028 [P] Test that a combo `models` string-suffix change does NOT invalidate the cache when a per-member thinking map is present (EC-002, FR-007).
- [x] T029 Update `docs/ARCHITECTURE.md` (and combo docs) to document the `combos.thinking` column and the per-member inject/strip/fallback behavior (documentation sync; no FR ID).
- [x] T030 Run `cd tests && npx vitest run unit/combo-thinking-parse.test.js unit/combo-thinking-injection.test.js unit/combo-thinking-unsupported.test.js unit/combo-thinking-ui.test.js unit/combo-thinking-picker.test.js unit/combo-thinking-cache.test.js`, then the full `cd tests && npx vitest run`, then `npx eslint <changed files>`, then `node tests/__baseline__/verify-no-regression.mjs`; boot the dev DB and confirm `runMigrationOnce` applies migration 018 with no errors (Constitution V / quickstart §Global assertions).

**Polish**:

- [x] T031 [P] With the running instance on port 20128, `curl -s http://localhost:20128/api/combos` (assert `thinking` field matches saved config) and inspect combo trace/requestDetails via the existing trace endpoint (`curl -s http://localhost:20128/api/combos/traces`) to confirm per-member thinking levels are recorded per FR-009 (no PII) and the T018 debug-strip log line appears.

  > Live smoke verified via ego-browser session on 20128: `/api/combos` returns 200 with `thinking` field; edit modal shows per-member thinking selects with valid levels; saving `high` persisted `{"cx/gpt-5.6-terra":"high"}` and card showed `(high)`; reverting to Auto persisted `null` and removed suffix; `/api/combos/traces` returns 200. Per-member trace decision recording + strip debug line additionally verified by unit/integration tests.

---

## Phase 7: User Story 1 (extra) - Failover per-attempt coverage (Priority: P1, FR-008)

**Goal**: After pre-commit failover, a rotated backup member uses its own per-member thinking config; an unsupported backup is stripped + logged without resetting config.

**Independent Test**: Combo with member A (`high`) and member B (`medium`): make A fail pre-commit so `handleComboChat` rotates to B — assert B's request carries `medium` (not A's `high`); when B is unsupported, assert no thinking fields + FR-003 debug log; assert per-member config unchanged afterward.

- [x] T032 [US1] Failover per-attempt coverage (FR-008): extend `tests/unit/combo-thinking-injection.test.js` with a case where member A fails pre-commit and failover rotates to backup member B — assert B's own per-member thinking level is applied (not A's), an unsupported backup is stripped with the FR-003 debug log, and per-member config is not reset/cleared on failover.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies (verification only).
- **Foundational (Phase 2)**: depends on Setup — BLOCKS all user stories.
- **User Stories (Phase 3–5)**: depend on Foundational (T003–T011).
- **Cache-key (Phase 6)**: depends on US1 (injection exists) + US3 (UI produces config); independent of US2.
- **Polish (T029–T031)**: depends on the stories it documents/verifies.
- **Phase 7 (T032)**: depends on US1 (T012–T016); covers FR-008 failover per-attempt behavior.

### User Story Dependencies

- **US1 (P1)**: after Foundational; no dependency on other stories.
- **US2 (P2)**: after Foundational; builds on US1's injection path (strip = the "else" branch) but is independently testable.
- **US3 (P3)**: after Foundational (API + persistence via T005/T006/T007); reads `combo.thinking`.

### Within Each Story

- TDD: pure-logic tests written first and MUST fail before implementation.
- Helper/pure functions before service wiring; service wiring before UI.
- Story complete before moving to the next priority.

### Parallel Opportunities

- Phase 2: T003–T005, T009, T010, T011 in parallel (different files).
- T012 (test) is independent of T013–T016 (impl) and can be written in parallel.
- Phase 5: T020, T021, T022 in parallel.
- Phase 6: T026–T028 in parallel with US3 once US1/US2 exist.

---

## Implementation Strategy

### MVP First (US1 only)

1. Phase 1 (verification) → 2. Phase 2 (Foundational: migration + repo + API + helpers) → 3. Phase 3 (US1 injection + precedence + nested guard + trace) → **STOP & VALIDATE**: run `tests/unit/combo-thinking-injection.test.js` against a real combo; verify per-member levels injected and logged.

### Incremental Delivery

1. Setup + Foundational → 2. US1 → validate (MVP) → 3. US2 → validate → 4. US3 + Phase 6 cache-key → validate. Each story adds value without breaking prior stories.

---

## Notes

- [P] = different files, no dependency on in-flight tasks.
- `thinking` column is nullable, default `NULL` — all existing combos behave identically until a per-member value is set (backward compatible).
- No `open-sse/scripts/tests/e2e/` directory exists; combo tests live in `tests/unit/combo-*.test.js` and run with `cd tests && npx vitest run`.
- Migration applies via `runMigrationOnce` (`src/lib/db/migrate.js`), not a `db:migrate` script.
- Do NOT create a new spec for US3 (UI) — covered by FR-004 and data-model.md UI contract.
