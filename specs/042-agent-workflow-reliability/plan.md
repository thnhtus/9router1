# Implementation Plan: Agent Workflow Reliability

**Branch**: `042-agent-workflow-reliability` | **Date**: 2026-12-22 | **Spec**: `specs/042-agent-workflow-reliability/spec.md`
**Input**: Feature specification from `/specs/042-agent-workflow-reliability/spec.md`

## Summary

Make CLI Agent Workflows reliable for daily use by hardening the existing workflow engine (validation, per-step/run timeout, bounded retry, duplicate-run skip, restart recovery, bounded output/retention), making every declared trigger real and observable (chat-message, webhook, task-done, delegation-alert, combo-fail final-failure), and adding operator controls (trigger test fire, auto-select toggle, run filters/detail, schedule, duplicate). The plan extends the existing `src/lib/agentRunner/*`, `src/lib/db/repos/agentWorkflowsRepo.js`, workflow API routes, and `AgentWorkflowsSection.js`; it does not introduce a separate automation system.

## Technical Context

**Language/Version**: JavaScript (ESM), Node >= 22.5, Next.js 16 app router (existing repo)  
**Primary Dependencies**: Existing Next.js/React stack, `better-sqlite3`/node-sqlite DB adapter layer (`src/lib/db/*`), existing agent runners (`src/lib/agentRunner/*`, `src/lib/modelAgent/*`), `vitest` in `tests/`  
**Storage**: SQLite via `@/lib/db/index.js` + repo layer; new/extended workflow tables in `src/lib/db/schema.js` + `src/lib/db/migrations/*`; usage logs remain separate (`src/lib/usageDb.js`)  
**Testing**: `cd tests && npx vitest run <path>`; lint `npx eslint <changed files>`; live verification against already-running instance on port 20128 (`/dashboard/cli-agents`, `/api/agent-workflows*`, chat `workflow/<name>`)  
**Target Platform**: 9Router local/server Node runtime (macOS/Linux), dashboard web UI  
**Project Type**: Web application (Next.js frontend + API routes + server-side engine)  
**Performance Goals**: Trigger evaluation/skip decision does not delay normal chat response path (chat trigger is background/fail-open); run list/detail usable with 500 stored runs; schedule check cheap enough for periodic poll (<=1s per tick)  
**Constraints**: No new port; fail-open for automation side effects (never break chat/combo request); no secrets in logs/prompts; reuse existing protected-route auth for webhook/task-done; keep `open-sse/` provider-agnostic (only a narrow final-failure hook signal crosses boundary); no new required native deps  
**Scale/Scope**: Single-operator daily use, tens of workflows, hundreds/thousands of run records bounded by retention (default 500 runs / 14 days, configurable), step output cap (default 32 KB stored per step, full output not persisted), per-workflow active-run dedupe, global concurrent workflow runs default 3

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Status | Notes |
|---|---|---|---|
| I. Provider-Agnostic Engine | Engine changes stay in `open-sse/`/`src/sse/` boundaries; no Next.js imports in `open-sse/` | PASS | `combo-fail` wiring adds a single final-failure callback invocation from `open-sse/services/combo.js` to an injected/app-provided hook (same pattern as existing `fireAgentAutomation` usage already present) or moves the fire to the app-side combo handler; decision in research.md. No provider-specific logic. |
| II. Format Fidelity Through Translators | Any format conversion uses translators/schema constants | PASS (N/A) | No translator/format conversion changes planned. |
| III. Fail-Open, Degrade Gracefully | Automation/trigger failures must not fail chat/combo requests; timeouts/retries bounded | PASS | Chat trigger remains background `.catch(() => {})`; webhook returns recorded outcome; combo-fail hook is fire-and-forget; step/run timeout + max 2 retries bounded; request-path never awaits workflow completion except explicit manual run API. |
| IV. Config-Driven, Never Hardcoded | Limits/defaults/configurable; no ad-hoc magic in multiple places | PASS | Defaults centralized in workflow config/constants; schedule/limits stored as workflow/settings fields; DB schema/migration used (no hand-edit generated registry). |
| V. Evidence-Verified Change (NON-NEGOTIABLE) | Targeted vitest, eslint changed files, no-regression baseline awareness, live check on :20128 | PASS | Quickstart names exact commands/tests and live endpoints. Existing baseline red set remains authoritative. |

**Gate result (pre-Phase 0): PASS** — no unjustified violations.

## Phase 0: Research Output

