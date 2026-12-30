# Tasks: Agent Workflow Reliability

**Input**: Design documents from `/specs/042-agent-workflow-reliability/`  
**Prerequisites**: plan.md (required), spec.md (required), research.md, data-model.md, contracts/, quickstart.md

**Tests**: Included (explicitly required by `specs/042-agent-workflow-reliability/spec.md` FR-006/FR-008/SC-001/SC-002/SC-003 and by plan/quickstart verification strategy).

**Organization**: Tasks are grouped by user story so each story can be implemented and verified independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`..`[US4]`) for story-phase tasks only
- Every task includes an exact file path

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Create the planned module/migration/test scaffolding used by all stories.

- [X] T001 Create workflow reliability defaults/constants module in `src/lib/agentRunner/workflowConfig.js`
- [X] T002 [P] Create migration scaffold for workflow reliability fields/tables in `src/lib/db/migrations/017-workflow-reliability.js`
- [X] T003 [P] Create trigger-event repository scaffold in `src/lib/db/repos/agentWorkflowEventsRepo.js`
- [X] T004 [P] Create workflow scheduler module scaffold in `src/lib/agentRunner/workflowScheduler.js`
- [X] T005 [P] Create runner reliability unit test file scaffold in `tests/unit/agent-workflow-runner.test.js`
- [X] T006 [P] Create trigger reliability unit test file scaffold in `tests/unit/agent-workflow-triggers.test.js`
- [X] T007 [P] Create schedule reliability unit test file scaffold in `tests/unit/agent-workflow-schedule.test.js`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core schema/repo/config/route scaffolding that MUST be complete before user story work.

**⚠️ CRITICAL**: No user story implementation begins until this phase is complete.

- [X] T008 Add workflow/run/trigger-event schema fields and `agentWorkflowTriggerEvents` table in `src/lib/db/schema.js`
- [X] T009 Implement migration 017 (workflow reliability columns/indexes/trigger-events table) in `src/lib/db/migrations/017-workflow-reliability.js`
- [X] T010 Register migration 017 in `src/lib/db/migrations/index.js`
- [X] T011 [P] Extend workflow repo row mapping/validation/persistence for timeout/retry/schedule fields in `src/lib/db/repos/agentWorkflowsRepo.js`
- [X] T012 [P] Implement trigger-event persistence/query helpers in `src/lib/db/repos/agentWorkflowEventsRepo.js`
- [X] T013 [P] Add shared trigger outcome constants and result normalization in `src/lib/agentRunner/automations.js`
- [X] T014 [P] Add run status/skip-reason/timeout constants and output-cap helpers in `src/lib/agentRunner/workflowConfig.js`
- [X] T015 Extend workflow API validation for new fields (`scheduleCron`, `maxRetries`, timeouts, autoSelect) in `src/app/api/agent-workflows/route.js`
- [X] T016 [P] Add trigger-events list API route scaffold in `src/app/api/agent-workflows/events/route.js`
- [X] T017 [P] Add trigger-test API route scaffold in `src/app/api/agent-workflows/trigger-test/route.js`
- [X] T018 [P] Add duplicate workflow API route scaffold in `src/app/api/agent-workflows/[id]/duplicate/route.js`

**Checkpoint**: Schema/migration/repos/constants/routes scaffold are ready; user stories can proceed.

---

## Phase 3: User Story 1 - Run a workflow reliably by hand (Priority: P1) 🎯 MVP

**Goal**: Manual runs finish with a clear final state (succeeded/failed/stopped/timed_out) and never remain stuck active.

**Independent Test**: Create a 1-step model workflow in dashboard, run it manually and see `succeeded` + output; force a failing step and see `failed` + reason; stop a running workflow and confirm final `stopped`; simulate timeout and confirm `timed_out`; invalid save/run is rejected with a specific message.

### Tests for User Story 1

- [X] T019 [P] [US1] Add runner tests for success/failure/stop/timeout/invalid-target finalization in `tests/unit/agent-workflow-runner.test.js`
- [X] T020 [P] [US1] Add runner tests for bounded retry (max 2, transient-only, timeout counts as transient) and no-retry invalid cases in `tests/unit/agent-workflow-runner.test.js`

### Implementation for User Story 1

- [X] T021 [US1] Implement per-step/per-run timeout handling and terminal status finalization in `src/lib/agentRunner/workflowRunner.js` (timeout retryable within run/step budget; final timeout respects `onFailure`)
- [X] T022 [US1] Implement bounded retry policy and per-attempt step result recording in `src/lib/agentRunner/workflowRunner.js` (timeout is transient; after final attempt apply `onFailure`)
- [X] T023 [US1] Implement active-run dedupe and global concurrency limit guard for manual starts in `src/lib/agentRunner/workflowRunner.js` (same-workflow => `skipped-already-running`; global cap => `skipped-concurrency-limit`)
- [X] T024 [US1] Persist run/step terminal metadata (`status`, `skipReason`, `attemptCount`, capped output/error, endedAt) and ensure boot/startup interrupted-run recovery is invoked in `src/lib/db/repos/agentWorkflowsRepo.js` and `src/lib/agentRunner/workflowRunner.js`
- [X] T025 [US1] Enforce pre-run workflow validation and return 409 for dedupe/concurrency skips in `src/app/api/agent-workflows/[id]/run/route.js` (`skipped-already-running` / `skipped-concurrency-limit`)
- [X] T026 [US1] Surface stop/timeout/retry/skip states in run detail UI in `src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js`
- [X] T027 [US1] Add manual-run validation/error feedback for invalid workflow input in `src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js`

**Checkpoint**: US1 is fully functional and testable independently (MVP).

---

## Phase 4: User Story 2 - Trigger workflows automatically from real events (Priority: P1)

**Goal**: Declared triggers actually fire with correct semantics, and every evaluation records a visible outcome/reason.

**Independent Test**: Trigger each supported event once and confirm one matching run; repeat inside cooldown and confirm `skipped-cooldown`; confirm chat-message auto-select picks at most one or none without breaking chat; confirm combo-fail fires once only for final combo failure after fallback.

### Tests for User Story 2

- [X] T028 [P] [US2] Add trigger outcome tests for cooldown/disabled/no-match/already-running/concurrency-limit in `tests/unit/agent-workflow-triggers.test.js`
- [X] T029 [P] [US2] Add combo-fail final-failure-once tests (not per attempt, not on success fallback, no fire on member-drop-only path) in `tests/unit/agent-workflow-triggers.test.js`
- [X] T030 [P] [US2] Extend chat workflow automation tests for auto-select/chat trigger safety in `tests/unit/chat-workflow-automation.test.js`

### Implementation for User Story 2

- [X] T031 [US2] Implement trigger evaluation recording (`fired`/`skipped-*`/`rejected`/`failed` outcomes with reason/runId) in `src/lib/agentRunner/automations.js`
- [X] T032 [US2] Enforce per-workflow cooldown and same-workflow/global concurrency skips before starting runs in `src/lib/agentRunner/automations.js`
- [X] T033 [US2] Wire chat-message auto-select toggle/selection outcome recording in `src/lib/agentRunner/workflowSelector.js`
- [X] T034 [US2] Keep chat trigger fail-open and pass workflow autoSelect config through chat path in `src/sse/handlers/chat.js`
- [X] T035 [US2] Record workflow-model invocation outcomes/errors for `workflow/<name>` runs in `src/sse/services/chatWorkflow.js`
- [X] T036 [US2] Emit `combo-fail` once on final combo execution failure in `open-sse/services/combo.js` and remove/replace existing `doDrop()` member-drop `combo-fail` fire so no per-attempt/per-drop duplicate fires
- [X] T037 [US2] Keep webhook/task-done hook protected and persist trigger evaluation results in `src/app/api/cli-agents/hooks/[trigger]/route.js`
- [X] T038 [US2] Implement manual trigger-test evaluation endpoint in `src/app/api/agent-workflows/trigger-test/route.js` (return outcome, reason, workflowId/runId when fired)
- [X] T039 [US2] Add trigger events list/filter endpoint in `src/app/api/agent-workflows/events/route.js`
- [X] T040 [US2] Add auto-select toggle and trigger-test controls to workflow UI in `src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js` (show trigger-test outcome/reason/runId)

**Checkpoint**: US2 trigger matrix is observable and independently verifiable.

---

## Phase 5: User Story 3 - Control and observe daily workflow operations (Priority: P2)

**Goal**: Operators can inspect runs/events, understand skips/failures, and history stays bounded.

**Independent Test**: Generate mixed success/failure runs, filter runs by workflow/status/trigger, open run detail to see failing step and trigger reason, exceed retention/output limits and confirm pruning/capping.

### Tests for User Story 3

- [X] T041 [P] [US3] Add repo tests for run/event filtering and retention pruning in `tests/unit/agent-workflow-runner.test.js`
- [X] T042 [P] [US3] Add API contract tests for runs/events filter params in `tests/unit/agent-workflow-triggers.test.js`

### Implementation for User Story 3

- [X] T043 [US3] Add run list filters (`workflowId`, `status`, `triggerType`) in `src/lib/db/repos/agentWorkflowsRepo.js`
- [X] T044 [US3] Implement trigger-event query filters and bounded retention pruning in `src/lib/db/repos/agentWorkflowEventsRepo.js`
- [X] T045 [US3] Apply run retention/output-size caps during run updates in `src/lib/agentRunner/workflowRunner.js`
- [X] T046 [US3] Add run list filter query handling in `src/app/api/agent-workflows/runs/route.js`
- [X] T047 [US3] Return trigger source/skip reason/run detail fields needed for ops in `src/app/api/agent-workflows/runs/[runId]/route.js`
- [X] T048 [US3] Add run filters and trigger-events/skip-reason panel in `src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js`
- [X] T049 [US3] Show capped-output indicator and failure context in run detail modal in `src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js`

**Checkpoint**: US3 observability and bounded-history controls work independently.

---

## Phase 6: User Story 4 - Schedule workflows and reuse them safely (Priority: P3)

**Goal**: Operators can schedule workflows safely and duplicate workflow definitions.

**Independent Test**: Save a valid 5-field cron schedule, see next run, observe scheduled execution and next-run advance; invalid cron is rejected; disabled schedule does not fire; duplicated workflow runs independently.

### Tests for User Story 4

- [X] T050 [P] [US4] Add cron parse/next-run/no-replay/missed-window tests in `tests/unit/agent-workflow-schedule.test.js`
- [X] T051 [P] [US4] Add duplicate workflow API/repo tests in `tests/unit/agent-workflow-runner.test.js`

### Implementation for User Story 4

- [X] T052 [US4] Implement 5-field cron validation and next-run calculation (server local) in `src/lib/agentRunner/workflowScheduler.js`
- [X] T053 [US4] Implement due-schedule scan/fire/nextRunAt advance with no missed-window burst in `src/lib/agentRunner/workflowScheduler.js`
- [X] T054 [US4] Start/guard workflow scheduler in Node runtime startup in `src/instrumentation.js`
- [X] T055 [US4] Persist schedule fields (`scheduleCron`, `nextRunAt`, last schedule metadata) in `src/lib/db/repos/agentWorkflowsRepo.js`
- [X] T056 [US4] Implement duplicate workflow repo/service logic in `src/lib/db/repos/agentWorkflowsRepo.js`
- [X] T057 [US4] Implement duplicate workflow API endpoint in `src/app/api/agent-workflows/[id]/duplicate/route.js`
- [X] T058 [US4] Add schedule fields/validation UI and next-run display in `src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js`
- [X] T059 [US4] Add duplicate workflow action in `src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js`

**Checkpoint**: US4 scheduling/duplication works independently on top of stable US1-US3.

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: End-to-end verification, docs alignment, and release-quality evidence.

- [X] T060 [P] Update workflow reliability verification notes and evidence checklist in `specs/042-agent-workflow-reliability/quickstart.md`
- [X] T061 [P] Align contracts with final implemented routes/fields in `specs/042-agent-workflow-reliability/contracts/workflows-api.yaml`
- [X] T062 Run targeted vitest suite: `cd tests && npx vitest run unit/chat-workflow-automation.test.js unit/agent-workflow-runner.test.js unit/agent-workflow-triggers.test.js unit/agent-workflow-schedule.test.js --reporter=verbose`
- [X] T063 Run eslint on changed files (minimum: `npx eslint src/lib/agentRunner/workflowRunner.js src/lib/agentRunner/automations.js src/lib/agentRunner/workflowSelector.js src/lib/agentRunner/workflowScheduler.js src/lib/db/repos/agentWorkflowsRepo.js src/lib/db/repos/agentWorkflowEventsRepo.js src/lib/db/schema.js src/lib/db/migrations/017-workflow-reliability.js src/app/api/agent-workflows/route.js src/app/api/agent-workflows/[id]/run/route.js src/app/api/agent-workflows/[id]/duplicate/route.js src/app/api/agent-workflows/runs/route.js src/app/api/agent-workflows/runs/[runId]/route.js src/app/api/agent-workflows/events/route.js src/app/api/agent-workflows/trigger-test/route.js src/app/api/cli-agents/hooks/[trigger]/route.js src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js open-sse/services/combo.js src/instrumentation.js`)
- [x] T064 Perform live `:20128` smoke checks (no new port): `GET /api/agent-workflows`, `GET /api/agent-workflows/runs?limit=5`, `GET /api/agent-workflows/events?limit=10`, manual run+stop+failed-timeout cases in `/dashboard/cli-agents`, and trigger-test/webhook hook auth checks; record evidence in `specs/042-agent-workflow-reliability/quickstart.md` *(API smoke, unauth hook 403, and `/dashboard/cli-agents` Workflows UI render verified 2026-12-30 alongside 2026-12-22 evidence)*

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: no dependencies.
- **Phase 2 (Foundational)**: depends on Phase 1; blocks all user stories.
- **Phase 3 (US1)**: depends on Phase 2; MVP baseline.
- **Phase 4 (US2)**: depends on Phase 2 and reuses US1 run creation/finalization.
- **Phase 5 (US3)**: depends on Phase 2; best after US1/US2 data exists.
- **Phase 6 (US4)**: depends on Phase 2; schedule execution depends on US1 runner reliability.
- **Phase 7 (Polish)**: depends on desired user stories complete.

### User Story Dependencies

- **US1 (P1)**: independent after Foundational (recommended MVP).
- **US2 (P1)**: independent after Foundational, but validates against US1 run lifecycle.
- **US3 (P2)**: independent after Foundational; consumes run/event records from US1/US2.
- **US4 (P3)**: independent after Foundational; schedule path depends on US1 runner.

### Within Each User Story

- Write tests first (ensure they fail for missing behavior), then implement.
- Repo/schema/helpers before API wiring.
- API wiring before dashboard UI.
- Story checkpoint before moving to lower priority.

### Parallel Opportunities

- Setup: T002-T007 parallel.
- Foundational: T011-T014 and T016-T018 parallel after T008-T010.
- US1: T019-T020 parallel; T026-T027 parallel after T025.
- US2: T028-T030 parallel; T036-T040 touch different files but coordinate on shared trigger semantics.
- US3: T041-T042 parallel; T046-T049 parallel after repo/runtime support.
- US4: T050-T051 parallel; T057-T059 parallel after repo/scheduler core.

## Parallel Example: User Story 1

```bash
# Tests first (parallel)
Task: "T019 [US1] Runner finalization tests in tests/unit/agent-workflow-runner.test.js"
Task: "T020 [US1] Bounded retry tests in tests/unit/agent-workflow-runner.test.js"

