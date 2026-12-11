---
description: "Task list for Combo Error Handling & Failover Resilience"
---

# Tasks: Combo Error Handling & Failover Resilience

**Input**: Design documents from `/specs/023-combo-error-handling-resilience/`  
**Prerequisites**: [plan.md](file:///Users/thanhtu1/persona/9router1/specs/023-combo-error-handling-resilience/plan.md), [spec.md](file:///Users/thanhtu1/persona/9router1/specs/023-combo-error-handling-resilience/spec.md)

**Organization**: Tasks are grouped by user story (US1–US4) to enable independent implementation and testing of each increment.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1, US2, US3, US4)

---

## Phase 1: Setup & Baseline Verification

**Purpose**: Ensure existing combo test suite passes before making changes and scaffold the new test file.

- [x] T001 Run existing combo unit test suite (`npx vitest run tests/unit/combo-*.test.js`) to establish a clean baseline
- [x] T002 [P] Create test scaffold `tests/unit/combo-error-resilience.test.js` with shared mock `handleSingleModel` and SSE response helpers

---

## Phase 2: User Story 1 - Resilient Failover Across Fusion Judge & Orchestrate Planner (Priority: P1) 🎯 MVP

**Goal**: Eliminate single-point-of-failure calls in `handleFusionChat` (judge step) and `handleOrchestrateChat` (planner fallback & synthesis step).

**Independent Test**: Run US1 tests in `tests/unit/combo-error-resilience.test.js` mocking `judge` / `planner` failures (503, 400 context overflow) and verifying failover to panel/worker models.

### Tests for User Story 1

- [x] T003 [P] [US1] Add unit tests in `tests/unit/combo-error-resilience.test.js` for `handleFusionChat`: judge 503 failover to panel model, judge 400 context-overflow truncation/fallback, `answers.length === 1` fallback, and `answers.length === 0` surfacing `earliestRetryAfter`/`requestScoped`
- [x] T004 [P] [US1] Add unit tests in `tests/unit/combo-error-resilience.test.js` for `handleOrchestrateChat`: `askPlanner` failure skipping failed planner first, `results.length === 0` fallback via combo, and synthesis step failover when `planner` returns 503

### Implementation for User Story 1

- [x] T005 [US1] Update `handleFusionChat` in `open-sse/services/combo.js` to track panel `earliestRetryAfter` / `requestScopedResult` when `answers.length === 0`
- [x] T006 [US1] Update `handleFusionChat` in `open-sse/services/combo.js` to route `answers.length === 1` and final `judge` execution through `handleComboChat` (`[judge, ...panel.filter(m => m !== judge)]`) with context-overflow answer trimming fallback
- [x] T007 [US1] Update `handleOrchestrateChat` in `open-sse/services/combo.js` to add `fallbackDirect(excludeFailedPlanner)` using `handleComboChat` for planner-failure (`subtasks.length < 2`), `results.length === 0`, and final synthesis step

**Checkpoint**: Fusion judge and Orchestrate planner/synthesis no longer have single-point-of-failure paths.

---

## Phase 3: User Story 2 - Fix Core Failover Edge Cases in `handleComboChat` (Priority: P1) 🎯 MVP

**Goal**: Fix `peekComboResponse` throw handling, remove unnecessary 5s cross-model sleep on 502/503/504, decouple `requestScoped` from fairness penalties, and align `lastStatus`/`lastError` reporting.

**Independent Test**: Run US2 tests in `tests/unit/combo-error-resilience.test.js` verifying failover latency, fairness state, and error envelope consistency.

### Tests for User Story 2

- [x] T008 [P] [US2] Add unit tests in `tests/unit/combo-error-resilience.test.js` for: `peekComboResponse` throw continuing to next model (empty SSE only on last model), 503 failover completing in `<100ms` without 5s sleep, `requestScoped` 400 not incrementing `fail`/`errSeq` in `getComboFairness`, and consistent `status`/`error.message` when all models fail

### Implementation for User Story 2

- [x] T009 [US2] Update `peekComboResponse` `catch` block in `open-sse/services/combo.js` to clear sticky, record failure/trace, and `continue` to the next model when `i < rotatedModels.length - 1`
- [x] T010 [US2] Remove the blocking `setTimeout(cooldownMs)` before advancing to a different model on 502/503/504 in `open-sse/services/combo.js`
- [x] T011 [US2] Stop calling `markComboMember(..., true)` on `requestScoped` errors in `open-sse/services/combo.js` so `fail` and `errSeq` are not polluted
- [x] T012 [US2] Collect `attemptErrors` in `handleComboChat` in `open-sse/services/combo.js` and select a consistent representative `{ status, message }` pair when all models fail

