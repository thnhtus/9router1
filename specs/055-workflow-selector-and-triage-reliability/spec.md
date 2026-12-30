# Feature Specification: Workflow Selector & Triage Reliability

**Feature Branch**: `055-workflow-selector-and-triage-reliability`

**Created**: 2026-12-30

**Status**: Draft

**Input**: User description: "Deep scan fixes for Agent Workflows: (1) auto-select chat workflows (`code-review`, `debug-error`, `research-topic`) have had 0 runs since 2026-12-17 due to missing fallback combo `free-tier-rouding`, silent error swallowing in `workflowSelector.js`, wrong fallback port, and CLI-agent workspace lock/4000-char goal failures; (2) `combo-fail-triage` has ~36% timeout rate due to orphaned child `modelAgentRuns` on step timeout + aggressive retries against the 51-model `worker` combo, and stuck `lastRunStatus='running'` metadata in `agentWorkflows`."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Reliable Auto-Select Chat Workflow Routing & Error Visibility (Priority: P1)

When a user sends a normal chat message and one or more `chat-message` workflows have `autoSelect: true` and `enabled: true`, the workflow selector MUST call an existing, configured model/combo on the active server port. When selection fails due to HTTP errors, missing model, timeout, or invalid JSON, the system MUST record the real failure outcome and reason in `agentWorkflowTriggerEvents` instead of silently reporting `skipped-no-match`.

**Why this priority**: Currently auto-select is 100% dead (`8,810` consecutive `skipped-no-match` events from 2026-12-22 to 2026-12-30, `0` fired since 2026-12-17) because `FALLBACK_MODEL = "free-tier-rouding"` no longer exists in `combos`, and `askModel()` swallows all errors.

**Independent Test**: Unit-test `workflowSelector.js` with mocked `fetch` returning (a) 404 model-not-found, (b) timeout/AbortError, (c) malformed JSON, (d) valid `{"index": 1}`. Verify (a)-(c) emit `failed` outcome with diagnostic reason (never `skipped-no-match`), and (d) fires the selected workflow.

**Acceptance Scenarios**:

1. **Given** `CHAT_WORKFLOW_SELECTOR_MODEL` is unset and combo `free-tier-rouding` does not exist, **When** `selectorModel()` resolves the model, **Then** it falls back to a valid default combo (e.g. `worker`) or a configured existing combo rather than the removed `free-tier-rouding`.
2. **Given** `askModel()` receives a non-2xx HTTP response (e.g., 404/500/503) or network/timeout error, **When** `fireAutoSelectWorkflow()` records the trigger event, **Then** `outcome` is `failed` and `reason` includes the HTTP status or error type (e.g., `selector-http-404`, `selector-timeout`, `selector-parse-error`).
3. **Given** the LLM selector responds `{"index": 0}` with HTTP 200, **When** `fireAutoSelectWorkflow()` records the trigger event, **Then** `outcome` is `skipped-no-match`.
4. **Given** the server is running on `PORT=20128` or without `process.env.PORT`, **When** `selfBaseUrl()` builds the loopback URL, **Then** it respects `PORT`, `UPDATER_APP_PORT`, and does not silently hit an unbound port without surfacing connection failure in the event reason.
5. **Given** a chat message exceeds 4000 characters and an auto-select `cli-agent` workflow with a delegation contract is triggered, **When** `executeStepOnce()` builds `delegationContract.goal`, **Then** the goal is safely truncated to `<= 4000` characters so `contract.js` does not reject the run.

---

### User Story 2 - Timeout Cancellation for Orphaned Child Runs in `workflowRunner` (Priority: P1)

When a workflow step exceeds `stepDeadlineMs` or the overall run exceeds `runDeadline`, the workflow runner MUST immediately abort/stop the active child run (`model-agent` or `cli-agent`) before retrying or finalizing the run, preventing overlapping zombie child runs from exhausting upstream combos and extending run durations past `maxRunTimeoutMs`.

**Why this priority**: In `combo-fail-triage`, `29/80` runs timed out (~36%), `22/29` burned all 3 attempts, and runs reached `537s–624s` (exceeding `maxRunTimeoutMs: 300s`) because `waitForModelRun()` returned `{ __timeout: true }` without calling `stopModelAgentRun(child.id)`. The `180s` child timeout continued running concurrently with attempts 2 and 3.

**Independent Test**: Unit-test `workflowRunner.js` with a fake `model-agent` and `cli-agent` run that stays `running` past `stepTimeoutMs`. Verify `stopModelAgentRun(child.id)` / `stopAgentRun(child.id)` is invoked once per timed-out attempt before the next retry starts.

**Acceptance Scenarios**:

1. **Given** a `model-agent` step hits `stepDeadlineMs`, **When** `waitForModelRun()` returns `{ __timeout: true }`, **Then** `executeStepOnce()` calls `deps.stopModelAgentRun(child.id)` (best-effort, swallowing stop errors) before returning `TIMED_OUT`.
2. **Given** a `cli-agent` step hits `stepDeadlineMs`, **When** `waitForCliRun()` returns `{ __timeout: true }`, **Then** `executeStepOnce()` calls `deps.stopAgentRun(childRun.id)` (best-effort, swallowing stop errors) before returning `TIMED_OUT`.
3. **Given** `combo-fail-triage` is triggered for a combo failure, **When** its default retry/timeout settings are applied, **Then** `maxRetries` is set to `0` (single attempt across the 51-model `worker` combo, preventing retry storms on already-degraded providers) and run duration respects `maxRunTimeoutMs`.
4. **Given** a `cli-agent` workflow fails with `Workspace already has an active mutating run`, **When** `workflowRunner` classifies the error, **Then** it treats it as non-retryable (or does not immediately retry within 1s) so it fails cleanly without wasting retry attempts.

---

### User Story 3 - Consistent `lastRunStatus` / `lastFiredAt` Metadata & Stale State Recovery (Priority: P2)

Workflow metadata in `agentWorkflows` (`lastRunStatus`, `lastFiredAt`) MUST never remain stuck at `'running'` or `'queued'` when no active run exists in `agentWorkflowRuns`, and `fireAgentAutomation()` MUST only stamp `lastFiredAt` / `lastRunStatus` consistently with the created run.

**Why this priority**: Currently `combo-fail-triage` shows `lastRunStatus = 'running'` and `lastFiredAt = '2026-12-30T03:18:09.285Z'` while `agentWorkflowRuns` has zero active runs and no run created on `2026-12-30`.

**Independent Test**: Unit-test boot recovery and `fireAgentAutomation()` when `startWorkflowRun()` throws or returns `skipped`. Verify `lastRunStatus` is never left as `'running'` and `lastFiredAt` is only updated after a run is accepted/created (or reconciled cleanly on boot).

**Acceptance Scenarios**:

1. **Given** boot recovery runs (`markInterruptedWorkflowRuns()`), **When** any row in `agentWorkflows` has `lastRunStatus IN ('queued', 'running')` with no matching active row in `agentWorkflowRuns`, **Then** its `lastRunStatus` is reconciled to the latest run's status (or `'interrupted'` if none).
2. **Given** `fireAgentAutomation()` triggers a workflow and `startWorkflowRun()` throws before creating a run, **When** the error is caught, **Then** `lastRunStatus` is set to `'failed'` (or left unchanged) and `lastFiredAt` is not prematurely stamped ahead of run creation.
3. **Given** the live DB has `combo-fail-triage` stuck at `lastRunStatus = 'running'`, **When** the reconciliation runs (startup or maintenance helper), **Then** `combo-fail-triage.lastRunStatus` updates to match its latest actual run (`'succeeded'`).

---

### User Story 4 - Reduce `skipped-disabled` Event Noise (Priority: P3)

Disabled workflows (`enabled: 0`) MUST NOT generate unbounded `skipped-disabled` trigger events on every chat message (`auto-review` and `quick-fix` produced `2,039` rows in 24h).

**Why this priority**: Keeps `agentWorkflowTriggerEvents` compact (`27,987` rows currently) so real selector errors and fired events remain easy to inspect in the UI.

**Independent Test**: Unit-test `fireAgentAutomation("chat-message", ...)` with a disabled workflow. Verify it still returns `{ fired: false, outcome: "skipped-disabled" }` in the return array while skipping DB event insertion by default (or throttling).

**Acceptance Scenarios**:

1. **Given** a `chat-message` workflow has `enabled = false`, **When** a normal chat message triggers `fireAgentAutomation("chat-message", ...)`, **Then** the workflow is skipped without inserting a `skipped-disabled` row into `agentWorkflowTriggerEvents`.
2. **Given** an explicit `trigger-test` or non-chat trigger evaluates a disabled workflow, **When** desired for diagnostics, **Then** the caller can still see the `skipped-disabled` result in the API response.

---

### Edge Cases

