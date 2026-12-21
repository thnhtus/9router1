# Tasks: Complete Model Grouping Wiring Across All Combo Paths

**Input**: Design documents from `/specs/040-grouping-fallback-completion/`

**Prerequisites**: plan.md (required), spec.md (required), research.md, data-model.md, contracts/, quickstart.md

**Tests**: Included (repo convention for combo changes; spec 037 same approach).

**Organization**: Tasks grouped by user story for independent implementation.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: US1, US2, US3

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: None required — this feature is additive on top of spec 037.

- [x] T001 Confirm spec 037 baseline: `open-sse/services/combo.js` imports `resolveFallback`, `filterPoolForRole`, `isGroupingEnabled` from `../../src/lib/modelGroups.js` and `injectGroupFallback` exists (no code change)

**Checkpoint**: Baseline verified.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Make `injectGroupFallback` usable on every fail path (including no-trace).

- [x] T002 [P] [US1] Refactor `injectGroupFallback` in `open-sse/services/combo.js`: remove the early return `if (typeof trace?.note !== "function") return null;` so injection works without trace; call `resolveFallback(models, failedModel, null)` (no trace) so only `injectGroupFallback` owns the single `groupFallback` note; guard every `trace.note(...)` call with `if (typeof trace?.note === "function")`. Keep array-length invariant and tried/queued guards.
- [x] T003 [US1] Update unit tests for no-trace injection in `tests/unit/combo-group-fallback.test.js` (add case: trace without `note` still injects peer; trace null still returns model without throwing).

**Checkpoint**: Helper ready for all fail paths.

---

## Phase 3: User Story 1 - Failover on timeout/transport/request-scoped (Priority: P1) 🎯 MVP

**Goal**: Mọi kiểu fail (HTTP error, request-scoped 4xx, timeout, transport exception) đều kích hoạt group fallback; client abort và grouping-disabled giữ nguyên hành vi.

**Independent Test**: Combo `[A, C, B]` với A fail theo các kiểu khác nhau; B (cùng group) được thử trước C; trace ghi `groupFallback` khi trace hỗ trợ.

### Tests for User Story 1

- [x] T004 [P] [US1] Add tests in `tests/unit/combo-group-fallback-timeout.test.js` covering:
  - timeout path injects same-group peer (use `attemptTimeoutMs` small + slow `handleSingleModel` mock to trigger `ATTEMPT_TIMEOUT`)
  - request-scoped 4xx path injects same-group peer
  - transport-exception path injects same-group peer
  - client abort path does NOT inject and returns 499
  - grouping disabled (`isGroupingEnabled` false) does NOT inject on timeout
  - no peer available → no injection, original order

### Implementation for User Story 1

- [x] T005 [US1] In `open-sse/services/combo.js` request-scoped 4xx branch (before `continue`), call `await injectGroupFallback(i, modelStr, rotatedModels, trace, log);`
- [x] T006 [US1] In `open-sse/services/combo.js` timeout branch (`attemptTimedOut`), before `continue`, call `await injectGroupFallback(i, modelStr, rotatedModels, trace, log);`
- [x] T007 [US1] In `open-sse/services/combo.js` transport/exception catch branch, after `trace.failed(...)` and before end of catch, call `await injectGroupFallback(i, modelStr, rotatedModels, trace, log);`
- [x] T008 [US1] Verify `rotatedModels[i+1]` injection keeps array length and does not duplicate already-tried/queued models (existing guards in helper).

**Checkpoint**: US1 independently testable — all fail kinds covered.

---

## Phase 4: User Story 2 - Orchestrate role filtering (Priority: P1)

**Goal**: Orchestrate chọn planner/worker theo vai trò; fail-open; tôn trọng lựa chọn tường minh.

**Independent Test**: Pool hỗn hợp; orchestrate auto-planner thuộc nhóm planning; worker pool loại model thiếu tools; planner không nằm trong worker pool.

### Tests for User Story 2

