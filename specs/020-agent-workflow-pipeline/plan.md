# Implementation Plan: Multi-Step Agent Workflow Pipeline

**Branch**: `020-agent-workflow-pipeline` | **Date**: 2026-12-09 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/020-agent-workflow-pipeline/spec.md)

**Input**: Feature specification from `/specs/020-agent-workflow-pipeline/spec.md`

## Summary

Connect `model-agents` and `cli-agents` (including newly added `pi`) into a unified, multi-step **Agent Workflow Pipeline**. Operators define ordered pipelines (`model-agent` steps and `cli-agent` steps with optional Bounded Delegation) in SQLite, run them manually or via existing automation triggers (`webhook`, `task-done`, `combo-fail`, `delegation-alert`), pass `{prevOutput}` / `{prevDiff}` / `{input}` across steps, and inspect/stop runs from `/dashboard/cli-agents`.

## Technical Context

**Language/Version**: JavaScript (ESM, Node.js, Next.js App Router)
**Primary Dependencies**: Next.js, React, `better-sqlite3`, existing `@/lib/modelAgent/runner.js` and `@/lib/agentRunner/runner.js`
**Storage**: SQLite via `src/lib/db/driver.js` + `src/lib/db/schema.js` + migration `010-agent-workflows.js`
**Testing**: Vitest (`pnpm --dir tests exec vitest run ...`)
**Target Platform**: Local macOS/Linux Next.js server + Dashboard UI
**Constraints**: Reuse existing `startModelAgentRun` and `startAgentRun` runners; preserve backward compatibility with existing single-step `agentAutomations`.

## Constitution Check

- Reuses existing DB adapter, migration pattern, `Card`/`Button`/`Input`/`Badge`/`Toggle`/`Modal` UI components, and existing agent runners.
- No arbitrary shell execution: `cli-agent` steps still go through `startAgentRun` allowlist (`claude`, `devin`, `goose`, `pi`).
- Non-breaking: existing `agentAutomations` continue to work alongside `agentWorkflows`.

## Project Structure

### Documentation (this feature)

```text
specs/020-agent-workflow-pipeline/
├── spec.md
├── plan.md
├── data-model.md
└── tasks.md
```

### Source Code (repository root)

```text
src/
├── lib/
│   ├── db/
│   │   ├── schema.js                          # Add agentWorkflows & agentWorkflowRuns tables
│   │   ├── migrations/
│   │   │   ├── 010-agent-workflows.js         # Migration creating tables/indexes
│   │   │   └── index.js                       # Register m010
│   │   └── repos/
│   │       └── agentWorkflowsRepo.js          # CRUD for workflows + workflow runs
│   └── agentRunner/
│       ├── automations.js                     # Also fire matching agentWorkflows on triggers
│       └── workflowRunner.js                  # Sequential pipeline engine + interpolation + stop
├── app/
│   ├── api/
│   │   └── agent-workflows/
│   │       ├── route.js                       # GET/POST/PATCH/DELETE workflows
│   │       ├── [id]/run/route.js              # POST trigger manual run
│   │       └── runs/
│   │           ├── route.js                   # GET list workflow runs
│   │           └── [runId]/
│   │               ├── route.js               # GET/DELETE workflow run
│   │               └── stop/route.js          # POST stop active workflow run
│   └── (dashboard)/dashboard/
│       ├── cli-agents/
│       │   └── CLIAgentsClient.js             # Workflows builder + Workflow Runs + step detail modal
│       └── model-agents/
│           └── UnifiedAgentsClient.js         # Quick link to CLI Agents & Workflows
tests/
└── unit/
    └── agent-workflows.test.js                # Repo, interpolation, runner, failure & stop tests
```
