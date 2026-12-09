# Feature Specification: Multi-Step Agent Workflow Pipeline (Model Agents + CLI Agents)

**Feature Branch**: `020-agent-workflow-pipeline`

**Created**: 2026-12-09

**Status**: Draft

**Input**: User description: "làm mức 2, dùng speckit.specify để lên plan đầy đủ trước rồi tiến hành làm — nối phần cli-agents qua chung với model-agents để tạo thành 1 automation workflow pipeline nhiều bước hoàn chỉnh"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Create and Manage Multi-Step Workflows (Priority: P1)

As an operator on `/dashboard/cli-agents` (or `/dashboard/model-agents`), I want to define a reusable multi-step workflow composed of ordered `model-agent` and `cli-agent` steps (including `pi`, `claude`, `devin`, `goose`), so that a task can flow automatically from planning/analysis to local code execution and final review.

**Why this priority**: Without persistent workflow definitions with ordered steps, there is no pipeline to execute or trigger.

**Independent Test**: Create a 3-step workflow (`model-agent` -> `cli-agent` -> `model-agent`) via `POST /api/agent-workflows` or the UI modal, reload the page, and verify the workflow and its ordered steps persist, can be edited, toggled enabled/disabled, and deleted.

**Acceptance Scenarios**:

1. **Given** the operator opens the Workflows section on `/dashboard/cli-agents`, **When** they create a workflow with name, optional trigger (`manual`, `webhook`, `combo-fail`, `task-done`, `delegation-alert`), cooldown, and 2+ steps (`model-agent` or `cli-agent`), **Then** the workflow is persisted in SQLite and appears in the Workflows list.
2. **Given** an existing workflow, **When** the operator edits step prompts, models, agents, delegation bounds, or reorders/removes steps, **Then** the updated definition is saved and used on the next run.
3. **Given** an existing workflow, **When** the operator toggles `enabled` off or deletes it, **Then** automatic triggers skip it (when disabled) or remove it cleanly (when deleted).

---

### User Story 2 - Execute Workflow Pipeline with Context Passing (Priority: P1)

As an operator, I want to run a workflow manually (with an optional initial input) or via an inbound trigger, so that each step runs sequentially, receives the previous step's output and workspace diff as template variables, and records its own linked `modelAgentRunId` or `cliAgentRunId`.

**Why this priority**: Sequential orchestration with context passing (`{input}`, `{prevOutput}`, `{prevDiff}`, `{stepOutputs}`) is the core value of Level 2.

**Independent Test**: Run a workflow containing a `model-agent` step followed by a `cli-agent` step (`pi` or `claude`) and a final `model-agent` review step; verify step 1 runs to completion, step 2 receives `{prevOutput}` from step 1, step 3 receives `{prevOutput}` (and `{prevDiff}` if in a git workspace) from step 2, and the workflow run finishes with `succeeded`.

**Acceptance Scenarios**:

1. **Given** a 2-step workflow (`model-agent` -> `cli-agent`), **When** the operator clicks **Run** (or calls `POST /api/agent-workflows/:id/run`), **Then** a `workflowRun` is created in `running` status, step 1 executes via `startModelAgentRun`, waits for terminal status, and passes its output as `{prevOutput}` to step 2.
2. **Given** a `cli-agent` step with Bounded Delegation settings (`delegationLevel`, `inScope`, `outOfScope`, `constraints`) and a `cwd`, **When** the step executes, **Then** it enforces the delegation contract via `startAgentRun` and captures any git diff summary into `{prevDiff}` for downstream steps.
3. **Given** a step fails, times out, or is stopped, **When** `onFailure` is `stop` (default), **Then** the workflow run transitions to `failed` (or `stopped`) without executing subsequent steps; if `continue`, the next step runs with `{prevError}` populated.
4. **Given** an active `workflowRun`, **When** the operator clicks **Stop**, **Then** the currently active child `modelAgentRun` or `cliAgentRun` is aborted/stopped and the workflow run transitions to `stopped`.

---

### User Story 3 - Trigger Workflows Automatically from Events & Inspect Step History (Priority: P2)

As an operator, I want workflows to be triggerable by `webhook`, `task-done`, `combo-fail`, or `delegation-alert` events (respecting cooldown), and I want to inspect each workflow run's step-by-step timeline, outputs, and linked child runs from the dashboard.

**Why this priority**: Connects the pipeline to live router events and gives full observability across both `model-agents` and `cli-agents`.

**Independent Test**: Configure a workflow with `triggerType: "webhook"`, fire `POST /api/cli-agents/hooks/webhook`, verify a `workflowRun` is spawned (respecting `cooldownSeconds`), and open the workflow run detail modal to inspect each step's status, output, and linked run IDs.

