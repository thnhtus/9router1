# Tasks: Chat-Driven Workflow Automation

- [ ] T001 Add `chatFilter` to `agentWorkflows` in `src/lib/db/schema.js`, create `src/lib/db/migrations/011-chat-workflow-automation.js`, and register in `src/lib/db/migrations/index.js`
- [ ] T002 Update `src/lib/db/repos/agentWorkflowsRepo.js` (`chatFilter` + `getWorkflowByNameOrId`) and `src/app/api/agent-workflows/route.js`
- [ ] T003 Update `WORKFLOW_TRIGGERS` in `src/lib/agentRunner/workflowRunner.js` and `chat-message` filter matching in `src/lib/agentRunner/automations.js`
- [ ] T004 Create `src/sse/services/chatWorkflow.js` (`isWorkflowModel`, `matchesChatFilter`, `handleWorkflowChat`, `triggerChatMessageWorkflows`)
- [ ] T005 Wire `handleWorkflowChat` and `triggerChatMessageWorkflows` into `src/sse/handlers/chat.js`
- [ ] T006 Expose enabled `workflow/<name>` models in `src/app/api/v1/models/route.js`
- [ ] T007 Update `src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js` with `chatFilter` input and `workflow/<name>` virtual model badge
- [ ] T008 Add unit tests in `tests/unit/chat-workflow-automation.test.js` and run Vitest + `npm run build`