- [x] T009 [P] [US2] Add tests in `tests/unit/combo-orchestrate-role.test.js` covering:
  - single worker / planner-only combo: worker pool rỗng sau exclusion → fail-open giữ worker đó
  - auto-planner chosen from planning pool (reasoning + ctx ≥128k) when ≥1 such member
  - ranker picks within filtered planning pool; if ranker null → first planning candidate
  - worker pool filtered to execute (tools + ctx ≥64k); no-tools model excluded
  - planner excluded from worker pool; if empty after exclusion → fail-open to original
  - explicit plannerModel not overridden
  - empty filter result → original pool retained (fail-open)
  - trace has `roleFilter` note (role, inputCount, outputCount, excluded) when trace supports

### Implementation for User Story 2

- [x] T010 [US2] Update `src/lib/llmStats.js` `buildOrchestrateAssigner`: make returned `pickPlanner` accept optional pool override `(pool) => pickPlanner(pool?.length ? pool : workers, catalog, roles, { fresh })`. Then in `handleOrchestrateChat`, replace auto-planner selection block with: compute `planningPool = await filterPoolForRole(workers, "planning")` (fail-open to `workers`); `autoPlanner = pickPlanner?.(planningPool) || planningPool[0] || workers[0]` when no explicit planner.
- [x] T011 [US2] In `handleOrchestrateChat`, after determining `planner`, compute `nonPlanner = workers.filter(m => m !== planner)` (or `[planner]` if empty); `executePool = await filterPoolForRole(nonPlanner, "execute")` (fail-open to `nonPlanner`); set `workerPool = executePool`.
- [x] T012 [US2] Replace all downstream uses of `workers` in orchestrate with `workerPool`: `buildPlannerPrompt`, `parsePlan`, `assign` (pass `workers: workerPool`), fan-out, `nextWorker` (safe when `from` not in pool: `indexOf` -1 guard), failover/retry, `comboFallbackModels`, and `summarizeLargeToolResults(body, handleSingleModel, workerPool[0], ...)`; keep `fallbackDirect` using full members as before.
- [x] T013 [US2] Capture role-filter metadata and attach `trace.note(0, { roleFilter: { role, inputCount, outputCount, excluded } })` best-effort after `startComboTrace`, when trace exists (no-op if subtasks/attempt 0 absent).

**Checkpoint**: US2 independently testable.

---

## Phase 5: User Story 3 - Trace observability (Priority: P2)

**Goal**: Operator đọc trace thấy `groupFallback` (mọi nhánh fail) và `roleFilter` (orchestrate) với đủ trường.

**Independent Test**: Chạy request lỗi/timeout + orchestrate, đọc trace thấy note đầy đủ.

### Tests for User Story 3

- [x] T014 [P] [US3] Add tests verifying trace note shapes:
  - `groupFallback`: `{ from, to, reason }` (no-trace case: no throw, no note)
  - `roleFilter`: `{ role, inputCount, outputCount, excluded }` (best-effort, no throw if trace absent)

### Implementation for User Story 3

- [x] T015 [US3] Ensure timeout/transport/request-scoped branches pass `trace` to `injectGroupFallback` and that helper records note only when `trace.note` exists (already from T002).
- [x] T016 [US3] Ensure orchestrate attaches `roleFilter` note to attempt 0 after trace creation (from T013).

**Checkpoint**: All stories independently functional.

---


## Phase 6: User Story 4 - Role passing & dead smart-routing entry cleanup (Priority: P2)

**Goal**: Role là tham số nội bộ tường minh, không đọc từ `body.role`; plan-execute và orchestrate dùng chung helper fail-open; entry `raceSmartChoice(body, models)` không còn là đường lọc sống/sai hợp đồng.

**Independent Test**: Qua entry thật `handlePlanExecuteChat`/`handleOrchestrateChat` với capabilities/catalog giả lập, pool hỗn hợp được lọc đúng vai trò; request lên leaf không chứa top-level `role` nội bộ.

### Tests for User Story 4

