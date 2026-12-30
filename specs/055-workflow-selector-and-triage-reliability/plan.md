# Implementation Plan: Workflow Selector & Triage Reliability

**Branch**: `055-workflow-selector-and-triage-reliability` | **Date**: 2026-12-30 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/055-workflow-selector-and-triage-reliability/spec.md)

**Input**: Feature specification from `/specs/055-workflow-selector-and-triage-reliability/spec.md`

## Summary

Fix the two failing Agent Workflow paths identified in the deep scan:
1. **Auto-select chat workflows**: replace removed fallback combo `"free-tier-rouding"` with `"worker"`, return structured failure reasons from `askModel()` so HTTP/timeout/parse errors are logged as `failed` instead of `skipped-no-match`, truncate `delegationContract.goal` to 4000 chars, and stop spamming `skipped-disabled` DB events for passive `chat-message` triggers.
2. **`combo-fail-triage` & runner reliability**: cancel orphaned child `model-agent` / `cli-agent` runs immediately when a step times out, classify workspace mutating-run lock errors as non-retryable, stamp `lastFiredAt` only after `startWorkflowRun()` succeeds, reconcile stale `agentWorkflows.lastRunStatus` rows on boot recovery, and lower `combo-fail-triage.maxRetries`.

## Technical Context

**Language/Version**: JavaScript (ESM), Node.js v22.23.1

**Primary Dependencies**: Next.js 16.4.6 (standalone), `better-sqlite3`, Vitest 5.1.2

**Storage**: SQLite (`agentWorkflows`, `agentWorkflowRuns`, `agentWorkflowTriggerEvents`, `modelAgentRuns`, `agentRuns`, `combos`)

**Testing**: `npx vitest run tests/unit/agent-workflow*.test.js tests/unit/chat-workflow-automation.test.js`

**Target Platform**: Local macOS server (`next-server` standalone on `127.0.0.1:20128`, `DATA_DIR=$HOME/.9router-dev`)

**Project Type**: Full-stack Next.js web application & API proxy

**Performance Goals**: Selector call bounded by `SELECT_TIMEOUT_MS = 6000ms`; zero overlapping zombie child runs per workflow attempt.

**Constraints**: Must never break or slow down the main chat request path (fail-open); do not open a new server port while `20128` is running.

**Scale/Scope**: Targeted reliability fix touching 4 source files + unit tests + 1 optional live-DB metadata reconciliation.

## Constitution Check

- Minimal, targeted changes to existing modules (`workflowSelector.js`, `workflowRunner.js`, `workflowConfig.js`, `automations.js`, `agentWorkflowsRepo.js`).
- No new dependencies, no schema migrations required (all columns already exist).
- Fail-open semantics preserved on chat request path.
- Existing tests remain backwards compatible; new regression tests verify every FR.

## Project Structure

### Documentation (this feature)

```text
specs/055-workflow-selector-and-triage-reliability/
├── spec.md              # Feature specification
├── plan.md              # This file
└── tasks.md             # Implementation task list
```

### Source Code (files modified by this feature)

```text
src/lib/agentRunner/
├── workflowSelector.js      # US1: fallback model, structured askModel result, error logging
├── workflowRunner.js        # US2: cancel child on timeout, cap delegationContract.goal to 4000
├── workflowConfig.js        # US2: classify workspace lock error as non-retryable
└── automations.js           # US3/US4: stamp lastFiredAt after start, skip DB log for passive chat skipped-disabled

src/lib/db/repos/
└── agentWorkflowsRepo.js    # US3: reconcile stale lastRunStatus in markInterruptedWorkflowRuns()

tests/unit/
├── agent-workflow-runner.test.js     # US2: verify stopModelAgentRun/stopAgentRun on timeout & goal cap
└── agent-workflow-triggers.test.js   # US1/US3/US4: verify selector errors, lastFiredAt ordering, skipped-disabled suppression
```

**Structure Decision**: Single repository layout; edits are strictly scoped to existing `src/lib/agentRunner/`, `src/lib/db/repos/`, and `tests/unit/` files.

## Design Details

### 1. `workflowSelector.js` (US1)
- Change `FALLBACK_MODEL` from `"free-tier-rouding"` to `"worker"`.
- Update `askModel(text, candidates, model)` to return:
  - `{ workflow: candidates[idx - 1], outcome: null, reason: null }` on valid match
  - `{ workflow: null, outcome: WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_NO_MATCH, reason: "Selector returned index 0" }` on HTTP 200 valid JSON with `index: 0`
  - `{ workflow: null, outcome: WORKFLOW_TRIGGER_OUTCOMES.FAILED, reason: "selector-http-<status>" | "selector-timeout" | "selector-parse-error" | "selector-error:<msg>" }` on failure
