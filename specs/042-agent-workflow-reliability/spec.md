# Feature Specification: Agent Workflow Reliability

**Feature Directory**: `specs/042-agent-workflow-reliability`  
**Created**: 2026-12-22  
**Status**: Draft  
**Input**: User description: "làm sao để cải thiện phần này, lên plan giúp tôi" (improve the CLI Agents Workflows area so it is reliable enough for daily use)

## Clarifications

### Session 2026-12-22

- Q: Khi cùng một workflow đang chạy mà có trigger mới, xử lý thế nào? → A: Skip run mới khi cùng workflow đang active; ghi outcome `skipped-already-running`. Workflow khác vẫn có thể chạy đồng thời (tuân thủ giới hạn đồng thời tổng thể ở planning).
- Q: “Scheduled workflow” dùng định dạng lịch nào? → A: Lịch lặp theo cron 5 trường (phút-giờ-ngày-tháng-thứ), đánh giá theo giờ local của server; hiển thị last/next run; lịch không hợp lệ bị từ chối khi lưu.
- Q: Trigger `combo-fail` được tính khi nào? → A: Chỉ fire một lần khi một lần chạy combo kết thúc thất bại cuối cùng sau khi đã xử lý fallback bình thường (không fire theo từng provider attempt).
- Q: Webhook/task-done trigger có yêu cầu xác thực không? → A: Yêu cầu cùng cơ chế xác thực/ủy quyền với các dashboard/API route được bảo vệ hiện có; request không hợp lệ bị từ chối.
- Q: Retry policy giới hạn thế nào? → A: Tối đa 2 lần retry tự động (tổng 3 lần thử) chỉ cho lỗi tạm thời/runtime/timeout; không retry lỗi validate/permission/disabled; mỗi lần retry được ghi trong run details.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Run a workflow reliably by hand (Priority: P1)

As a 9Router operator, I can create and run a workflow from the dashboard and trust that it either finishes with a clear result or fails with a clear, actionable reason, without getting stuck or silently breaking.

**Why this priority**: Manual run is the base path. If manual runs are unreliable, triggers and automation on top of them are not usable.

**Independent Test**: Create a workflow with one model step, run it from the dashboard with a sample input, and confirm the run reaches a final status with visible step output or a visible error; repeat with an intentionally failing step and confirm the failure is reported and the run does not remain active.

**Acceptance Scenarios**:

1. **Given** a saved enabled workflow with a valid model step, **When** the operator starts a manual run with text input, **Then** the run reaches a final "succeeded" status and the step output is visible in run details.
2. **Given** a workflow step that fails (model error or command error), **When** the operator starts a run, **Then** the run reaches a final "failed" status and the failing step shows the reason.
3. **Given** a running workflow, **When** the operator stops it, **Then** the run and its active step stop and the run is recorded as stopped (not left running after restart/reload).
4. **Given** a workflow step that exceeds the allowed time, **When** the time limit is reached, **Then** the step attempt is ended with a timeout reason; timeout is treated as transient (retried within remaining run/step budgets up to max 2 retries / 3 total attempts), otherwise the step ends `timed_out` and the workflow follows the configured `onFailure` behavior.
5. **Given** an invalid workflow (missing required field or unknown target), **When** the operator saves or runs it, **Then** the system rejects the action with a specific validation message before execution.

---

### User Story 2 - Trigger workflows automatically from real events (Priority: P1)

As a 9Router operator, I can configure a workflow to run automatically when a supported event happens (chat message, webhook/task event, delegation alert, or combo failure) and be confident the trigger actually fires, respects cooldown, and records why it did or did not run.

**Why this priority**: The main value of workflows is automation. Triggers that exist in name but do not fire, or fire unpredictably, make the feature unsafe for daily use.

**Independent Test**: Configure one workflow per supported trigger type in a test environment, emit each event once, and confirm a run is created only for the matching enabled workflow; emit the same event again within cooldown and confirm it is skipped with a recorded reason.

**Acceptance Scenarios**:

1. **Given** an enabled workflow with trigger "chat-message" and a matching filter, **When** a real user chat message matches, **Then** a workflow run is started with the chat text as input and the trigger is recorded as chat-message.
2. **Given** an enabled workflow with trigger "webhook" or "task-done", **When** the corresponding external event is received, **Then** a workflow run is started with the event payload as input.
3. **Given** an enabled workflow with trigger "delegation-alert", **When** a delegation alert event occurs, **Then** a workflow run is started with the alert context as input.
4. **Given** an enabled workflow with trigger "combo-fail", **When** a combo request exhausts/fails according to the defined combo-failure condition, **Then** a workflow run is started with the failure context as input.
5. **Given** a workflow that fired recently and is still inside cooldown, **When** the same trigger event arrives again, **Then** no new run is started and the outcome is recorded as `skipped-cooldown` with reason.
6. **Given** a chat-message auto-select workflow, **When** a user sends a normal chat message, **Then** the system selects at most one matching workflow (or none) and records the selection outcome without breaking the chat response.

