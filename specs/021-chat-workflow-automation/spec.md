# Feature Specification: Chat-Driven Workflow Automation (Option 2)

**Feature Branch**: `021-chat-workflow-automation`

**Created**: 2026-12-09

**Status**: Draft

**Input**: User description: "làm hướng 2 đi, dùng speckit.specify để lên plan rồi làm toàn bộ — nối trực tiếp trigger và virtual model workflow vào luồng /v1/chat/completions để chỉ cần chat bình thường là workflow tự chạy"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Chat Directly with Any Workflow as a Virtual Model (Priority: P1)

As a user chatting from `/dashboard/basic-chat`, `pi`, Cursor, or any OpenAI-compatible client, I want to select or call `model: "workflow/<workflow-name-or-id>"` and chat normally, so that 9router executes the entire multi-step `Model Agent` + `CLI Agent` pipeline and returns the final output (streaming SSE or JSON) in the chat reply.

**Why this priority**: Makes any multi-step workflow usable directly as a standard chat model without opening `/dashboard/cli-agents`.

**Independent Test**: Send `POST /api/v1/chat/completions` with `model: "workflow/<name>"` and `messages: [{ role: "user", content: "..." }]` (both `stream: false` and `stream: true`); verify the workflow runs to completion and the OpenAI chat completion response contains the final step output.

**Acceptance Scenarios**:

1. **Given** an enabled workflow named `plan-and-pi`, **When** a chat request arrives with `model: "workflow/plan-and-pi"`, **Then** `handleChat` intercepts the virtual model, runs `startWorkflowRun(..., { awaitCompletion: true })` with `{ input: lastUserText, messages }`, and returns a valid OpenAI response (SSE stream or JSON) containing the final step's output.
2. **Given** `stream: true`, **When** the workflow executes, **Then** 9router streams OpenAI `chat.completion.chunk` SSE events (including step progress or final output) and terminates with `data: [DONE]`.
3. **Given** an unknown or disabled workflow name in `workflow/<name>`, **When** a chat request arrives, **Then** 9router returns HTTP 404 / 400 JSON error cleanly without crashing.
4. **Given** a client lists models via `GET /api/v1/models`, **When** enabled workflows exist, **Then** `workflow/<name>` entries appear in `data` so Basic Chat and external clients can select them directly.

---

### User Story 2 - Background Auto-Trigger on Normal Chat Messages (`chat-message`) (Priority: P1)

As a user chatting normally with any standard model (e.g. `free-tier-rouding`, `cmd-claude`), I want enabled workflows with `triggerType: "chat-message"` (and optional `chatFilter` keyword/regex) to automatically trigger in the background when my message matches, without slowing down or breaking my normal chat response.

**Why this priority**: Enables zero-effort background automation (e.g., auto-review, auto-implement, auto-triage) while chatting normally.

**Independent Test**: Create a workflow with `triggerType: "chat-message"` and `chatFilter: "@auto"`; send a normal chat request containing `"@auto fix login"` to `dispatchChat`; verify the workflow is triggered asynchronously while internal `x-9r-model-agent-run` / `x-9r-skill-pick` requests do NOT trigger it (preventing infinite recursion).

**Acceptance Scenarios**:

1. **Given** an enabled workflow with `triggerType: "chat-message"` and `chatFilter: "@auto"`, **When** a real user chat message contains `"@auto"`, **Then** `fireAgentAutomation("chat-message", { input, text, model, sessionId })` triggers the workflow (respecting `cooldownSeconds`).
2. **Given** an empty `chatFilter`, **When** any real user chat message arrives, **Then** the workflow triggers (respecting `cooldownSeconds`).
3. **Given** an internal request with `x-9r-model-agent-run` or `x-9r-skill-pick`, **When** it passes through `/v1/chat/completions`, **Then** `chat-message` automations MUST NOT fire (prevents recursion loops).

---

### Edge Cases

- What happens if a workflow step inside `workflow/<name>` calls a `model-agent` which internally calls `/api/v1/chat/completions`? The internal call carries `x-9r-model-agent-run`, so `chat-message` triggers are skipped and virtual `workflow/` models reject recursive self-calls if needed.
- What happens if `chatFilter` is an invalid regex? Treat `chatFilter` as a case-insensitive substring match if regex compilation fails, never throwing on the hot chat path.
- What happens if a workflow fails mid-pipeline during `model: "workflow/<name>"`? Return a clear error message in the chat response (or HTTP 500/502 error response) with the failing step's error.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: `agentWorkflows` schema & migration `011-chat-workflow-automation.js` MUST add `chatFilter TEXT` column to `agentWorkflows` (nullable, default `NULL`).
- **FR-002**: `WORKFLOW_TRIGGERS` and `AUTOMATION_TRIGGERS` MUST include `"chat-message"`.
- **FR-003**: `agentWorkflowsRepo.js` MUST expose `getWorkflowByNameOrId(nameOrId)` and persist `chatFilter`.
- **FR-004**: `fireAgentAutomation("chat-message", payload)` MUST filter `chat-message` workflows by `chatFilter` (case-insensitive substring or `/regex/flags`) against `payload.text || payload.input`, respecting `cooldownSeconds`.
- **FR-005**: `src/sse/services/chatWorkflow.js` MUST handle `workflow/<nameOrId>` virtual models for both `stream: false` (JSON `chat.completion`) and `stream: true` (SSE `chat.completion.chunk` + `[DONE]`), and reject `model` recursion if `x-9r-model-agent-run` is present.
- **FR-006**: `src/sse/handlers/chat.js` MUST route `workflow/*` models to `handleWorkflowChat` and fire `chat-message` background triggers for non-internal user chat requests.
- **FR-007**: `GET /api/v1/models` MUST include enabled workflows as `{ id: "workflow/<name>", ... }` when not restricted by key access.
- **FR-008**: `AgentWorkflowsSection.js` MUST allow editing `chatFilter` when `triggerType === "chat-message"` and display the `workflow/<name>` virtual model badge so users know they can chat with it directly.
