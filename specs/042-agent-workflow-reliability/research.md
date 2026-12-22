# Research: Agent Workflow Reliability

**Feature**: `specs/042-agent-workflow-reliability`  
**Date**: 2026-12-22  
**Purpose**: Resolve planning unknowns and lock implementation decisions before design/tasks.

## 1) Where workflow behavior lives today (codebase baseline)

- **Decision**: Extend existing workflow stack; do not create a parallel automation engine.
- **Rationale**: The feature already exists end-to-end in pieces:
  - DB schema: `agentWorkflows` + `agentWorkflowRuns` in `src/lib/db/schema.js`; migrations `010`-`013`.
  - Repo: `src/lib/db/repos/agentWorkflowsRepo.js` (CRUD, runs, mark interrupted).
  - Runner: `src/lib/agentRunner/workflowRunner.js` (sequential steps, model-agent/cli-agent child runs, poll, stop, boot recovery).
  - Trigger fanout/selector: `src/lib/agentRunner/automations.js`, `src/lib/agentRunner/workflowSelector.js`.
  - Chat integration: `src/sse/handlers/chat.js` -> `src/sse/services/chatWorkflow.js` (virtual `workflow/<name>` + background chat-message trigger).
  - APIs: `src/app/api/agent-workflows/*` (CRUD, manual run, list/get/delete/stop runs).
  - UI: `src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js`.
  - Delegation-alert trigger hook: `src/instrumentation.js` installs sink and fires `fireAgentAutomation("delegation-alert", ...)`.
- **Alternatives considered**:
  - New "workflow v2" subsystem: rejected (duplicates auth/storage/UI, migration risk, violates "extend existing").
  - Reuse agentAutomations only: rejected (workflows already have steps/runs and separate UI/API).

## 2) Trigger reality gaps (confirmed)

- **Decision**: Treat trigger coverage as a hardening task, not greenfield.
- **Findings**:
  - `chat-message`: wired (`chat.js` calls `triggerChatMessageWorkflows`); background/fail-open. Auto-select exists in `workflowSelector.js` but UI has no `autoSelect` toggle.
  - `webhook` / `task-done`: ingress exists at `POST /api/cli-agents/hooks/[trigger]` and manual test fire at `PUT /api/cli-agents/automations?trigger=...`; route is under `/api/*` protected by dashboard guard (not public). No internal emitters found.
  - `delegation-alert`: wired in `src/instrumentation.js`.
  - `combo-fail`: **partially/misplaced**. `open-sse/services/combo.js` fires `fireAgentAutomation("combo-fail", ...)` inside `doDrop()` (member-removal after fail streak), not once per final combo execution failure. Hook route also excludes `combo-fail`.
- **Rationale**: Spec/clarification requires `combo-fail` once per final combo failure after normal fallback handling, not per provider attempt.
- **Alternatives considered**:
  - Keep drop-based fire only: rejected (wrong semantics, noisy/missing).
  - Fire on every failed attempt: rejected (explicitly forbidden by spec).

## 3) Combo-fail final-failure emission point

- **Decision**: Emit `combo-fail` once in `open-sse/services/combo.js` when `handleComboChat` reaches final failure return (all models exhausted / no eligible model) and the client did not abort; do not emit for per-attempt failures, do not emit for request-scoped 4xx passthrough, do not emit for 499 client abort.
- **Rationale**: This is the only point that knows the combo execution ended in final failure after fallback handling. It also carries representative error/kind/attempt summary.
- **Payload (planned)**: `{ combo, triggerType:"combo-fail", status, kind, error, attempts:[{model,status,kind,error}], requestId/traceId when available }`.
- **Guard**: fire-and-forget (`.catch(() => {})`) so combo response path is unaffected.
- **Alternatives considered**:
  - Emit in API route wrapper: rejected (combo logic/attempt context lives in open-sse).
  - Emit in `doDrop()` only: rejected (fires on health-drop, not final request outcome; may fire zero or multiple times unrelated to request).

## 4) Duplicate-run / concurrency rule

- **Decision**: Per-workflow dedupe = skip when same workflow already active (`queued`/`running`), record `skipped-already-running`. Global cap = max 3 active workflow runs (configurable), excess manual/trigger runs rejected/skipped with `skipped-concurrency-limit`.
- **Rationale**: Matches clarification (safe default). Queue adds state/UX complexity and can amplify side effects; skip is deterministic and easy to observe.
- **Alternatives considered**:
  - FIFO queue: deferred (possible future; would need queue position/cancel semantics).
  - Unlimited parallel: rejected (cost/noise/side effects).