- What happens if `stopModelAgentRun()` / `stopAgentRun()` throws or the child run already exited between timeout check and stop call? → Swallow stop errors safely (fail-open) and still finalize the step as `timed_out`.
- What happens if `CHAT_WORKFLOW_SELECTOR_MODEL` is set to a custom model that does not exist? → Return explicit `failed` outcome with `selector-http-404` / error message, never crash the user's chat request.
- What happens if `workflowSelector.js` is called when only 1 auto-select workflow is eligible (not cooling down)? → Existing fast-path returns `pool[0]` without calling the LLM.
- What happens if `renderedPrompt` for a `cli-agent` step with delegation contract is > 4000 chars? → Truncate `delegationContract.goal` to 4000 chars while keeping the full `payload.prompt` within `agents.js` prompt cap.
- What happens if `combo-fail-triage` fires during a `worker` outage? → Cooldown (120s) + `skip-when-active` + capped `maxRetries` + child cancellation on timeout ensure at most 1 active child run per workflow at any moment.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: `workflowSelector.js` MUST replace the missing hardcoded fallback `"free-tier-rouding"` with `"worker"` (or first configured fallback env `CHAT_WORKFLOW_SELECTOR_MODEL`).
- **FR-002**: `askModel()` in `workflowSelector.js` MUST distinguish between an intentional no-match (`{"index": 0}` on HTTP 200) and a selector failure (non-2xx HTTP, abort/timeout, network error, JSON parse failure), returning structured metadata `{ workflow, outcome, reason }`. `fireAutoSelectWorkflow()` MUST support both `deps.selectWorkflowForText` and legacy `deps.pickWorkflowForText` when injected.
- **FR-003**: `fireAutoSelectWorkflow()` MUST record `WORKFLOW_TRIGGER_OUTCOMES.FAILED` with the real diagnostic `reason` when `askModel()` fails, and `SKIPPED_NO_MATCH` only when the selector succeeded and returned index `0`.
- **FR-004**: `executeStepOnce()` in `workflowRunner.js` MUST call `deps.stopModelAgentRun(child.id)` when `waitForModelRun()` returns `{ __timeout: true }`, and MUST call `deps.stopAgentRun(childRun.id)` when `waitForCliRun()` returns `{ __timeout: true }`.
- **FR-005**: `executeStepOnce()` in `workflowRunner.js` MUST cap `delegationContract.goal` to `4000` characters (matching `src/lib/agentRunner/contract.js`) so long chat inputs do not cause contract validation failures.
- **FR-006**: `isNonRetryableWorkflowError()` in `workflowConfig.js` MUST classify `"already has an active mutating run"` as non-retryable so workspace lock collisions fail fast without burning retries.
- **FR-007**: `markInterruptedWorkflowRuns()` MUST invoke a companion `reconcileStaleWorkflowRunMeta()` helper across **all** storage branches (Postgres, Supabase, and SQLite) so stale `agentWorkflows.lastRunStatus` rows stuck in `'queued'` or `'running'` are always repaired when no active row exists in `agentWorkflowRuns`.
- **FR-008**: `fireAgentAutomation()` in `automations.js` and `fireAutoSelectWorkflow()` in `workflowSelector.js` MUST perform a single `setWorkflowRunMeta(wf.id, { lastRunStatus, lastFiredAt })` call only after `startWorkflowRun()` succeeds (removing the redundant `setWorkflowLastFiredAt()` write before/after), and MUST NOT persist `lastRunStatus = 'running'` when no run was created.
- **FR-009**: `fireAgentAutomation()` MUST avoid persisting high-volume `skipped-disabled` rows for passive `chat-message` triggers while preserving the in-memory return entry.
- **FR-010**: Operational config update: set `combo-fail-triage` `maxRetries` to `0` (since the `worker` combo already fails over internally across 51 models) and reconcile its stuck `lastRunStatus` from `'running'` to `'succeeded'` in the live DB.

### Key Entities

- **`agentWorkflows`**: Workflow definition table; fields impacted: `lastRunStatus`, `lastFiredAt`, `maxRetries`.
- **`agentWorkflowRuns`**: Execution history for workflow runs; linked to child `modelAgentRuns` / `agentRuns` via `stepResultsJson[].childRunId`.
- **`agentWorkflowTriggerEvents`**: Audit log for trigger evaluations; fields impacted: `outcome`, `reason`.
- **`combos`**: Provider combo definitions (`brain`, `worker`, ...); `free-tier-rouding` is no longer present.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: `0` selector failures (HTTP 4xx/5xx, timeout, JSON parse error) are mislogged as `skipped-no-match` in `agentWorkflowTriggerEvents`.
- **SC-002**: Auto-select chat routing successfully calls an existing combo (`worker` by default) and passes unit tests covering 200 match, 200 no-match, 404, timeout, and malformed JSON.
- **SC-003**: `100%` of timed-out `model-agent` and `cli-agent` workflow steps invoke child cancellation (`stopModelAgentRun` / `stopAgentRun`) before retrying or finalizing.
- **SC-004**: `0` workflow rows remain stuck with `lastRunStatus IN ('queued', 'running')` when `agentWorkflowRuns` has no active rows after boot recovery.
- **SC-005**: `skipped-disabled` DB writes drop to `0` for passive `chat-message` triggers on disabled workflows.
- **SC-006**: Existing workflow unit tests (`agent-workflows`, `agent-workflow-runner`, `agent-workflow-schedule`, `agent-workflow-triggers`, `chat-workflow-automation`) continue to pass, plus new regression tests pass.

## Assumptions

- `worker` is an existing combo in `~/.9router-dev/db/data.sqlite` (verified during scan: 51 models) and is the appropriate fallback when `CHAT_WORKFLOW_SELECTOR_MODEL` is unset.
- Modifying the standalone production DB (`~/.9router-dev/db/data.sqlite`) for `combo-fail-triage` (`lastRunStatus` / `maxRetries`) should be done cleanly via repo helper/script or explicit approval during implementation — not silently during spec drafting.
- `agent-workflow-triggers.test.js` and `agent-workflow-runner.test.js` currently persist test rows via the default DB path (`~/.9router/db/data.sqlite`) and clean them up in `afterEach`; full DB path isolation is a separate follow-up. New unit tests for pure helpers and `fireAutoSelectWorkflow` / `fireAgentAutomation` will inject mocked `deps` wherever the function supports DI, while `startWorkflowRun` tests reuse the existing `mkWorkflow` + `afterEach` cleanup pattern.
