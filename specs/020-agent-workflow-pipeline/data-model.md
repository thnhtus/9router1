# Data Model: Multi-Step Agent Workflow Pipeline

## Tables

### `agentWorkflows`
| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PRIMARY KEY | UUID |
| `name` | TEXT NOT NULL | Display name |
| `description` | TEXT | Optional summary |
| `triggerType` | TEXT NOT NULL DEFAULT 'manual' | `manual` \| `webhook` \| `combo-fail` \| `task-done` \| `delegation-alert` |
| `enabled` | INTEGER NOT NULL DEFAULT 1 | `1` or `0` |
| `cooldownSeconds` | INTEGER NOT NULL DEFAULT 60 | Cooldown for automatic triggers |
| `stepsJson` | TEXT NOT NULL | JSON array of `WorkflowStep` |
| `lastFiredAt` | TEXT | ISO timestamp |
| `createdAt` | TEXT NOT NULL | ISO timestamp |
| `updatedAt` | TEXT NOT NULL | ISO timestamp |

### `agentWorkflowRuns`
| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PRIMARY KEY | `wrun-<ts>-<rand>` |
| `workflowId` | TEXT NOT NULL | FK reference to `agentWorkflows.id` |
| `workflowName` | TEXT NOT NULL | Snapshot of workflow name |
| `triggerType` | TEXT NOT NULL | `manual` or trigger name |
| `status` | TEXT NOT NULL | `queued` \| `running` \| `succeeded` \| `failed` \| `stopped` \| `interrupted` |
| `currentStepIndex` | INTEGER NOT NULL DEFAULT 0 | 0-based index |
| `inputJson` | TEXT | JSON payload / initial input |
| `stepResultsJson` | TEXT NOT NULL DEFAULT '[]' | JSON array of `StepResult` |
| `error` | TEXT | Terminal error if failed |
| `startedAt` | TEXT | ISO timestamp |
| `endedAt` | TEXT | ISO timestamp |
| `createdAt` | TEXT NOT NULL | ISO timestamp |

## JSON Shapes

### `WorkflowStep`
- Model Agent step:
  ```json
  {
    "id": "step-1",
    "name": "Plan changes",
    "type": "model-agent",
    "model": "openai/gpt-4o",
    "system": "Optional system prompt",
    "prompt": "Analyze task: {input}",
    "onFailure": "stop"
  }
  ```
- CLI Agent step:
  ```json
  {
    "id": "step-2",
    "name": "Implement with Pi",
    "type": "cli-agent",
    "agent": "pi",
    "cwd": "~/projects/app",
    "prompt": "Implement this plan:\n{prevOutput}",
    "delegationLevel": "partial",
    "inScope": ["src/**"],
    "outOfScope": ["package.json"],
    "constraints": ["Do not add dependencies"],
    "autoInterruptOnViolation": true,
    "onFailure": "stop"
  }
  ```

### `StepResult`
```json
{
  "stepIndex": 0,
  "stepId": "step-1",
  "name": "Plan changes",
  "type": "model-agent",
  "target": "openai/gpt-4o",
  "status": "succeeded",
  "childRunId": "mrun-...",
  "output": "...",
  "diffSummary": "",
  "error": null,
  "startedAt": "...",
  "endedAt": "..."
}
```