**Checkpoint**: Core `handleComboChat` failover is fast, consistent, and fairness-safe.

---

## Phase 4: User Story 3 - Per-Attempt Timeout & Hedged (Speculative) Requests (Priority: P2)

**Goal**: Propagate client `AbortSignal`, enforce per-attempt timeout (`attemptTimeoutMs`), and support optional parallel hedging (`hedgeDelayMs`) to cut tail latency.

**Independent Test**: Run US3 tests in `tests/unit/combo-error-resilience.test.js` with delayed/hung mock promises and `AbortController` verification.

### Tests for User Story 3

- [x] T013 [P] [US3] Add unit tests in `tests/unit/combo-error-resilience.test.js` for: `clientSignal.aborted` stopping loop immediately without failover or health penalty, `attemptTimeoutMs` aborting hung model and failing over with 504, `hedgeDelayMs` racing model 1 & model 2 and aborting the slower branch, and semaphore release on aborted hedge branch

### Implementation for User Story 3

- [x] T014 [US3] Add `signal`, `attemptTimeoutMs`, and `hedgeDelayMs` parameters to `handleComboChat` in `open-sse/services/combo.js` and guard loop iterations against `signal?.aborted`
- [x] T015 [US3] Wrap per-model execution (`handleSingleModel` + `peekComboResponse`) with `AbortController` timeout (`attemptTimeoutMs`) in `open-sse/services/combo.js`, passing `attemptSignal` to `handleSingleModel`
- [x] T016 [US3] Implement speculative hedging (`hedgeDelayMs > 0`) in `open-sse/services/combo.js` racing attempt `i` and `i + 1`, aborting the losing branch, and ensuring `modelSemaphore` releases on abort
- [x] T017 [P] [US3] Wire `request.signal` and `comboCfg.attemptTimeoutMs` / `comboCfg.hedgeDelayMs` from `src/sse/handlers/chat.js` into `handleComboChat`, `handleFusionChat`, and `handleOrchestrateChat`

**Checkpoint**: Hung upstreams fail over cleanly within `attemptTimeoutMs`, and optional hedging cuts tail latency.

---

## Phase 5: User Story 4 - Mid-Stream Failure Recovery (Priority: P3)

**Goal**: Optionally recover mid-stream prose interruptions after HTTP 200 commit using remaining combo models, or emit a clean SSE termination on unrecoverable errors.

**Independent Test**: Run US4 tests in `tests/unit/combo-error-resilience.test.js` with a mock SSE stream that emits partial text then errors before `[DONE]`.

### Tests for User Story 4

- [x] T018 [P] [US4] Add unit tests in `tests/unit/combo-error-resilience.test.js` for: mid-stream error after partial prose triggering continuation on model 2 when `midStreamRecovery: true`, skipping recovery when `tool_calls` were already emitted, and clean SSE termination + health failure recording when recovery is off or fails

### Implementation for User Story 4

- [x] T019 [US4] Implement opt-in `wrapMidStreamRecovery` helper in `open-sse/services/combo.js` (reusing continuation prompt pattern from `open-sse/services/lengthContinuation.js`) for SSE prose streams without `tool_calls`
- [x] T020 [US4] Wire `midStreamRecovery` config from `comboStrategies[name]` in `src/sse/handlers/chat.js` into `handleComboChat`

**Checkpoint**: Mid-stream drops are either seamlessly continued on a backup model or terminated cleanly.

---

## Phase 6: Final Verification & Polish

**Purpose**: Full regression verification across all combo tests.

- [x] T021 Run `npx vitest run tests/unit/combo-error-resilience.test.js` and verify all new tests pass
- [x] T022 Run full combo regression suite `npx vitest run tests/unit/combo-*.test.js` and verify 0 failures

---

## Dependencies & Execution Order

- **Phase 1 (T001–T002)** → must run first.
- **Phase 2 (US1, T003–T007)** and **Phase 3 (US2, T008–T012)** → both P1, touch different functions in `open-sse/services/combo.js`; can be implemented sequentially or with tests written in parallel (`T003`, `T004`, `T008`).
- **Phase 4 (US3, T013–T017)** → depends on Phase 3 (`handleComboChat` loop structure).
- **Phase 5 (US4, T018–T020)** → depends on Phase 4 (`signal` & `handleComboChat` stream return path).
- **Phase 6 (T021–T022)** → final verification after all desired phases are complete.