---

### User Story 3 - Control and observe daily workflow operations (Priority: P2)

As a 9Router operator, I can see what workflows did, limit noisy/expensive runs, and clean up old run history so the feature stays understandable over time.

**Why this priority**: Daily use needs operational control (limits, visibility, cleanup). Without it, workflows become noisy, costly, or impossible to debug.

**Independent Test**: Run several workflows (success and failure), confirm the runs list shows status/trigger/time/step outcome, confirm concurrency and run-history limits are enforced, and confirm an operator can identify the latest failing run and its reason within one minute.

**Acceptance Scenarios**:

1. **Given** multiple workflow runs, **When** the operator opens the workflow runs view, **Then** each run shows workflow name, trigger, status, start/end time, duration, and per-step outcome.
2. **Given** the same workflow is already active, or the global active-run cap is reached, **When** another run is requested, **Then** the system does not start a second run; it records outcome `skipped-already-running` (same workflow active) or `skipped-concurrency-limit` (global cap reached) and shows the reason.
3. **Given** run history exceeds the retention limit, **When** retention is applied, **Then** old run records are removed according to the rule while recent/active runs remain available.
4. **Given** a failed triggered run, **When** the operator inspects it, **Then** the run shows the trigger source, input summary, failing step, and error reason.

---

### User Story 4 - Schedule workflows and reuse them safely (Priority: P3)

As a 9Router operator, I can schedule a workflow to run on a recurring basis and reuse workflow definitions safely across common daily tasks.

**Why this priority**: Scheduling and reuse increase value after the core run/trigger paths are reliable.

**Independent Test**: Create a scheduled workflow with a short interval in a test environment, confirm it fires on schedule and records each run; export/import or duplicate a workflow definition and confirm the copy runs with equivalent behavior.

**Acceptance Scenarios**:

1. **Given** an enabled scheduled workflow, **When** its schedule time arrives, **Then** a run starts and the next scheduled time is recorded.
2. **Given** a scheduled workflow is disabled, **When** the schedule time passes, **Then** no run starts.
3. **Given** an operator duplicates an existing workflow, **When** they save the copy, **Then** the new workflow keeps the same steps/settings except identity fields and can be run independently.

### Edge Cases

- What happens when a trigger event arrives while the same workflow is already running? The new run is skipped with outcome `skipped-already-running` and the reason is recorded.
- What happens when a schedule is invalid or the server restarts across a scheduled time? Invalid schedules are rejected on save; after restart the next run time is recalculated and missed windows are not replayed in a burst.
- What happens when a workflow references a model or CLI agent that is unavailable at run time? The affected step fails with a clear "unavailable target" reason.
- What happens when a chat-message workflow is selected but the workflow is disabled/deleted before execution? No broken chat response; the failure is recorded as a workflow execution error.
- What happens when a webhook payload is empty or malformed? The system records the received event result (rejected or ran with empty input) without crashing the trigger endpoint; unauthorized webhook requests are rejected.
- What happens when the server restarts during an active workflow run? The run is not left in an ambiguous active state; it is marked interrupted/stopped with recovery information.
- What happens when auto-select has no confident match? No workflow runs and the chat proceeds normally.
- What happens when a step produces very large output? The run detail remains viewable and stored within defined size limits.
- What happens when two different triggers fire the same workflow at nearly the same time? Cooldown/concurrency rules prevent duplicate noisy runs as configured.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST allow operators to create, edit, enable/disable, delete, and manually run workflows from the CLI Agents dashboard.
- **FR-002**: System MUST validate a workflow before saving and before starting a run, including required name, trigger type, step list, step target, and step prompt.
- **FR-003**: System MUST execute workflow steps in order and persist per-step status, start/end time, output summary, and error reason.
- **FR-004**: System MUST support a per-step failure policy (`stop` or `continue`) and apply it consistently for manual and triggered runs.
- **FR-005**: System MUST enforce a maximum execution time for each step and for the overall workflow run; timed-out runs MUST end with a timeout status/reason.
- **FR-006**: System MUST prevent a workflow run from remaining indefinitely in an active state after stop, timeout, target failure, or server restart.
- **FR-007**: System MUST support the declared workflow trigger types: `manual`, `chat-message`, `webhook`, `task-done`, `delegation-alert`, `combo-fail`, and `schedule`. Automatic triggers (`chat-message`, `webhook`, `task-done`, `delegation-alert`, `combo-fail`, `schedule`) MUST evaluate and fire according to configured rules. The `combo-fail` trigger MUST fire once per combo execution only when the combo ends in final failure after normal fallback handling (not per provider attempt).
- **FR-008**: System MUST record each trigger evaluation with outcome (`fired`, `skipped-cooldown`, `skipped-already-running`, `skipped-concurrency-limit`, `skipped-disabled`, `skipped-no-match`, `rejected`, or `failed`) and a human-readable reason.
- **FR-009**: System MUST apply per-workflow cooldown for automatic triggers.
- **FR-010**: System MUST enforce a single concurrency rule: if the same workflow is already active, a new run request/trigger for that workflow MUST be skipped with outcome `skipped-already-running` (recorded and operator-visible). Runs of different workflows MAY execute concurrently within an overall active-run cap defined in planning; when the global cap is reached, the new run MUST be skipped with outcome `skipped-concurrency-limit` (recorded and operator-visible).
- **FR-011**: System MUST make chat-message auto-select configurable per workflow and MUST select at most one auto-select workflow per user chat message.
- **FR-012**: System MUST ensure chat-message automation never blocks or breaks a normal user chat response when selection or workflow start fails.
- **FR-013**: System MUST expose run history with filters sufficient for daily operations (by workflow, status, and trigger) and a run detail view showing step results.
- **FR-014**: System MUST cap stored run output/detail size and apply run-history retention so old runs do not grow without bound.
- **FR-015**: System MUST provide an operator-visible way to test a trigger (manual test fire) and to see the resulting run or skip reason. Webhook/task-done trigger endpoints MUST require the same authentication/authorization as existing protected dashboard/API routes and MUST reject unauthorized requests.
- **FR-016**: System MUST support scheduled workflow execution using a 5-field cron schedule (minute-hour-day-month-weekday) evaluated in server local time, with visible last/next run information. Invalid schedules MUST be rejected on save.
- **FR-017**: System MUST allow operators to duplicate an existing workflow definition.
- **FR-018**: System MUST support a bounded retry policy for failed steps: at most 2 automatic retries (3 total attempts) for transient runtime/timeout failures; validation, permission, and disabled-target failures MUST NOT be retried. Each retry attempt MUST be visible in run details.

