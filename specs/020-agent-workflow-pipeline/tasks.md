# Tasks: Multi-Step Agent Workflow Pipeline

**Input**: Design documents from `/specs/020-agent-workflow-pipeline/`

## Phase 1: Database & Repository
- [ ] T001 Add `agentWorkflows` and `agentWorkflowRuns` tables to `src/lib/db/schema.js`
- [ ] T002 Create migration `src/lib/db/migrations/010-agent-workflows.js` and register in `src/lib/db/migrations/index.js`
- [ ] T003 Create `src/lib/db/repos/agentWorkflowsRepo.js` with workflow CRUD, workflow run CRUD, and boot recovery helper

## Phase 2: Workflow Execution Engine & Trigger Bridge
- [ ] T004 Create `src/lib/agentRunner/workflowRunner.js` (sequential execution of `model-agent` and `cli-agent` steps, template interpolation `{input}`, `{prevOutput}`, `{prevDiff}`, `{prevError}`, `{step.<n>.output}`, `onFailure` handling, and `stopWorkflowRun`)
- [ ] T005 Update `src/lib/agentRunner/automations.js` so `fireAgentAutomation` also triggers matching enabled `agentWorkflows` (respecting `cooldownSeconds`)

## Phase 3: API Endpoints
- [ ] T006 [P] Create `src/app/api/agent-workflows/route.js` (`GET`, `POST`, `PATCH`, `DELETE`)
- [ ] T007 [P] Create `src/app/api/agent-workflows/[id]/run/route.js` (`POST`)
- [ ] T008 [P] Create `src/app/api/agent-workflows/runs/route.js` (`GET`)
- [ ] T009 [P] Create `src/app/api/agent-workflows/runs/[runId]/route.js` (`GET`, `DELETE`) and `src/app/api/agent-workflows/runs/[runId]/stop/route.js` (`POST`)

## Phase 4: Dashboard UI
- [ ] T010 Update `src/app/(dashboard)/dashboard/cli-agents/CLIAgentsClient.js` to add **Workflows (Model + CLI Pipeline)** card, multi-step workflow builder modal (supporting `model-agent` and `cli-agent` including `pi`), manual Run modal/action, **Workflow Runs** table, and step-by-step run detail modal with Stop/Delete
- [ ] T011 Update `src/app/(dashboard)/dashboard/model-agents/UnifiedAgentsClient.js` with a quick navigation button to `/dashboard/cli-agents` workflows

## Phase 5: Verification
- [ ] T012 Create `tests/unit/agent-workflows.test.js` covering repo CRUD, template interpolation, sequential `model-agent` -> `cli-agent` execution, `onFailure`, and `stopWorkflowRun`
- [ ] T013 Run `pnpm --dir tests exec vitest run unit/agent-workflows.test.js unit/agent-runner.test.js unit/agent-automations.test.js`
