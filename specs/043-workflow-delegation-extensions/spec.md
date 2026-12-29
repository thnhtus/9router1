# Feature Specification: CLI Agents Workflow & Delegation Extensions

**Feature Branch**: `043-workflow-delegation-extensions`

**Created**: 2026-12-24

**Status**: Draft

**Input**: User description: "lên spec cho phần này đi" (interpreted as: extend the CLI Agents Workflows and delegation capabilities — specifically (1) expose workflow trigger/agent metadata via the workflows API, (2) add per-file diff and rollback for workflow runs, (3) degrade delegation scope enforcement gracefully for non-git workspaces)

## Clarifications

### Session 2026-12-24

- Q: What does "rollback" mean for a workflow run file change? → A: Restore each rolled-back file to its pre-run state: modified files are reverted to their baseline content, files created by the run are removed.
- Q: How should delegation scope enforcement behave for a non-git workspace? → A: Degrade gracefully: scope enforcement (violation monitoring and per-file rollback) is unavailable; a non_vcs_workspace warning is surfaced and the run proceeds without scope checks.

## User Scenarios & Testing *(mandatory)*

<!--
  IMPORTANT: User stories should be PRIORITIZED as user journeys ordered by importance.
  Each user story/journey must be INDEPENDENTLY TESTABLE - meaning if you implement just ONE of them,
  you should still have a viable MVP (Minimum Viable Product) that delivers value.

  Assign priorities (P1, P2, P3, etc.) to each story, where P1 is the most critical.
  Think of each story as a standalone slice of functionality that can be:
  - Developed independently
  - Tested independently
  - Deployed independently
  - Demonstrated to users independently
-->

### User Story 1 - Workflows section reflects server metadata (Priority: P1)

As a 9Router operator, I can open the CLI Agents dashboard and trust that the Workflows section lists the actual supported triggers and CLI agents (from the server) instead of hardcoded defaults.

**Why this priority**: The section currently falls back to hardcoded trigger/agent lists; if the server's registries change, the UI shows wrong options.

**Independent Test**: Load the dashboard Workflows section with no local defaults; confirm the trigger and CLI agent selects are populated from the workflows list response.

**Acceptance Scenarios**:

1. **Given** the workflows list response is available, **When** the operator opens the Workflows section, **Then** the section shows exactly the trigger types supported by the system (manual, webhook, combo-fail, task-done, delegation-alert, chat-message, schedule) and the CLI agent ids supported by the system.
2. **Given** the server metadata is missing or malformed, **When** the section loads, **Then** it falls back to the known defaults without breaking.

---

### User Story 2 - Inspect and roll back workflow run file changes (Priority: P1)

As a 9Router operator, I can see which files a workflow run changed (with scope classification) and roll back selected files back to their pre-run state.

**Why this priority**: Daily use requires debugging unexpected file changes and undoing them; parity with CLI Agent runs is expected.

**Independent Test**: Create a workflow with a CLI-agent step that modifies files in a git workspace, run it, open the run detail, observe the per-file diff with scope class, then roll back the modified file and confirm its content returns to the pre-run state.

**Acceptance Scenarios**:

1. **Given** a workflow run in a git workspace whose cli-agent steps changed files, **When** the operator opens the run detail, **Then** each changed file is listed with path, change type, scope class (in-scope / out-of-scope / forbidden per the step's contract), and whether it pre-existed dirty.
2. **Given** the operator selects one or more files and rolls back, **When** the rollback is confirmed, **Then** each file is restored to its pre-run state (modified files reverted, created files removed) and the run's diff records reflect the rollback.
3. **Given** the workspace is not a git repository, **When** the operator opens the run detail, **Then** the system shows that diff verification is unavailable (existing behavior) rather than an error.

---

### User Story 3 - Delegation scope enforcement degrades gracefully on non-git workspaces (Priority: P2)

As a 9Router operator, I can run a bounded delegation task in a non-git working directory and be told that scope enforcement is unavailable, without the run failing.

**Why this priority**: Scope enforcement relies on workspace git diffs; for non-git workspaces it cannot be computed.

**Independent Test**: Create a bounded delegation run with a contract in a non-git directory; confirm the run completes, and the UI shows the non_vcs_workspace warning; no scope violation is recorded.

**Acceptance Scenarios**:

1. **Given** a bounded delegation run with in-scope/out-of-scope rules in a non-git workspace, **When** the run finishes, **Then** the run is recorded normally and no scope violation is computed.
2. **Given** the same run in a non-git workspace, **When** the operator inspects the run, **Then** a warning that diff verification is unavailable is surfaced.

---

### Edge Cases

<!--
  ACTION REQUIRED: The content in this section represents placeholders.
  Fill them out with the right edge cases.
-->

- A workflow run in a non-git workspace: diff/rollback unavailable; run still succeeds; UI shows "diff verification unavailable".
- Rolling back a file that the run did not change: no-op.
- Multiple cli-agent steps in the same run sharing a workspace: the run's diff is the union of step changes; rollback applies to all files attributable to the run.
- In-scope list empty (unbounded): all files not matching out-of-scope are classified in-scope.
- A file that pre-existed dirty: remains flagged as pre-existing dirty and is not attributed to the run unless its content changed.

## Requirements *(mandatory)*

<!--
  ACTION REQUIRED: The content in this section represents placeholders.
  Fill them out with the right functional requirements.
-->

### Functional Requirements

Each FR is covered by at least one acceptance scenario in the User Scenarios section.

- **FR-001**: The system MUST return, alongside the workflow list, the supported trigger types and the supported CLI agent ids.
- **FR-002**: The CLI Agents dashboard Workflows section MUST use the server-provided trigger and CLI agent metadata when available; hardcoded fallback lists are used only when the metadata is missing.
- **FR-003**: For each workflow run, the system MUST compute a file-level workspace diff (path, change type, scope class) for changes attributable to the run's cli-agent steps, using the step's delegation contract scope rules.
- **FR-004**: The workflow run detail MUST expose the per-file diff entries and allow an operator to roll back selected files.
- **FR-005**: Rolling back a file MUST restore it to its pre-run state (revert modified files, remove created files) and the run's diff records MUST reflect the rollback.
- **FR-006**: For bounded delegation runs in non-git workspaces, scope enforcement MUST be unavailable; the system MUST surface a non_vcs_workspace warning and MUST NOT fail the run.

## Key Entities *(include if feature involves data)*

- **Workflow**: existing definition of trigger, steps, and settings.
- **WorkflowRun**: a single execution of a workflow, with input, trigger, status, and step results.
- **WorkflowRunFileChange**: a file-level change attributable to a workflow run, with path, change type, scope class, pre-existing-dirty flag, and rolled-back flag.
- **DelegationContract**: existing scope/constraint contract used to classify file changes.

## Success Criteria *(mandatory)*

<!--
  ACTION REQUIRED: Define measurable success criteria.
  These must be technology-agnostic and measurable.
-->

### Measurable Outcomes

- **SC-001**: The workflows list response contains the supported trigger types and CLI agent ids; the dashboard uses them (verified by automated tests).
- **SC-002**: For a workflow run with changed files in a git workspace, the run detail lists each file with its scope class, and rolling back the files restores them to the pre-run state (verified by file-content assertions before/after).
- **SC-003**: A bounded delegation run in a non-git workspace completes normally and surfaces the non_vcs_workspace warning; no scope violation is recorded (verified by unit test with a non-git temp dir).
- **SC-004**: All new capabilities are covered by automated unit tests; existing suites show no regressions.

## Assumptions

<!--
  ACTION REQUIRED: Fill in assumptions based on reasonable defaults chosen when the feature description did not specify certain details.
-->

- "Phần này" refers to the three gaps identified in the CLI Agents Workflows/delegation audit: (1) expose workflow trigger/agent metadata via the workflows API, (2) per-file diff + rollback for workflow runs, (3) graceful degradation of delegation scope enforcement for non-git workspaces.
- The live smoke-test task (T064) is tracked separately and is out of scope for this spec.
- Rollback semantics assume the run's workspace baseline can be used (git repository required).
- Scope classification reuses the existing delegation contract rules (in-scope / out-of-scope / forbidden).