# Then UI updates in parallel after API contract is stable
Task: "T026 [US1] Run detail status UI in src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js"
Task: "T027 [US1] Manual-run validation UI in src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js"
```

## Parallel Example: User Story 2

```bash
# Trigger tests (parallel)
Task: "T028 [US2] Trigger outcome tests in tests/unit/agent-workflow-triggers.test.js"
Task: "T029 [US2] Combo-fail final-failure tests in tests/unit/agent-workflow-triggers.test.js"
Task: "T030 [US2] Chat automation tests in tests/unit/chat-workflow-automation.test.js"

# Different integration points (parallel, coordinate shared semantics)
Task: "T036 [US2] Final combo-fail emission in open-sse/services/combo.js"
Task: "T038 [US2] Trigger-test endpoint in src/app/api/agent-workflows/trigger-test/route.js"
Task: "T039 [US2] Trigger events endpoint in src/app/api/agent-workflows/events/route.js"
```

## Parallel Example: User Story 3

```bash
# Data/query work in parallel
Task: "T043 [US3] Run filters in src/lib/db/repos/agentWorkflowsRepo.js"
Task: "T044 [US3] Trigger-event filters/retention in src/lib/db/repos/agentWorkflowEventsRepo.js"

# API/UI surfaces in parallel after data layer
Task: "T046 [US3] Runs filter API in src/app/api/agent-workflows/runs/route.js"
Task: "T048 [US3] Runs/events UI panel in src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js"
```

## Parallel Example: User Story 4

```bash
# Scheduler + duplicate logic can start in parallel
Task: "T052 [US4] Cron parse/next-run in src/lib/agentRunner/workflowScheduler.js"
Task: "T056 [US4] Duplicate workflow repo logic in src/lib/db/repos/agentWorkflowsRepo.js"