### Key Entities *(include if feature involves data)*

- **Workflow**: A named automation definition. Key attributes: name, description, enabled state, trigger type, trigger filter/selection settings, cooldown, schedule (5-field cron, server local time, if any), ordered steps, last/next fired-run metadata.
- **Workflow Step**: One ordered unit of work inside a workflow. Key attributes: name, type (model agent or CLI agent), target, prompt/instructions, failure policy, bounded retry policy, timeout/limit settings.
- **Workflow Run**: One execution of a workflow. Key attributes: workflow identity, trigger source, input payload summary, status, start/end time, current/last step, attempt count, error reason.
- **Step Result**: The outcome of one step inside a run. Key attributes: step identity, status, target, output summary, error reason, timing, retry attempts.
- **Trigger Event Record**: A record of an automatic trigger evaluation. Key attributes: trigger type, source event summary, matched workflow (if any), outcome (`fired`/`skipped-cooldown`/`skipped-already-running`/`skipped-concurrency-limit`/`skipped-disabled`/`skipped-no-match`/`rejected`/`failed`), reason, related run.

### Assumptions

- The existing CLI Agents area and workflow storage remain the home for this feature; this work improves them rather than creating a separate automation product.
- "Daily use" means an operator can safely run/trigger workflows during normal 9Router operation without needing developer intervention to recover stuck runs.
- Default behavior for duplicate automatic triggers is conservative: cooldown prevents rapid repeats, and duplicate same-workflow runs are skipped while the same workflow is already active (recorded as `skipped-already-running`). When the global active-run cap is reached, new runs are skipped with `skipped-concurrency-limit`.
- Default timeout/retention/size limits are configurable but ship with safe defaults; planning defaults: step timeout 120s, workflow timeout 300s, step output cap 32 KB, retention 500 runs / 14 days, global active-run cap 3 (configurable). Default retry policy is bounded (max 2 automatic retries, 3 total attempts) for transient runtime/timeout failures only; timeout attempts consume retry budget.
- Combo-failure trigger condition means one combo execution that ends in final failure after normal fallback handling (not every individual provider attempt).
- External webhook/task-done events are authenticated/authorized by the same trust boundary as existing protected dashboard/API routes; unauthorized requests are rejected and recorded.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of manual workflow runs in acceptance testing reach a final status (succeeded, failed, stopped, or timed out) within the configured time limit; none remain active after completion or server restart recovery.
- **SC-002**: 100% of supported trigger types have a passing end-to-end test that demonstrates a matching event creates a run and a non-matching/cooldown/duplicate-active event does not; `combo-fail` fires once per final failed combo execution (not per attempt).
- **SC-003**: Operators can identify why a triggered workflow ran or did not run (including cooldown/no-match/disabled/failure reason) from stored run/trigger records without developer assistance.
- **SC-004**: In a 7-day internal daily-use trial, at least 95% of workflow runs complete without manual developer intervention to unstick state.
- **SC-005**: Workflow run history remains bounded by the configured retention/size limits, and the runs list/detail view remains usable with 500 stored runs.
- **SC-006**: An operator can create, test-run, and confirm a simple two-step workflow from the dashboard in under 5 minutes.