- `specs/042-agent-workflow-reliability/research.md`
- All Technical Context unknowns resolved (no NEEDS CLARIFICATION remaining).
- Key decisions: extend existing workflow stack; combo-fail emits once on final combo failure in `open-sse/services/combo.js` and existing member-drop combo-fail fire is removed; per-workflow dedupe skip (`skipped-already-running`) and global-cap skip (`skipped-concurrency-limit`); global active-run cap default 3; bounded timeout/retry (120s/300s, max 2 retries transient-only, timeout retryable); output cap 32 KB + retention 500 runs/14 days; trigger event log table; cron 5-field server-local schedule with 30s poll and no replay burst.

## Phase 1: Design Output

- `specs/042-agent-workflow-reliability/data-model.md`
- `specs/042-agent-workflow-reliability/contracts/workflows-api.yaml`
- `specs/042-agent-workflow-reliability/quickstart.md`

## Constitution Check (Post-Design)

| Principle | Status | Post-design note |
|---|---|---|
| I. Provider-Agnostic Engine | PASS | Design keeps workflow engine in `src/lib/agentRunner` and API/UI in app layer; only a narrow final-failure hook remains in `open-sse/services/combo.js` (no Next.js import, no provider-specific branching). |
| II. Format Fidelity Through Translators | PASS (N/A) | No translator/schema/format conversion changes. |
| III. Fail-Open, Degrade Gracefully | PASS | Trigger evaluation and combo-fail emission are fire-and-forget; chat path never blocked by workflow side effects; timeout+bounded retry+restart recovery prevent stuck active runs. |
| IV. Config-Driven, Never Hardcoded | PASS | Defaults centralized (timeouts/retries/retention/output caps/concurrency); schema via migration; no hand-edited generated registry. |
| V. Evidence-Verified Change (NON-NEGOTIABLE) | PASS | Quickstart specifies targeted vitest files, eslint command, and live `:20128` API/UI checks with explicit evidence to report. |

**Gate result (post-Phase 1): PASS**.

## Project Structure

### Documentation (this feature)

```text
specs/042-agent-workflow-reliability/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── workflows-api.yaml
└── tasks.md             # /speckit.tasks (not created here)
```

### Source Code (repository root)

```text
src/
├── app/
│   ├── api/
│   │   └── agent-workflows/
│   │       ├── route.js                         # CRUD + validation + duplicate
│   │       ├── [id]/run/route.js                # manual run (dedupe/limits)
│   │       ├── [id]/duplicate/route.js          # duplicate workflow (new)
│   │       └── runs/
│   │           ├── route.js                     # list/filter runs
│   │           └── [runId]/
│   │               ├── route.js                 # detail/delete
│   │               └── stop/route.js            # stop
│   └── (dashboard)/dashboard/cli-agents/
│       ├── AgentWorkflowsSection.js             # UI: autoSelect, schedule, retry/timeout, filters, trigger test, duplicate
│       └── CLIAgentsClient.js                   # existing page host (minimal)
├── lib/
│   ├── agentRunner/
│   │   ├── workflowRunner.js                    # timeout/retry/dedupe/output cap/finalization
│   │   ├── automations.js                       # trigger eval + outcome recording
│   │   ├── workflowSelector.js                  # auto-select (existing, wire/config)
│   │   └── workflowScheduler.js                 # cron schedule evaluation (new)
│   └── db/
│       ├── schema.js                            # agentWorkflows/runs/triggerEvents columns+table
│       ├── migrations/014_workflow_reliability.js # new migration
│       └── repos/
│           ├── agentWorkflowsRepo.js            # filters, retention, schedule fields, trigger events
│           └── agentAutomationsRepo.js          # unchanged except shared trigger event reuse if needed
├── sse/
│   ├── handlers/chat.js                         # existing chat-message trigger hook (keep fail-open)
│   └── services/chatWorkflow.js                 # existing workflow model execution
└── instrumentation.js                           # scheduler startup (guarded)

open-sse/
└── services/combo.js                            # final-failure combo-fail emission (once per request)

tests/
└── unit/
    ├── agent-workflow-runner.test.js            # timeout/retry/dedupe/stop/recovery (new)
    ├── agent-workflow-triggers.test.js          # trigger outcomes incl combo-fail/chat-message/webhook (new)
    ├── agent-workflow-schedule.test.js          # cron next-run/invalid/no-replay (new)
    └── chat-workflow-automation.test.js         # existing (extend)
```

**Structure Decision**: Extend the existing web app structure (Next.js API routes + `src/lib` engine + dashboard component + vitest unit tests). No new top-level project. Workflow-specific engine stays in `src/lib/agentRunner/`; only the minimal combo final-failure signal touches `open-sse/services/combo.js`.

## Complexity Tracking

No constitution violations requiring justification.
