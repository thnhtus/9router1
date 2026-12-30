---

description: "Task list for Workflow Selector & Triage Reliability"
---

# Tasks: Workflow Selector & Triage Reliability

**Input**: Design documents from `/specs/055-workflow-selector-and-triage-reliability/`

**Prerequisites**: [plan.md](file:///Users/thanhtu1/persona/9router1/specs/055-workflow-selector-and-triage-reliability/plan.md), [spec.md](file:///Users/thanhtu1/persona/9router1/specs/055-workflow-selector-and-triage-reliability/spec.md)

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (`US1`, `US2`, `US3`, `US4`)

## Phase 1: Foundational (Config & Classification)

**Purpose**: Shared error classification needed by workflow retry logic

- [x] T001 [P] [US2] Add `"already has an active mutating run"` to `isNonRetryableWorkflowError()` in `src/lib/agentRunner/workflowConfig.js`

---

## Phase 2: User Story 1 - Reliable Auto-Select Chat Workflow Routing & Error Visibility (Priority: P1)

**Goal**: Stop silent auto-select failures by fixing the missing fallback model and surfacing real failure outcomes/reasons in `agentWorkflowTriggerEvents`.

**Independent Test**: Run `npx vitest run tests/unit/agent-workflow-triggers.test.js` covering 200 match, 200 `index:0`, HTTP 404, timeout, and invalid JSON.

### Tests for User Story 1

- [x] T002 [P] [US1] Add unit tests (using mocked `deps`, no real DB writes) for `selectWorkflowForText()` / `fireAutoSelectWorkflow()` covering default fallback model `"worker"`, HTTP 404, timeout, connection error (`selector-error:<msg>`), parse error, and `{"index": 0}` in `tests/unit/agent-workflow-triggers.test.js`

### Implementation for User Story 1

- [x] T003 [US1] Replace `FALLBACK_MODEL = "free-tier-rouding"` with `"worker"` in `src/lib/agentRunner/workflowSelector.js`
- [x] T004 [US1] Add `selectWorkflowForText()` returning `{ workflow, outcome, reason }` in `src/lib/agentRunner/workflowSelector.js`, keep `pickWorkflowForText()` backwards-compatible, and support both `deps.selectWorkflowForText` and legacy `deps.pickWorkflowForText` in `fireAutoSelectWorkflow()`
- [x] T005 [US1] Update `fireAutoSelectWorkflow()` in `src/lib/agentRunner/workflowSelector.js` to record `WORKFLOW_TRIGGER_OUTCOMES.FAILED` with diagnostic reason on selector failure, `SKIPPED_NO_MATCH` only on HTTP 200 `index: 0`, collapse redundant `stamp()` + `setWorkflowRunMeta()` into one `setWorkflowRunMeta({ lastRunStatus, lastFiredAt })` call after `startWorkflowRun()` succeeds, and remove the unused `setWorkflowLastFiredAt` import

**Checkpoint**: Auto-select routing uses a valid combo and never mislogs selector errors as `skipped-no-match`.

---

## Phase 3: User Story 2 - Timeout Cancellation for Orphaned Child Runs (Priority: P1)

**Goal**: Eliminate zombie child runs when a workflow step times out and prevent 4000-char delegation contract crashes.

**Independent Test**: Run `npx vitest run tests/unit/agent-workflow-runner.test.js` verifying `stopModelAgentRun` / `stopAgentRun` are called on timeout and `delegationContract.goal` is capped at 4000 chars.

### Tests for User Story 2

- [x] T006 [P] [US2] Add unit tests verifying `stopModelAgentRun(child.id)` and `stopAgentRun(childRun.id)` are called on step timeout (and stop errors are swallowed) in `tests/unit/agent-workflow-runner.test.js`
- [x] T007 [P] [US2] Add unit test verifying `delegationContract.goal` is truncated to `<= 4000` chars when `renderedPrompt` exceeds 4000 chars in `tests/unit/agent-workflow-runner.test.js`
- [x] T008 [P] [US2] Add unit test verifying workspace lock error `"already has an active mutating run"` is not retried in `tests/unit/agent-workflow-runner.test.js`

### Implementation for User Story 2

- [x] T009 [US2] Call `deps.stopModelAgentRun?.(child.id).catch(() => {})` on `{ __timeout: true }` in `executeStepOnce()` in `src/lib/agentRunner/workflowRunner.js`
- [x] T010 [US2] Call `deps.stopAgentRun?.(childRun.id).catch(() => {})` on `{ __timeout: true }` in `executeStepOnce()` in `src/lib/agentRunner/workflowRunner.js`
- [x] T011 [US2] Cap `delegationContract.goal` to `String(renderedPrompt || "").slice(0, 4000)` in `executeStepOnce()` in `src/lib/agentRunner/workflowRunner.js`

**Checkpoint**: Timed-out steps cancel their child run before retry/finalize; long chat prompts no longer throw contract-length errors; workspace lock errors fail fast.

---

## Phase 4: User Story 3 - Consistent `lastRunStatus` / `lastFiredAt` Metadata & Recovery (Priority: P2)

**Goal**: Prevent workflows from getting stuck with `lastRunStatus = 'running'` when no active run exists.

**Independent Test**: Verify `markInterruptedWorkflowRuns()` reconciles stale `lastRunStatus` rows and `fireAgentAutomation()` does not stamp `lastFiredAt` if `startWorkflowRun()` throws.

### Tests for User Story 3

- [x] T012 [P] [US3] Add unit test (using mocked `deps`, no real DB writes) verifying `fireAgentAutomation()` does not call `setWorkflowRunMeta` / `setWorkflowLastFiredAt` when `startWorkflowRun()` throws, and performs only one `setWorkflowRunMeta({ lastRunStatus, lastFiredAt })` write on success in `tests/unit/agent-workflow-triggers.test.js`

### Implementation for User Story 3

- [x] T013 [US3] Remove premature `setWorkflowLastFiredAt()` before `startWorkflowRun()` (and clean up the unused import/binding), collapsing metadata update into a single `setWorkflowRunMeta({ lastRunStatus, lastFiredAt })` call after `startWorkflowRun()` succeeds in `src/lib/agentRunner/automations.js`
- [x] T014 [US3] Add fail-open `reconcileStaleWorkflowRunMeta()` in `src/lib/db/repos/agentWorkflowsRepo.js` (checking `hasActiveWorkflowRun(id)` and `listWorkflowRuns(1, { workflowId: id })`) and invoke it across **all** storage branches (Postgres, Supabase, and SQLite) in `markInterruptedWorkflowRuns()` so remote early returns never skip SQLite `agentWorkflows.lastRunStatus` reconciliation

**Checkpoint**: Boot recovery heals stuck `lastRunStatus` rows and failed starts do not corrupt `lastFiredAt`.

---

## Phase 5: User Story 4 - Reduce `skipped-disabled` Event Noise (Priority: P3)

**Goal**: Stop inserting thousands of `skipped-disabled` rows for passive `chat-message` triggers.

### Tests for User Story 4

- [x] T015 [P] [US4] Add unit test verifying disabled `chat-message` workflows return `{ outcome: "skipped-disabled" }` without calling `createTriggerEvent` in `tests/unit/agent-workflow-triggers.test.js`

### Implementation for User Story 4

- [x] T016 [US4] Skip `recordEventSafe()` DB write when `!wf.enabled && triggerType === "chat-message"` in `src/lib/agentRunner/automations.js`

---

## Phase 6: Verification & Live DB Reconciliation

- [x] T017 Run full workflow unit test suite: `npx vitest run tests/unit/agent-workflows.test.js tests/unit/agent-workflow-runner.test.js tests/unit/agent-workflow-schedule.test.js tests/unit/agent-workflow-triggers.test.js tests/unit/chat-workflow-automation.test.js tests/unit/live-queue-leaks.test.js`
- [x] T018 (Requires user confirmation for live DB) Reconcile `combo-fail-triage` in `~/.9router-dev/db/data.sqlite`: reset `lastRunStatus` from `'running'` to `'succeeded'` and set `maxRetries` to `0`
- [x] T019 (Requires user confirmation for rebuild/restart) Rebuild standalone bundle and restart server on port `20128` so code fixes take effect

## Dependencies & Execution Order

- `T001` (Phase 1) can run immediately and in parallel with `T002–T005`.
- `US1` (`T002–T005`), `US2` (`T006–T011`), `US3` (`T012–T014`), `US4` (`T015–T016`) touch mostly separate files; `T013` and `T016` both edit `src/lib/agentRunner/automations.js` so apply them sequentially.
- `T017` runs after all code tasks complete; `T018–T019` require explicit user approval before modifying `~/.9router-dev/db/data.sqlite` or restarting port `20128`.
