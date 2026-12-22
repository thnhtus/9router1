# Data Model: Agent Workflow Reliability

## Entity: Workflow (`agentWorkflows`)

Represents an operator-defined automation.

| Field | Type | Required | Notes |
|---|---|---:|---|
| id | string (uuid) | yes | PK |
| name | string | yes | unique by operator convention; lookup by name/id supported |
| description | string | no | max 500 chars |
| triggerType | enum | yes | `manual` \| `webhook` \| `combo-fail` \| `task-done` \| `delegation-alert` \| `chat-message` \| `schedule` |
| chatFilter | string | no | for `chat-message`; empty = match all (subject to autoSelect) |
| autoSelect | boolean | yes | only meaningful for `chat-message`; default false |
| scheduleCron | string | cond | required when `triggerType=schedule`; 5-field cron |
| scheduleTimezone | string | no | default `server-local` (v1 fixed to server local; field reserved) |
| enabled | boolean | yes | default true |
| cooldownSeconds | number | yes | >=0, default 60 |
| maxStepTimeoutMs | number | no | default 120000 |
| maxRunTimeoutMs | number | no | default 300000 |
| maxRetries | number | no | default 2 (max 2) |
| concurrencyPolicy | enum | no | v1 fixed `skip-when-active` |
| stepsJson | json array<WorkflowStep> | yes | non-empty |
| lastFiredAt | datetime | no | last trigger fire |
| lastRunStatus | string | no | denormalized convenience |
| nextRunAt | datetime | no | schedule only |
| createdAt | datetime | yes | |
| updatedAt | datetime | yes | |

### Validation rules
- `name` non-empty, trimmed, max 120.
- `triggerType` in allowed enum.
- `steps` non-empty; each step valid for its type.
- `cooldownSeconds` integer >= 0.
- `maxRetries` integer 0..2.
- `maxStepTimeoutMs` 1000..900000; `maxRunTimeoutMs` >= `maxStepTimeoutMs`.
- `scheduleCron` required+valid for schedule trigger; must be absent/ignored otherwise.
- duplicate manual start for active same workflow => rejected/skipped per concurrency rule.

## Entity: WorkflowStep (embedded in `stepsJson`)

| Field | Type | Required | Notes |
|---|---|---:|---|
| id | string | yes | stable within workflow |
| name | string | yes | display |
| type | enum | yes | `model-agent` \| `cli-agent` |
| model | string | cond | required for model-agent |
| agent | string | cond | required for cli-agent (`claude`/`devin`/`goose`/`pi`) |
| prompt | string | yes | supports templates (`{input}`, `{prevOutput}`, etc.) |
| system | string | no | model-agent only |
| cwd | string | no | cli-agent only |
| delegation* | object/fields | no | existing delegation contract fields |
| onFailure | enum | yes | `stop` \| `continue`, default `stop` |
| timeoutMs | number | no | overrides workflow step timeout |
| retries | number | no | 0..2, default workflow maxRetries |

### Validation rules
- model-agent: `model` required.
- cli-agent: `agent` must be supported.
- prompt required/non-empty after trim.

## Entity: WorkflowRun (`agentWorkflowRuns`)

One execution instance.

| Field | Type | Required | Notes |
|---|---|---:|---|
| id | string | yes | PK (`wrun-...`) |
| workflowId | string | yes | FK logical |
| workflowName | string | yes | denormalized snapshot |
| triggerType | string | yes | manual/webhook/.../schedule |
| triggerEventId | string | no | link to trigger evaluation record |
| status | enum | yes | `queued` \| `running` \| `succeeded` \| `failed` \| `stopped` \| `timed_out` \| `interrupted` \| `skipped` |
| skipReason | string | no | e.g. `already-running`, `cooldown`, `concurrency-limit` |
| currentStepIndex | number | yes | 0-based |
| attemptCount | number | yes | total step attempts incl. retries |
| inputJson | json | no | bounded summary/payload |
| stepResultsJson | json array<StepResult> | yes | bounded |
| error | string | no | top-level reason |
| startedAt | datetime | no | |
| endedAt | datetime | no | |
| createdAt | datetime | yes | |

### State transitions

```text
queued -> running -> succeeded
queued -> running -> failed
queued -> running -> timed_out
queued -> running -> stopped
queued/running -> interrupted        (server restart recovery)
queued -> skipped                    (dedupe/concurrency policy)
```

Rules:
- Terminal states: `succeeded`, `failed`, `stopped`, `timed_out`, `interrupted`, `skipped`.
- `endedAt` MUST be set for terminal states.
- Active states: `queued`, `running`.

## Entity: StepResult (embedded in `stepResultsJson`)

| Field | Type | Required | Notes |
|---|---|---:|---|
| stepIndex | number | yes | |
| stepId | string | yes | |
| name | string | yes | |
| type | enum | yes | model-agent/cli-agent |
| target | string | no | model or agent |
| status | enum | yes | `pending` \| `running` \| `succeeded` \| `failed` \| `stopped` \| `timed_out` \| `skipped` |
| attempts | number | yes | 1 + retries used |
| maxAttempts | number | yes | 1 + maxRetries |
| childRunId | string | no | model/cli child run |
| output | string | no | truncated/capped |
| diffSummary | string | no | capped |
| error | string | no | capped |
| startedAt | datetime | no | |
| endedAt | datetime | no | |
| durationMs | number | no | |

## Entity: WorkflowTriggerEvent (`agentWorkflowTriggerEvents`)

Records trigger evaluation (including skips/no-match).

| Field | Type | Required | Notes |
|---|---|---:|---|
| id | string | yes | PK |
| workflowId | string | no | null for no-match auto-select |
| workflowName | string | no | |
| triggerType | enum | yes | webhook/task-done/combo-fail/delegation-alert/chat-message/schedule |
| outcome | enum | yes | `fired` \| `skipped-cooldown` \| `skipped-already-running` \| `skipped-disabled` \| `skipped-no-match` \| `skipped-concurrency-limit` \| `rejected` \| `failed` |
| reason | string | yes | human-readable |
| runId | string | no | set when fired/queued run created |
| inputSummary | string | no | capped/redacted summary |
| metaJson | json | no | selector score/index, combo name, auth rejection type, etc. |
| createdAt | datetime | yes | |

### Validation / privacy rules
- Never store secrets/tokens/raw auth headers.
- `inputSummary` capped (e.g. 2 KB) and redacted for obvious secret keys.

## Relationships

- Workflow 1 -> N WorkflowRun.
- Workflow 1 -> N WorkflowTriggerEvent.
- WorkflowRun 1 -> N StepResult (embedded JSON for v1; no separate table).
- WorkflowTriggerEvent 0..1 -> 1 WorkflowRun (when fired).

## Indexes / retention

- `agentWorkflowRuns(workflowId, createdAt DESC)` existing.
- Add `agentWorkflowRuns(status, createdAt DESC)` (existing status index retained).
- Add `agentWorkflowRuns(triggerType, createdAt DESC)`.
- Add `agentWorkflowTriggerEvents(createdAt DESC)`, `(workflowId, createdAt DESC)`, `(triggerType, createdAt DESC)`.
- Retention job: delete trigger events older than 14 days; delete terminal runs older than 14 days and keep newest 500 total (configurable). Never delete active runs.