# UI actions in parallel after backend
Task: "T058 [US4] Schedule UI in src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js"
Task: "T059 [US4] Duplicate action UI in src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js"
```

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1 + Phase 2.
2. Complete Phase 3 (US1).
3. **Stop and validate** US1 via `tests/unit/agent-workflow-runner.test.js` and live manual run on `:20128`.
4. Demo/deploy MVP (reliable manual workflows).

### Incremental Delivery

1. Setup + Foundational → stable base.
2. US1 → reliable manual execution (MVP).
3. US2 → real trigger coverage + observability.
4. US3 → daily-ops controls/retention.
5. US4 → scheduling + reuse.
6. Each story adds value without breaking previous stories.

### Parallel Team Strategy

1. Team completes Phase 1-2 together.
2. After Foundational:
   - Dev A: US1 runner/API.
   - Dev B: US2 trigger wiring/events.
   - Dev C: US3/US4 UI+repo surfaces (after US1 contracts settle).
3. Rejoin for Phase 7 evidence (vitest/eslint/live smoke).

## Notes

- All tasks follow required checklist format (`- [ ] T### [P?] [US?] ... path`).
- `[US#]` labels appear only in user-story phases.
- No task relies on starting a new dev port; live checks must use existing `:20128`.
- Combo-fail trigger must be emitted once per final combo failure (not per attempt) and must remain fail-open.
