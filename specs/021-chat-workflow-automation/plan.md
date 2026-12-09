# Implementation Plan: Chat-Driven Workflow Automation

**Branch**: `021-chat-workflow-automation` | **Date**: 2026-12-09 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/021-chat-workflow-automation/spec.md)

## Summary

Expose every multi-step `agentWorkflow` directly in the normal chat path (`/api/v1/chat/completions` & `/api/v1/models`):
1. **Virtual model `workflow/<name>`**: Any chat client (`/dashboard/basic-chat`, `pi`, Cursor, etc.) can select or pass `model: "workflow/<name>"` to run the full pipeline and receive the output as a standard OpenAI JSON or SSE stream response.
2. **Background `chat-message` trigger**: Any normal chat with any model can automatically trigger enabled `chat-message` workflows matching `chatFilter` (with `cooldownSeconds` and strict recursion guard against `x-9r-model-agent-run` / `x-9r-skill-pick`).

## Technical Context

- **Language/Runtime**: JavaScript (ESM), Next.js App Router, SQLite (`better-sqlite3`)
- **Key Integration Points**:
  - `src/sse/handlers/chat.js` (`handleChatInner` + `dispatchChat`)
  - `src/sse/services/chatWorkflow.js` (new helper for `workflow/*` virtual model execution & OpenAI JSON/SSE formatting)
  - `src/app/api/v1/models/route.js` (list `workflow/<name>` models)
  - `src/lib/db/schema.js`, `src/lib/db/migrations/011-chat-workflow-automation.js`, `src/lib/db/repos/agentWorkflowsRepo.js`
  - `src/lib/agentRunner/automations.js`, `src/lib/agentRunner/workflowRunner.js`
  - `src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js`

## Project Structure

```text
specs/021-chat-workflow-automation/
├── spec.md
├── plan.md
├── data-model.md
└── tasks.md

src/
├── lib/
│   ├── db/
│   │   ├── schema.js
│   │   ├── migrations/011-chat-workflow-automation.js
│   │   ├── migrations/index.js
│   │   └── repos/agentWorkflowsRepo.js
│   └── agentRunner/
│       ├── automations.js
│       └── workflowRunner.js
├── sse/
│   ├── services/chatWorkflow.js
│   └── handlers/chat.js
├── app/api/
│   ├── agent-workflows/route.js
│   └── v1/models/route.js
└── app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js

tests/unit/
└── chat-workflow-automation.test.js
```