## 5) Timeout, retry, failure policy

- **Decision**: Add bounded timeouts and bounded retries in runner.
  - Defaults: step timeout 120s, workflow timeout 300s, max retries 2 (3 total attempts) for transient runtime/timeout failures only.
  - No retry for validation errors, permission/auth errors, disabled workflow/target, explicit stop/cancel, or request-shape/invalid-config failures.
  - `onFailure: "stop" | "continue"` remains per step (existing).
- **Rationale**: Current runner can hang on child polls and has no retry. Bounded limits satisfy FR-005/006/018 and keep behavior safe.
- **Alternatives considered**:
  - Infinite/very long waits: rejected (stuck runs).
  - Retry all failures: rejected (unsafe for permission/validation/side effects).

## 6) Output/retention bounds

- **Decision**: Cap stored step output/error/diff summary (default 32 KB each, truncated with marker) and cap run history (default keep latest 500 runs per workspace and/or 14 days; prune on write/scheduled cleanup). Keep full child logs only where existing child-run storage already keeps them.
- **Rationale**: FR-014/SC-005; prevents DB/UI bloat.
- **Alternatives considered**:
  - No cap: rejected (unbounded growth).
  - Store only status: rejected (not debuggable).

## 7) Trigger evaluation observability

- **Decision**: Add `agentWorkflowTriggerEvents` (or equivalent repo-managed table) to record every automatic trigger evaluation outcome and reason; expose recent events in API/UI.
- **Rationale**: FR-008/FR-015/SC-003 require operators to know why a run fired or was skipped without reading logs.
- **Alternatives considered**:
  - Logs only: rejected.
  - Overload run rows only: rejected (skipped/no-match events may not create runs).

## 8) Schedule design

- **Decision**: Add `schedule` support via workflow fields (`triggerType: "schedule"` + `scheduleCron`) with 5-field cron, server local time, stored `nextRunAt`, `lastScheduledAt`. Invalid cron rejected on save. Scheduler runs in-process (instrumentation/startup guard) every 30s; it fires due workflows once and advances `nextRunAt`; missed windows are not replay-bursted.
- **Rationale**: Matches clarification; no external cron dependency; works in existing Node server.
- **Alternatives considered**:
  - OS cron/external worker: rejected (deployment complexity).
  - Replay all missed windows: rejected (burst risk).

## 9) Auth / security

- **Decision**: Keep workflow APIs under existing protected dashboard/API auth. Webhook/task-done hook remains protected by same boundary; no public bypass. Manual trigger test uses same protected API. Local-only not required for workflow CRUD because it does not spawn arbitrary host shell directly except existing CLI-agent path which already has its own safety checks; existing local-only policy remains unchanged for cli-agents routes.
- **Rationale**: FR-015 clarification; preserves current security posture.
- **Alternatives considered**:
  - Separate webhook secret system: deferred (can be added later; current boundary is dashboard/API auth).

## 10) UI/ops additions

- **Decision**: Extend `AgentWorkflowsSection.js` with: `autoSelect` toggle for chat-message, scheduleCron input/validation feedback, timeout/retry fields (advanced), run filters (status/trigger/workflow), trigger-event/skip-reason panel, duplicate action, "Test trigger" action.
- **Rationale**: Surfaces already-planned backend behavior; required for SC-003/SC-006.
- **Alternatives considered**:
  - Backend-only: rejected (operators cannot observe/control).

## 11) Verification strategy

- **Decision**: Add targeted unit tests for runner (timeout/retry/dedupe/restart/output cap), trigger outcomes (chat/webhook/task-done/delegation-alert/combo-fail final failure), and schedule cron math; extend existing `chat-workflow-automation.test.js`. Run eslint on changed files. Live verify on running `:20128`.
- **Rationale**: Constitution V requires evidence; feature has high regression risk in request/chat/combo paths.
- **Alternatives considered**:
  - Manual only: rejected (insufficient for trigger matrix).

## Resolved NEEDS CLARIFICATION

All Technical Context unknowns resolved by decisions above (no remaining NEEDS CLARIFICATION).
