# Data Model: Chat-Driven Workflow Automation

## Schema Update (`agentWorkflows`)
- Add column: `chatFilter TEXT` (nullable)
  - Empty/null: matches any non-internal user message when `triggerType === "chat-message"`.
  - `/pattern/flags`: evaluated as RegExp against `lastUserText`.
  - Plain string: case-insensitive substring match against `lastUserText`.

## Trigger Addition
- `WORKFLOW_TRIGGERS`: `["manual", "webhook", "combo-fail", "task-done", "delegation-alert", "chat-message"]`
- `AUTOMATION_TRIGGERS`: `["webhook", "combo-fail", "task-done", "delegation-alert", "chat-message"]`
