# Feature Specification: Bounded Agent Delegation

**Feature Branch**: `007-bounded-agent-delegation`

**Created**: 2026-12-07

**Status**: Draft

**Input**: User description: "Đưa delegation (từ topic Delegating Implementation to Specialized AI Agents) vào 9router1 theo đề xuất: enforce ở tầng CLI Agents + MCP tool profiles, assist & observe (fail-open) ở tầng Gateway routing, prompt presets và live agent monitoring."

## Context

Software engineers using AI coding agents often swing between micromanaging every line and delegating open-ended tasks without boundaries, leading to unintended edits, silent scope creep, and costly mistakes in sensitive areas such as authentication, payments, or data migrations.

Because 9Router acts both as a stateless routing gateway for external coding tools and as an execution host for local coding-agent runs and centralized tool profiles, bounded delegation is divided cleanly into two layers:

- **Enforce layer** (local coding-agent runs and opt-in centralized tool profiles): where 9Router controls the working directory, run lifecycle, and tool-access policies, enabling structured delegation contracts, real workspace change verification, selective per-file rollback, mid-run soft-interruption, and path-scoped tool blocking.
- **Assist & Observe layer** (model routing, reusable instruction presets, and live session monitoring): where 9Router remains strictly fail-open so it never blocks, breaks, or stalls external coding tools, providing risk-aware model selection, structured checkpoint/ambiguity instruction templates, and passive detection of error loops and scope drift.

Hard-blocking client tool loops or managing external editor workspaces directly on the stateless proxy path is explicitly out of scope.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Structured Delegation Contract for Local Coding-Agent Runs (Priority: P1)

As an operator launching a local coding-agent run, I want to define a structured 5-part delegation contract and choose a delegation level before execution starts, so the agent receives clear boundaries on what it may touch, what it must avoid, and when it must stop to ask rather than guessing.

**Why this priority**: Clear upfront boundaries are the foundation of safe delegation. Without a structured contract and execution posture, every downstream verification or intervention step lacks a reference baseline.

**Independent Test**: Can be fully tested by creating a local coding-agent run with a 5-part delegation contract and a chosen delegation level, confirming the contract is persisted with the run, compiled into the task instructions, and reflected in the run's execution posture before any file changes occur.

**Acceptance Scenarios**:

1. **Given** an operator preparing a local coding-agent run, **When** they fill in Goal, In-Scope Paths, Out-of-Scope (Do-Not-Touch) Paths, Constraints, Ambiguity Protocol (stop-and-ask vs. assume-and-flag), and select a Delegation Level (Full, Partial with checkpoints, or Advise-only), **Then** the system persists the structured contract with the run and compiles all five sections clearly into the instructions delivered to the agent.
2. **Given** a run configured with the **Advise-only** delegation level, **When** the run starts, **Then** the system configures the agent's execution posture to disallow automatic file modifications and clearly indicates that the run is restricted to analysis and recommendations.
3. **Given** a run configured with the **Partial with checkpoints** delegation level, **When** the run starts on an agent that supports guarded approval, **Then** the system defaults to a guarded permission posture rather than unrestricted auto-editing and instructs the agent to provide a checkpoint summary listing changed files, assumptions made, and excluded cases.
4. **Given** a contract where the same path pattern appears in both In-Scope Paths and Out-of-Scope Paths, **When** the contract is evaluated or compiled, **Then** Out-of-Scope precedence wins and the path is treated as forbidden.

---

### User Story 2 - Workspace Diff Verification and Selective Per-File Rollback (Priority: P2)

As an operator reviewing a completed or stopped local coding-agent run, I want to inspect the actual workspace file changes compared against a pre-run baseline and selectively revert individual files, so I never have to trust the agent's self-reported summary and can keep safe work while discarding risky or out-of-scope edits.

**Why this priority**: Agents frequently claim "no logic changed" or omit side-effect edits from their summaries. Real diff verification and per-file rollback turn delegation from an all-or-nothing gamble into a recoverable workflow.

**Independent Test**: Can be fully tested by running a local agent in a version-controlled workspace containing a mix of clean files and pre-existing operator edits, having the agent modify both in-scope and out-of-scope files, and confirming the review view accurately classifies every change and selectively reverts only the chosen file(s) without disturbing safe edits or pre-existing work.

**Acceptance Scenarios**:

1. **Given** a version-controlled workspace, **When** a local coding-agent run starts, **Then** the system captures a pre-run workspace baseline distinguishing clean files from any pre-existing uncommitted operator edits.
2. **Given** a finished or stopped run where the agent created, modified, or deleted files, **When** the operator opens the run review, **Then** the system displays every actual file change computed from the workspace baseline (independent of the agent's text summary) and classifies each file as **In-Scope**, **Out-of-Scope**, or **Forbidden (Do-Not-Touch)**, with per-file diff inspection.
3. **Given** a run that modified both an in-scope file and a forbidden file (even if the agent's summary omitted the forbidden file), **When** the operator triggers selective rollback on the forbidden file, **Then** only that file is restored to its exact pre-run baseline state while the in-scope file's changes remain intact.
4. **Given** a file that already had uncommitted operator edits before the run started, **When** the operator reviews or selectively rolls back that file, **Then** the system preserves the pre-existing uncommitted edits rather than discarding work the operator made before delegating.

---

### User Story 3 - Mid-Run Monitoring and Soft-Interrupt with State Report (Priority: P3)

As an operator supervising an active local coding-agent run, I want the system to watch for boundary violations or repeated failure loops and allow a soft-interrupt that halts file edits and requests a structured state report, so I can inspect what happened and re-delegate with a narrower scope instead of losing session context to a sudden kill.

**Why this priority**: Catching scope creep or stuck loops mid-task saves time and tokens, while soft-interruption preserves diagnostic context that a hard termination destroys.

**Independent Test**: Can be fully tested by starting an active local coding-agent run on an agent supporting mid-run interruption, triggering a boundary violation or manual soft-interrupt, and verifying that further edits stop, a structured state report is produced, and session context remains available for a narrowed follow-up run.

**Acceptance Scenarios**:

1. **Given** an active local coding-agent run, **When** the workspace monitor detects changes touching a Forbidden or Out-of-Scope path, or detects repeated identical failures, **Then** the system surfaces an immediate mid-run warning on the run view and highlights the triggering file or failure pattern.
2. **Given** an active run on an agent that supports soft-interruption, **When** the operator (or an enabled boundary guard) triggers a **Soft-Interrupt**, **Then** the system halts further file modifications and requests a structured state report covering files touched so far, the reason for any out-of-scope action, and the current failing check or blocker, while preserving session context for a narrowed re-delegation run.
3. **Given** an active run on an agent that does not support mid-run soft-interruption or session continuation, **When** the operator triggers an interrupt, **Then** the system degrades transparently by stopping the run, explicitly labelling that soft-interrupt/continuation is unsupported for that agent, and still presenting the real workspace diff for review and selective rollback.

---

### User Story 4 - Passive Error-Loop and Scope-Drift Detection on Proxied Agent Traffic (Priority: P4)

As an operator whose external coding tools route requests through the gateway, I want passive red-flag monitoring that detects when a tool session is stuck in an error loop or drifting across too many files, so I get early visibility in the live monitor without ever risking a broken or blocked coding session.

**Why this priority**: External IDE and CLI coding tools make up a large share of daily traffic. Passive observation extends delegation discipline to those tools safely without violating the gateway's non-blocking guarantee.

**Independent Test**: Can be fully tested by replaying multi-turn tool-call histories through the gateway containing repeated identical tool errors or expanding file-edit counts, verifying alerts appear in the live Agents Monitor and optional hooks fire, while confirming client responses and malformed payloads remain completely unaffected.

**Acceptance Scenarios**:

1. **Given** a multi-turn proxied tool session, **When** consecutive failed tool attempts repeat the same error signature or target at or above the configured threshold (default 3), **Then** the system records an **Error Looping** red-flag alert with session attribution in the live Agents Monitor.
2. **Given** a multi-turn proxied tool session, **When** observed file-editing tool calls exceed a configured distinct-file threshold or target operator-marked sensitive path patterns, **Then** the system records a **Scope Drift** red-flag alert with the offending paths in the live Agents Monitor and optionally triggers configured notification or automation hooks.
3. **Given** a proxied request containing malformed, partial, or unrecognized multi-turn payloads, **When** passive detection runs, **Then** the detection fails open with zero added errors, zero payload mutations, and zero interruptions to the client's request.

---

### User Story 5 - Risk-Aware Triage, Delegation Prompt Presets, and Opt-In MCP Tool Scope Policies (Priority: P5)

As an operator configuring model routing, instruction templates, and centralized tool access, I want risk-aware routing triage, built-in delegation prompt presets, and opt-in path scope policies on centralized tool profiles, so high-risk work is never routed to undersized models, agents receive consistent checkpoint/ambiguity rules, and centralized tools respect path boundaries.

**Why this priority**: These three capabilities reinforce delegation across the rest of the platform—routing, prompt hygiene, and centralized tool execution—while remaining independently usable and backward-compatible.

**Independent Test**: Can be fully tested by (a) routing a high-risk task description through automatic model selection and confirming no economy-tier downgrade occurs, (b) enabling a delegation prompt preset and confirming instructions are appended cleanly, and (c) enabling a tool scope policy on a centralized tool profile and confirming restricted path calls are denied with a clear reason.

**Acceptance Scenarios**:

1. **Given** automatic risk-aware model triage evaluating a task touching high-risk domains (authentication, authorization, payments, irreversible data migrations, or user-data security/compliance), **When** higher-capability models are available in the candidate pool, **Then** the router treats the task as high-risk and never downgrades it to an economy-tier model.
2. **Given** built-in delegation instruction presets (Checkpoint Summary and Strict Ambiguity Protocol), **When** an operator enables a preset for a global, provider, or model scope, **Then** the instruction template is applied automatically to matching requests without duplicating existing instructions or requiring manual copy-pasting.
3. **Given** a centralized tool profile with an opt-in **Tool Scope Policy** (such as read-only mode or denied path patterns), **When** a connected agent invokes a tool targeting a denied path or a mutating action under read-only mode, **Then** the system blocks the call, returns a clear policy-denial explanation, and records the blocked attempt, while profiles without a scope policy continue operating unchanged.

---

### Edge Cases

- **Non-version-controlled workspace**: What happens when an operator launches a local coding-agent run in a directory that is not under version control? The system warns the operator before launch that diff verification and selective rollback are unavailable, allows the run to proceed with the delegation contract if confirmed, and cleanly disables diff/rollback controls in the review view.
- **Dirty workspace with pre-existing edits**: What happens when the workspace already contains uncommitted edits before a run starts? The system records the pre-run state as the baseline so only changes introduced during the run are attributed to the agent, and selective rollback never discards pre-existing operator work.
- **Overlapping or empty scope patterns**: What happens when a path matches both In-Scope and Out-of-Scope patterns, or when In-Scope Paths is left empty? Out-of-Scope patterns always take precedence over In-Scope patterns; leaving In-Scope Paths empty displays an explicit "Unbounded scope" warning before launch so the operator knows no file allowlist is enforced.
- **Concurrent mutating runs in the same workspace**: What happens if an operator attempts to start a second mutating local agent run in a workspace that already has an active mutating run? The system prevents or explicitly warns against overlapping mutating runs in the same workspace so baseline diffs and selective rollbacks remain unambiguously attributable.
- **Agent lacking soft-interrupt or continuation support**: What happens when a local agent does not support mid-run soft-interruption or session continuation? The system surfaces the capability limit in the UI, falls back cleanly to standard termination when interrupted, and still provides baseline diff verification and selective rollback.
- **Long structured contracts**: What happens when a 5-part delegation contract (especially with detailed path lists and constraints) exceeds legacy short prompt limits? The contract builder supports full structured contracts with clear remaining-capacity feedback and rejects oversized inputs before launch rather than silently truncating constraints or out-of-scope rules.
- **Malformed or partial proxy payloads**: What happens when an external client sends an unusual or incomplete message history through the gateway? Passive red-flag detection ignores unrecognized shapes and fails open without delaying or failing the client request.
- **Secrets in diffs, logs, or state reports**: What happens if a workspace diff, tool-call argument, or agent state report contains API keys, OAuth tokens, or credentials? Sensitive values are redacted or excluded before persistence or display.
- **Invalid scope patterns in tool policies**: What happens when an operator enters an invalid or malformed path pattern in a centralized tool scope policy? Validation rejects the invalid configuration on save with a clear message and never breaks other profiles.

## Requirements *(mandatory)*

### Functional Requirements

#### Delegation Contracts & Local Execution Posture

- **FR-001**: System MUST allow operators to create and persist a structured **Delegation Contract** for each local coding-agent run containing five sections: Goal, In-Scope Paths, Out-of-Scope (Do-Not-Touch) Paths, Constraints, and Ambiguity Protocol (stop-and-ask vs. assume-and-flag).
- **FR-002**: System MUST allow operators to assign a **Delegation Level** to each local run: `full`, `partial` (with checkpoints), or `advise-only`.
- **FR-003**: System MUST compile the 5-part contract and delegation level into the instructions sent to the local agent, placing explicit emphasis on Out-of-Scope restrictions and the chosen Ambiguity Protocol, and MUST support structured contract lengths without silently truncating safety boundaries.
- **FR-004**: When Delegation Level is `advise-only`, System MUST configure the local agent's execution posture to prohibit automatic file modifications where supported and clearly mark the run as read-only advisory.
- **FR-005**: When Delegation Level is `partial`, System MUST default to a guarded execution posture where supported and require a structured checkpoint summary (files changed, assumptions made, and excluded cases/paths) in the agent's response instructions.
- **FR-006**: When evaluating path rules, Out-of-Scope (Do-Not-Touch) patterns MUST always take precedence over In-Scope patterns.

#### Workspace Diff Verification & Selective Rollback

- **FR-007**: Before a mutating local coding-agent run begins in a version-controlled workspace, System MUST capture a **Workspace Baseline** recording pre-existing uncommitted changes.
- **FR-008**: Upon run completion, stop, or mid-run inspection, System MUST compute actual file changes (created, modified, deleted) relative to the Workspace Baseline and MUST NOT rely on the agent's self-reported text summary as the source of truth.
- **FR-009**: System MUST classify every changed file against the run's Delegation Contract as `in-scope`, `out-of-scope`, or `forbidden` (matching Out-of-Scope / Do-Not-Touch rules), and expose per-file diff inspection.
- **FR-010**: System MUST allow the operator to selectively roll back individual changed files to their exact pre-run Workspace Baseline state while leaving other safe changes and any pre-existing uncommitted operator edits intact.
- **FR-011**: If the target workspace is not version-controlled, System MUST warn the operator before launch and gracefully disable diff verification and selective rollback without failing the run.

#### Mid-Run Monitoring & Soft-Interrupt

- **FR-012**: During an active local coding-agent run, System MUST periodically check workspace changes against the Delegation Contract and surface an immediate warning when `out-of-scope` or `forbidden` files are touched or repeated failures occur.
- **FR-013**: System MUST provide a **Soft-Interrupt** action for active local runs on supported agents that halts further file modifications and requests a structured state report (files touched so far, reason for any out-of-scope action, and current failing check or blocker) while retaining session context for a narrowed re-delegation run.
- **FR-014**: When an agent does not support mid-run soft-interruption or session continuation, System MUST state that limitation clearly, fall back to stopping the run cleanly, and preserve real workspace diff inspection and selective rollback.
- **FR-015**: System MUST support launching a narrowed follow-up run pre-populated from a prior interrupted or rolled-back run's Goal, remaining safe scope, and state report.

#### Passive Proxy Red-Flag Monitoring

- **FR-016**: For multi-turn tool sessions routed through the gateway, System MUST passively detect **Error Looping** (consecutive failed tool attempts repeating the same error signature or target at or above a configurable threshold, defaulting to 3) and **Scope Drift** (file-modifying tool calls exceeding a configurable file-count threshold or matching operator-configured sensitive path patterns).
- **FR-017**: Passive red-flag detection MUST operate strictly fail-open: any parse error, timeout, or unexpected payload shape MUST leave the proxied request and response completely untouched and MUST NOT add failures or blocking latency to client traffic.
- **FR-018**: System MUST surface detected red-flag alerts with session attribution in the live Agents Monitor and allow optional integration with configured notification or automation hooks.

#### Risk-Aware Routing, Prompt Presets & MCP Tool Scope Policies

- **FR-019**: Automatic model triage MUST factor in reversibility, blast radius, and architectural judgment so tasks classified as high-risk (including authentication, authorization, payments, irreversible data migrations, and security/compliance changes) are never downgraded to economy-tier models when higher-capability models are available.
- **FR-020**: System MUST provide built-in, toggleable **Delegation Instruction Presets** (Checkpoint Summary and Strict Ambiguity Protocol) manageable alongside existing scoped prompt instructions (global, provider, or model scope) without duplicating identical instruction blocks.
- **FR-021**: System MUST support opt-in **Tool Scope Policies** per centralized tool profile, allowing operators to enforce read-only mode or deny tool calls whose arguments reference protected path patterns.
- **FR-022**: When a centralized tool call violates an active Tool Scope Policy, System MUST block execution before forwarding to the upstream tool, return a clear policy-denial explanation, and log the blocked attempt.
- **FR-023**: Profiles without an active Tool Scope Policy MUST continue functioning unchanged.
- **FR-024**: System MUST redact or exclude sensitive credentials, OAuth tokens, and API keys from persisted delegation contracts, workspace diffs, state reports, and red-flag alert logs.

### Key Entities

- **Delegation Contract**: The structured 5-part boundary definition attached to a local coding-agent run, including Goal, In-Scope Paths, Out-of-Scope Paths, Constraints, Ambiguity Protocol, and Delegation Level (`full`, `partial`, `advise-only`).
- **Workspace Baseline & File Change Record**: The pre-run snapshot reference and the resulting per-file change inventory (created, modified, deleted) with scope classification (`in-scope`, `out-of-scope`, `forbidden`) and selective rollback status.
- **Intervention Event**: A record of a mid-run warning, soft-interrupt request, or hard stop triggered during a local run, along with any captured structured state report and continuation reference.
- **Session Red-Flag Alert**: A passively detected anomaly (`error-loop` or `scope-drift`) attributed to a proxied multi-turn session, including trigger details, offending paths or error signature, and timestamp.
- **Delegation Instruction Preset**: A reusable, toggleable instruction template (Checkpoint Summary or Ambiguity Protocol) scoped globally, per provider, or per model.
- **Tool Scope Policy**: An opt-in rule set attached to a centralized tool profile specifying read-only mode and/or denied path patterns enforced before tool execution.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Operators can configure and launch a local coding-agent run with a complete 5-part Delegation Contract and Delegation Level in under 60 seconds.
- **SC-002**: 100% of files created, modified, or deleted during a local run in a version-controlled workspace are accurately detected and classified against the contract's In-Scope and Out-of-Scope rules regardless of what the agent's text summary claims.
- **SC-003**: Selective per-file rollback restores 100% of targeted files to their exact pre-run baseline state while preserving 100% of unselected in-scope changes and pre-existing uncommitted operator edits.
- **SC-004**: On agents supporting mid-run interruption, triggering a Soft-Interrupt halts further file edits within 10 seconds and produces a structured state report without discarding session context.
- **SC-005**: Passive gateway monitoring detects 100% of multi-turn sessions with 3 or more consecutive identical tool errors within 5 seconds of the triggering turn while introducing 0% additional failures or blocked requests to proxied client traffic.
- **SC-006**: 0% of tasks classified as high-risk by automatic model triage are downgraded to economy-tier models when at least one eligible higher-capability model is available.
- **SC-007**: Opt-in centralized tool scope policies block 100% of matching denied-path or mutating-under-read-only tool calls with an explicit reason while causing 0 regressions on unrestricted profiles.
- **SC-008**: Graceful degradation paths (non-version-controlled workspaces, agents without soft-interrupt support, malformed proxy payloads) result in zero unhandled crashes and clear capability notices to the operator.

## Assumptions

- **Local workspace boundary**: Local coding-agent runs continue operating only within the existing allowlisted local directories (user home or temporary directories) with no arbitrary filesystem traversal.
- **Version-controlled workspace requirement**: Real diff verification and selective per-file rollback require the target workspace to be a version-controlled repository; non-version-controlled directories fall back cleanly to contract-only execution with a pre-launch warning.
- **Stateless proxy boundary**: External coding tools (IDE extensions and external CLIs) retain ownership of their own local workspaces and tool loops; 9Router's proxy path remains strictly fail-open and observational rather than attempting to enforce local file locks or rewrite client tool loops.
- **Default passive thresholds**: Passive Error-Loop detection defaults to 3 consecutive matching tool errors and Scope-Drift defaults to operator-configured path patterns and file-count thresholds, both tunable without code changes.
- **Existing platform invariants**: All new persistence, secret redaction, cookie authentication, and dashboard localization follow 9Router's existing platform conventions.
- **Human accountability**: Delegation boundaries and automated guards reduce blast radius and surface red flags, but final merge/review responsibility for high-risk changes remains with the human operator.