- [x] T022 [P] [US4] Add tests in `tests/unit/combo-role-passing.test.js` covering:
  - role được truyền theo pha, không đọc từ `body.role` (client gửi `role` không ảnh hưởng routing)
  - plan-execute và orchestrate dùng chung `filterPoolForRole` và fail-open nhất quán
  - `raceSmartChoice` không còn đọc `body.role` (hoặc bị loại bỏ)

### Implementation for User Story 4

- [x] T023 [US4] Refactor `raceSmartChoice` in `open-sse/services/systemoneRouter.js`: đổi signature thành `raceSmartChoice(role, models, trace = null)` nhận role tường minh, không đọc `body.role`; hoặc loại bỏ nếu không có caller production (khuyến nghị: refactor + giữ export cho caller tương lai).
- [x] T024 [US4] Xác nhận plan-execute và orchestrate đều gọi `filterPoolForRole` trực tiếp (đã có) và không còn đường lọc nào đọc `body.role`; xóa/sửa entry chết tương ứng.
- [x] T025 [US4] Audit translators/executors (`open-sse/handlers/chatCore.js`, `open-sse/executors/*.js`) để đảm bảo không có top-level `role` nội bộ bị serialize lên payload nhà cung cấp; nếu có, strip trước khi gửi (fail-open).
- [x] T026 [US4] Ghi trace `roleFilter` (camelCase) ở các đường orchestrate/plan-execute khi trace hỗ trợ (best-effort).

**Checkpoint**: US4 independently testable.

---

## Phase 7: Polish & Cross-Cutting Concerns

- [x] T017 [P] Run targeted tests: `npx vitest run tests/unit/combo-*.test.js tests/unit/modelGroups*.test.js` (expect all pass, 1 pre-existing skip); include new US4 tests; measure grouping/filtering overhead (SC-006: p95 < 20ms per fail/pool selection)
- [x] T018 [P] Lint changed files: `npx eslint open-sse/services/combo.js open-sse/services/systemoneRouter.js tests/unit/combo-*.test.js src/lib/llmStats.js`
- [x] T019 Rebuild + restart existing standalone server on port 20128 (reuse process; no new port) and run health check
- [x] T020 Execute quickstart.md scenarios (A–I) against :20128
- [x] T021 Update CHANGELOG.md with conventional commit entry for this feature

---

## Dependencies & Execution Order

### Phase Dependencies
- Phase 1 → Phase 2 → (Phase 3, Phase 4, Phase 5, Phase 6) → Phase 7
- Phase 3 and Phase 4 can run in parallel after Phase 2 (different code regions of combo.js; coordinate merge carefully).

### Within Each User Story
- Tests (T004/T009/T014/T022) MUST be written and FAIL before implementation (T005–T007/T010–T013/T015–T016/T023–T026).

### Parallel Opportunities
- T002 [P], T004 [P], T009 [P], T014 [P], T022 [P], T017 [P], T018 [P] can run in parallel where files don't conflict.

---

## Implementation Strategy

### MVP First (User Story 1)
1. Complete Phase 1–2.
2. Complete Phase 3 (US1) — timeout/request-scoped/transport injection.
3. **STOP and VALIDATE**: T004 tests pass; live Scenario A–E.
4. Then Phase 4 (US2), Phase 5 (US3), Phase 6 (US4).
5. Phase 7 polish.

### Incremental Delivery
1. Phase 1–2 → helper ready.
2. + Phase 3 → all fail paths grouping (MVP).
3. + Phase 4 → orchestrate role filtering.
4. + Phase 5 → trace observability.
5. + Phase 6 → explicit role passing & dead entry cleanup.
6. + Phase 7 → verified & documented.

---

## Notes
- [P] tasks = different files, no dependencies.
- [Story] label maps task to specific user story for traceability.
- Each user story should be independently completable and testable.
- Verify tests fail before implementing.
- Commit after each task or logical group.
- Avoid: vague tasks, same file conflicts, cross-story dependencies that break independence.