- Keep `pickWorkflowForText()` backwards-compatible (returns `workflow | null`), and expose `selectWorkflowForText()` for `fireAutoSelectWorkflow()` to preserve `{ workflow, outcome, reason }`. In `fireAutoSelectWorkflow()`, prefer `d.selectWorkflowForText`, fall back to wrapping `d.pickWorkflowForText` if injected, else call `selectWorkflowForText`.
- Note on `selfBaseUrl()`: keep `PORT || UPDATER_APP_PORT || 20127` precedence (the standalone server runs with `PORT=20128`), and ensure any connection error (e.g. `ECONNREFUSED`) surfaces explicitly as `selector-error:<msg>` instead of `skipped-no-match`.
- In `fireAutoSelectWorkflow()`, collapse the redundant `stamp(wf.id, ...)` + `setWorkflowRunMeta(...)` calls into a single `setWorkflowRunMeta(wf.id, { lastRunStatus: run?.status || "queued", lastFiredAt: new Date().toISOString() })` after `startWorkflowRun()` succeeds, and remove the now-unused `setWorkflowLastFiredAt` import.

### 2. `workflowRunner.js` (US2)
- In `executeStepOnce()` for `model-agent`:
  ```js
  if (finalChild?.__timeout) {
    await deps.stopModelAgentRun?.(child.id).catch(() => {});
    return { status: WORKFLOW_STEP_STATUSES.TIMED_OUT, error: "Step timed out" };
  }
  ```
- In `executeStepOnce()` for `cli-agent`:
  ```js
  if (finalChild?.__timeout) {
    await deps.stopAgentRun?.(childRun.id).catch(() => {});
    return { status: WORKFLOW_STEP_STATUSES.TIMED_OUT, error: "Step timed out" };
  }
  ```
- Truncate `delegationContract.goal` using `String(renderedPrompt || "").slice(0, 4000)` before calling `deps.startAgentRun(payload)`.

### 3. `workflowConfig.js` (US2)
- Add `"already has an active mutating run"` to `isNonRetryableWorkflowError()`.

### 4. `automations.js` (US3 & US4)
- In `fireAgentAutomation()`:
  - Remove the premature `await _setWorkflowLastFiredAt(wf.id, ...)` call before `_startWorkflowRun(...)` and clean up the unused `setWorkflowLastFiredAt` import / `_setWorkflowLastFiredAt` binding.
  - After `const wfRun = await _startWorkflowRun(...)` succeeds, perform a single `await _setWorkflowRunMeta(wf.id, { lastRunStatus: wfRun?.status || "queued", lastFiredAt: new Date().toISOString() })` call (eliminating the double write to `agentWorkflows`).
  - On throw, record the `FAILED` trigger event without marking the workflow `running` or stamping `lastFiredAt`.
  - When `!wf.enabled` and `triggerType === "chat-message"`, return the in-memory `skipped-disabled` result entry without writing a row to `agentWorkflowTriggerEvents`.

### 5. `agentWorkflowsRepo.js` (US3)
- Add a `reconcileStaleWorkflowRunMeta()` helper (wrapped in `try/catch`, fail-open) that scans `agentWorkflows` (always stored on SQLite) for rows with `lastRunStatus IN ('queued', 'running')`. For each such row, check `hasActiveWorkflowRun(id)` (which respects the active runs backend: Postgres, Supabase, or SQLite). If false, fetch the latest run via `listWorkflowRuns(1, { workflowId: id })` and update `lastRunStatus` to `latest?.status || 'interrupted'`.
- Invoke `reconcileStaleWorkflowRunMeta()` from `markInterruptedWorkflowRuns()` in a way that executes after **every** storage branch (Postgres, Supabase, and SQLite) — do **not** let the remote branches `return;` early and bypass reconciliation.

### 6. Live Server & DB Reconciliation (US2 & US3)
- After code changes, reconcile `combo-fail-triage` in `~/.9router-dev/db/data.sqlite` (reset stuck `lastRunStatus = 'running'` -> `'succeeded'`, set `maxRetries = 0`) and rebuild/restart standalone server on port `20128` only when approved by user.

### 7. Test Isolation Note (US1–US4)
- Pure/DI tests (`T002`, `T012`, `T015`) MUST inject mocked `deps` so they do not touch `~/.9router/db/data.sqlite`.
- Runner tests (`T006`–`T008`) use the existing `mkWorkflow` + `afterEach` cleanup pattern in `agent-workflow-runner.test.js` because `startWorkflowRun()` does not accept a repo DI parameter.

## Complexity Tracking

No constitution violations; zero new abstractions or external dependencies introduced.