**Acceptance Scenarios**:

1. **Given** an enabled workflow with `triggerType: "webhook"` (or `task-done`, `combo-fail`, `delegation-alert`), **When** `fireAgentAutomation(trigger, payload)` runs, **Then** matching enabled workflows outside their cooldown window start a `workflowRun` with payload variables available as `{input}` and `{payload.<key>}`.
2. **Given** a `workflowRun` in the Runs table, **When** the operator opens its detail modal, **Then** they see each step's status, duration, linked `modelAgentRunId` / `cliAgentRunId`, error (if any), and output preview.

---

### Edge Cases

- What happens if a workflow has 0 steps or an invalid step type? Validation rejects creation/update with HTTP 400.
- What happens if the server restarts while a `workflowRun` is `running`? On boot/recovery, stale `running` workflow runs are marked `interrupted` so the UI never hangs indefinitely.
- What happens if a `cli-agent` step runs in a non-git directory? `{prevDiff}` resolves to `""` cleanly without failing the workflow.
- What happens if a trigger fires while the workflow is still within `cooldownSeconds`? The trigger records `reason: "cooldown"` and does not spawn a duplicate run.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST persist workflow definitions (`agentWorkflows`) with `id`, `name`, `description`, `triggerType` (`manual | webhook | combo-fail | task-done | delegation-alert`), `enabled`, `cooldownSeconds`, `stepsJson` (ordered array of step configs), `lastFiredAt`, `createdAt`, `updatedAt`.
- **FR-002**: System MUST support two step types in `stepsJson`:
  - `model-agent`: `{ id, name, type: "model-agent", model, system?, prompt, onFailure?: "stop" | "continue" }`
  - `cli-agent`: `{ id, name, type: "cli-agent", agent, cwd?, prompt, delegationLevel?, inScope?, outOfScope?, constraints?, autoInterruptOnViolation?, onFailure?: "stop" | "continue" }`
- **FR-003**: System MUST persist workflow executions (`agentWorkflowRuns`) with `id`, `workflowId`, `workflowName`, `triggerType`, `status` (`queued | running | succeeded | failed | stopped | interrupted`), `currentStepIndex`, `inputJson`, `stepResultsJson`, `error`, `startedAt`, `endedAt`, `createdAt`.
- **FR-004**: Workflow execution engine MUST resolve template placeholders `{input}`, `{prevOutput}`, `{prevDiff}`, `{prevError}`, `{prevStatus}`, `{step.<index>.output}`, and payload keys (`{combo}`, `{model}`, `{err}`, `{streak}`, `{taskId}`, `{summary}`, etc.) before dispatching each step.
- **FR-005**: Workflow execution engine MUST execute steps sequentially using existing `startModelAgentRun` (`src/lib/modelAgent/runner.js`) and `startAgentRun` (`src/lib/agentRunner/runner.js`), polling/awaiting completion and linking each step's `childRunId`.
- **FR-006**: `fireAgentAutomation(triggerType, payload)` MUST also evaluate enabled `agentWorkflows` matching `triggerType` (respecting `cooldownSeconds`), in addition to existing single-step `agentAutomations`.
- **FR-007**: System MUST expose REST endpoints under `/api/agent-workflows` (`GET`, `POST`, `PATCH`, `DELETE`), `/api/agent-workflows/[id]/run` (`POST`), `/api/agent-workflows/runs` (`GET`), and `/api/agent-workflows/runs/[runId]` (`GET`, `DELETE`) plus `/api/agent-workflows/runs/[runId]/stop` (`POST`).
- **FR-008**: Dashboard `/dashboard/cli-agents` MUST include a **Workflows (Model + CLI Pipeline)** section to create/edit/run/toggle/delete workflows and inspect `Workflow Runs` step-by-step, and `/dashboard/model-agents` MUST link/navigate cleanly or allow viewing workflow runs.

### Key Entities

- **AgentWorkflow**: Reusable multi-step pipeline definition stored in `agentWorkflows` SQLite table.
- **AgentWorkflowRun**: Single execution instance of a workflow stored in `agentWorkflowRuns` SQLite table, tracking per-step status, child run IDs, and outputs.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Operators can create, run, monitor, and stop a multi-step `model-agent` → `cli-agent` (`pi`/`claude`/`devin`/`goose`) → `model-agent` workflow end-to-end from `/dashboard/cli-agents`.
- **SC-002**: Template context (`{prevOutput}`, `{prevDiff}`, `{input}`) passes accurately between steps without manual copy-paste.
- **SC-003**: All existing `agent-runner` and `agent-automations` unit tests continue to pass, plus new unit tests covering workflow repo CRUD, template interpolation, sequential execution, failure handling, and stop/cancel.
