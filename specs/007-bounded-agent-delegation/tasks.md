# Tasks: Bounded Agent Delegation

**Input**: Design documents from `/specs/007-bounded-agent-delegation/`  
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [cli-agents-delegation-api.md](./contracts/cli-agents-delegation-api.md), [delegation-monitoring-and-policy-api.md](./contracts/delegation-monitoring-and-policy-api.md), [quickstart.md](./quickstart.md)

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: Which user story this task belongs to (`[US1]`–`[US5]`)
- All tasks include exact repository file paths

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Schema versioning, additive SQLite migration, and default monitoring configuration.

- [X] T001 Bump `SCHEMA_VERSION` from `11` to `12` and add declarative columns/tables (`agentRuns` additive columns, `mcpProfiles.scopePolicy`, `agentRunInterventions`, `delegationAlerts`) in `src/lib/db/schema.js`
- [X] T002 [P] Create additive SQLite migration `src/lib/db/migrations/005-bounded-delegation.js` (version `5`, name `"bounded-delegation"`) and register it in `src/lib/db/migrations/index.js`
- [X] T003 [P] Add default `delegationMonitor` configuration block (`enabled`, `loopThreshold: 3`, `maxDistinctFiles: 12`, `sensitivePathPatterns`, `fireAutomation: false`, `retentionDays: 14`) in `src/lib/db/repos/settingsRepo.js`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core utilities and repositories required before user stories can be implemented.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

- [X] T004 [P] Implement pure-JS POSIX glob matcher with traversal rejection and Out-of-Scope-first precedence (`classifyPath`, `validatePatterns`) in `src/lib/agentRunner/scopeMatcher.js`
- [X] T005 [P] Implement shared secret-redaction helper wrapping `src/lib/mcp/secretStore.js` plus credential/token regex scrubbing (`redactDelegationText`) in `src/lib/agentRunner/redact.js`
- [X] T006 [P] Create CRUD and retention-pruning repositories `src/lib/db/repos/agentInterventionsRepo.js` and `src/lib/db/repos/delegationAlertsRepo.js` compatible with all four SQLite drivers in `src/lib/db/driver.js`, applying `redactDelegationText` to persisted `stateReport`, `summary`, and `affectedTargets`
- [X] T007 Extend `src/lib/db/repos/agentRunsRepo.js` to persist and deserialize `delegationContract`, `delegationLevel`, `workspaceBaseline`, `diffSummary`, `sessionRef`, and `parentRunId`

**Checkpoint**: Foundation ready — user story implementation can now begin.

---

## Phase 3: User Story 1 — Structured Delegation Contract for Local Coding-Agent Runs (Priority: P1) 🎯 MVP

**Goal**: Author, validate, persist, and compile 5-part delegation contracts with per-agent execution posture (`full` / `partial` / `advise-only`).  
**Independent Test**: Run `cd tests && npx vitest run unit/delegation-contract.test.js` and `POST /api/cli-agents/runs` with a structured contract.

- [X] T008 [P] [US1] Implement 5-part `DelegationContract` schema validation, `redactDelegationText` scrubbing on persisted contract fields, and deterministic prompt compiler (placing `Out of Scope — Do Not Touch` before `In Scope` and enforcing `Checkpoint Summary` for `partial`/`full`) in `src/lib/agentRunner/contract.js`
- [X] T009 [P] [US1] Extend `AGENT_RUNNERS` with `capabilities` (`softInterrupt`, `sessionResume`, `postureEnforcement`), per-level posture flags (`plan` / `default` / `acceptEdits` / `manual` / `auto`), and `MAX_PROMPT_CHARS = 24000` (overridable via `CLI_AGENT_MAX_PROMPT_CHARS`) in `src/lib/agentRunner/agents.js`
- [X] T010 [US1] Update `startAgentRun` in `src/lib/agentRunner/runner.js` to accept `delegationContract`, `delegationLevel`, `parentRunId`, and `allowConcurrent`, enforce `activeMutatingWorkspaces` concurrency lock (non-blocking for `advise-only`), and check `isGitWorkTree(cwd)` to return pre-run warnings (`unbounded_scope`, `non_vcs_workspace`) without depending on `workspaceGuard.js`
- [X] T011 [US1] Update `src/app/api/cli-agents/route.js` (expose `capabilities`), `src/app/api/cli-agents/runs/route.js` (backward-compatible contract launch, `400` validation, `409` concurrency conflict), and `src/app/api/cli-agents/runs/[id]/route.js` (extended run detail)
- [X] T012 [US1] Add the Bounded Delegation 5-part contract builder, delegation level selector, capability badges, and pre-run warnings UI in `src/app/(dashboard)/dashboard/cli-agents/CLIAgentsClient.js`
- [X] T013 [P] [US1] Write unit tests covering contract validation, Out-of-Scope precedence, prompt compilation order, `MAX_PROMPT_CHARS` rejection, and per-agent posture args in `tests/unit/delegation-contract.test.js`

**Checkpoint**: User Story 1 (MVP) is independently functional and testable.

---

## Phase 4: User Story 2 — Workspace Diff Verification & Selective Per-File Rollback (Priority: P2)

**Goal**: Capture pre-run git/dirty-file baselines, compute real file diffs classified as `in-scope` / `out-of-scope` / `forbidden`, and selectively roll back individual files without harming pre-existing operator edits.  
**Independent Test**: Run `cd tests && npx vitest run unit/workspace-guard.test.js` and verify `GET /api/cli-agents/runs/[id]/diff` + `POST /api/cli-agents/runs/[id]/rollback`.

- [X] T014 [US2] Implement `captureWorkspaceBaseline`, `computeWorkspaceDiff`, `rollbackWorkspacePaths`, and baseline cleanup (`<DATA_DIR>/delegation-baselines/<runId>/`, `0o600`, `shell: false`, `512 KiB` dirty snapshot cap, `32 KiB` redacted patch cap) in `src/lib/agentRunner/workspaceGuard.js`
- [X] T015 [US2] Wire baseline capture before spawn, final `diffSummary` computation on run exit, and baseline directory cleanup on run deletion in `src/lib/agentRunner/runner.js` and `src/app/api/cli-agents/runs/[id]/route.js`
- [X] T016 [P] [US2] Create `GET /api/cli-agents/runs/[id]/diff` endpoint returning scope-classified changes and redacted unified diffs (or graceful `available: false` for non-git workspaces) in `src/app/api/cli-agents/runs/[id]/diff/route.js`
- [X] T017 [P] [US2] Create `POST /api/cli-agents/runs/[id]/rollback` endpoint validating active-run lock (`409`), `safeCwd` confinement, and selective per-file restoration in `src/app/api/cli-agents/runs/[id]/rollback/route.js`
- [X] T018 [US2] Add per-file Workspace Diff Review drawer/panel (scope badges, diff preview, individual file Rollback buttons, non-VCS notice) in `src/app/(dashboard)/dashboard/cli-agents/CLIAgentsClient.js`
- [X] T019 [P] [US2] Write unit tests in `tests/unit/workspace-guard.test.js` using a temporary git repo covering clean vs. pre-existing dirty files, untracked files, scope classification, non-git degradation, and selective rollback fidelity

**Checkpoint**: User Stories 1 and 2 both work independently.

---

## Phase 5: User Story 3 — Mid-Run Monitoring & Soft-Interrupt with State Report (Priority: P3)

**Goal**: Detect boundary violations mid-run, support soft-interrupt with read-only state report continuation on Claude Code, degrade honestly on unsupported agents, and enable one-click narrowed re-delegation.  
**Independent Test**: Trigger `POST /api/cli-agents/runs/[id]/soft-interrupt` on a Claude run (native) vs. Goose run (degraded) and verify `GET /api/cli-agents/runs/[id]/interventions`.

- [X] T020 [US3] Update `claude` runner invocation in `src/lib/agentRunner/agents.js` and stdout parser in `src/lib/agentRunner/runner.js` to emit `--output-format stream-json --verbose`, capture `sessionRef` (`session_id`), and stream readable text into `logTail`
- [X] T021 [US3] Add non-overlapping 3-second mid-run workspace monitor (recording `auto-violation` interventions and optional auto-soft-interrupt), mid-run consecutive tool-error/failure detection from `stream-json`/`logTail` (recording `loop-warning` interventions), and `softInterruptAgentRun(runId, reason)` (`SIGTERM` → exit → real diff → read-only `claude --resume <sessionId> --permission-mode plan` state report, or degraded fallback) in `src/lib/agentRunner/runner.js`
- [X] T022 [P] [US3] Create `POST /api/cli-agents/runs/[id]/soft-interrupt` in `src/app/api/cli-agents/runs/[id]/soft-interrupt/route.js` and `GET /api/cli-agents/runs/[id]/interventions` in `src/app/api/cli-agents/runs/[id]/interventions/route.js`
- [X] T023 [US3] Add live violation banner, Soft-Interrupt action button, structured State Report timeline, degradation badge, and Re-delegate Narrowed pre-fill flow (`parentRunId`) in `src/app/(dashboard)/dashboard/cli-agents/CLIAgentsClient.js`
- [X] T024 [P] [US3] Add soft-interrupt, `loop-warning` on repeated local run failures, and `stream-json` `session_id` capture test cases (native Claude flow and degraded `goose`/`devin` fallback) in `tests/unit/delegation-contract.test.js`

**Checkpoint**: Local CLI Agent enforcement lifecycle (US1–US3) is complete.

---

## Phase 6: User Story 4 — Passive Error-Loop & Scope-Drift Detection on Proxied Agent Traffic (Priority: P4)

**Goal**: Passively detect ≥ 3 consecutive matching tool errors and scope drift on `/v1/*` multi-turn sessions with strict fail-open guarantees, surfacing alerts in `/dashboard/agents` and optional automation hooks.  
**Independent Test**: Run `cd tests && npx vitest run unit/delegation-detector.test.js` and inspect `GET /api/delegation/alerts`.

- [X] T025 [P] [US4] Implement pure, zero-`src/`-import passive detector (`detectDelegationRedFlags`, `installDelegationAlertSink`, `emitDelegationRedFlags`, 5-minute in-memory dedup) using `open-sse/translator/schema/` constants in `open-sse/services/delegationDetector.js`
- [X] T026 [US4] Register the SQLite and optional automation alert sink in `src/instrumentation.js`, add `"delegation-alert"` to `AUTOMATION_TRIGGERS` in `src/lib/agentRunner/automations.js`, and invoke fail-open `emitDelegationRedFlags()` on multi-turn requests in `src/sse/handlers/chat.js`
- [X] T027 [P] [US4] Create `GET`/`DELETE` alert endpoints in `src/app/api/delegation/alerts/route.js`, `PATCH` acknowledge endpoint in `src/app/api/delegation/alerts/[id]/route.js`, and validate/persist `delegationMonitor` config (`loopThreshold`, `maxDistinctFiles`, `sensitivePathPatterns`, `fireAutomation`, `retentionDays`) in `src/app/api/settings/route.js`
- [X] T028 [US4] Add the live Delegation Red-Flag Alerts panel (filterable by type/acknowledged, one-click acknowledge/clear, and compact `delegationMonitor` threshold/sensitive-pattern controls) in `src/app/(dashboard)/dashboard/agents/page.js`
- [X] T029 [P] [US4] Write unit tests in `tests/unit/delegation-detector.test.js` covering 3-turn error loops across OpenAI/Claude/Responses formats, distinct-file and sensitive-path scope drift, 5-minute deduplication, and fail-open behavior on malformed payloads

**Checkpoint**: Passive gateway monitoring (US4) is independently functional.

---

## Phase 7: User Story 5 — Risk-Aware Triage, Delegation Prompt Presets & Opt-In MCP Tool Scope Policies (Priority: P5)

**Goal**: Prevent economy-tier downgrades on high-risk prompts, ship one-click delegation instruction presets, and enforce opt-in `scopePolicy` on both direct and Code Mode MCP tool calls.  
**Independent Test**: Run `cd tests && npx vitest run unit/delegation-risk.test.js unit/mcp-scope-policy.test.js`, toggle a preset in `/dashboard/prompt-instructions`, and verify `[POLICY_DENIED]` on a restricted MCP profile.

- [X] T030 [P] [US5] Implement pure, zero-`src/`-import risk scorer `assessDelegationRisk(text)` in `open-sse/services/delegationRisk.js` and integrate the high-risk `minLevel` floor + updated rubric into `src/sse/services/systemoneRouter.js`
- [X] T031 [P] [US5] Define built-in delegation presets (`delegation-checkpoint-summary`, `delegation-ambiguity-strict`, `delegation-scope-guard`) in `src/lib/delegationPresets.js`, expose `GET /api/prompt-instructions/presets` in `src/app/api/prompt-instructions/presets/route.js`, and add one-click preset toggles in `src/app/(dashboard)/dashboard/prompt-instructions/PromptInstructionsClient.js`
- [X] T032 [P] [US5] Implement `ToolScopePolicy` validator and recursive argument path evaluator (`normalizeScopePolicy`, `evaluateToolScopePolicy`) reusing `scopeMatcher.js` in `src/lib/mcp/scopePolicy.js` and persist `scopePolicy` in `src/lib/db/repos/mcpProfilesRepo.js`
- [X] T033 [US5] Enforce `evaluateToolScopePolicy` in both direct `tools/call` and Code Mode `callToolExposed` in `src/lib/mcp/hubManager.js` (recording `mcp-policy-denied` in `delegationAlerts` and returning `[POLICY_DENIED]` `isError: true`), and wire validation in `src/app/api/mcp-hub/profiles/route.js` and `src/app/api/mcp-hub/profiles/[id]/route.js`
- [X] T034 [US5] Add opt-in Tool Scope Policy controls (enable toggle, `unrestricted` / `read-only` / `bounded` mode selector, denied path patterns, allowed tool names) to the profile editor in `src/app/(dashboard)/dashboard/mcp-hub/McpHubClient.js`
- [X] T035 [P] [US5] Write unit tests in `tests/unit/delegation-risk.test.js` (high-risk floor vs. economy downgrade) and `tests/unit/mcp-scope-policy.test.js` (direct `tools/call` denial, Code Mode `callToolExposed` denial, unrestricted profile passthrough, invalid pattern rejection)

**Checkpoint**: All five user stories (US1–US5) are independently functional.

---

## Phase 8: Polish & Cross-Cutting Verification

**Purpose**: Final test, lint, engine-boundary, regression, and live verification gates.

- [X] T036 Run full targeted Vitest suite: `cd tests && npx vitest run unit/delegation-contract.test.js unit/workspace-guard.test.js unit/delegation-detector.test.js unit/delegation-risk.test.js unit/mcp-scope-policy.test.js`
- [X] T037 Run static verification & regression gates: `npx eslint open-sse/services/delegationDetector.js open-sse/services/delegationRisk.js src/instrumentation.js src/lib/agentRunner src/lib/mcp/scopePolicy.js src/lib/mcp/hubManager.js src/lib/delegationPresets.js src/lib/db src/sse/handlers/chat.js src/sse/services/systemoneRouter.js src/app/api/cli-agents src/app/api/delegation src/app/api/prompt-instructions/presets src/app/api/mcp-hub/profiles src/app/api/settings/route.js "src/app/(dashboard)/dashboard/cli-agents/CLIAgentsClient.js" "src/app/(dashboard)/dashboard/agents/page.js" "src/app/(dashboard)/dashboard/prompt-instructions/PromptInstructionsClient.js" "src/app/(dashboard)/dashboard/mcp-hub/McpHubClient.js"`, verify zero `src/` imports in `open-sse/services/delegation*.js`, and run `node tests/__baseline__/verify-no-regression.mjs`
- [X] T038 Execute all 5 end-to-end validation scenarios in `specs/007-bounded-agent-delegation/quickstart.md` against the already-running `:20128` instance (without starting a second port) and audit secret redaction on persisted logs, diffs, state reports, and alerts

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)** → **Foundational (Phase 2)** → **User Stories (Phases 3–7)** → **Polish & Verification (Phase 8)**.
- Phase 2 blocks all user stories.

### User Story Dependencies

- **US1 (P1 — Contracts & Posture)**: Starts immediately after Phase 2.
- **US2 (P2 — Diff & Selective Rollback)**: Builds on US1's run launcher/UI (`runner.js`, `CLIAgentsClient.js`) and Phase 2's `scopeMatcher.js`.
- **US3 (P3 — Mid-Run Monitor & Soft-Interrupt)**: Builds on US1 (`agents.js`, `runner.js`) and US2 (`workspaceGuard.js`).
- **US4 (P4 — Passive Proxy Detector)**: Independent of US1–US3; starts immediately after Phase 2.
- **US5 (P5 — Risk Triage, Presets, MCP Scope Policy)**: Independent of US1–US4 (reuses `scopeMatcher.js` and `delegationAlertsRepo.js` from Phase 2); starts immediately after Phase 2.

---

## Parallel Execution Examples

```bash
# Phase 2 Foundational (parallel across independent files):
T004 (src/lib/agentRunner/scopeMatcher.js)
T005 (src/lib/agentRunner/redact.js)
T006 (src/lib/db/repos/agentInterventionsRepo.js + delegationAlertsRepo.js)

# Phase 3 US1 (parallel core modules):
T008 (src/lib/agentRunner/contract.js)
T009 (src/lib/agentRunner/agents.js)
T013 (tests/unit/delegation-contract.test.js)

# Phase 6 US4 + Phase 7 US5 (can run completely in parallel with US1-US3):
T025 (open-sse/services/delegationDetector.js)
T030 (open-sse/services/delegationRisk.js + systemoneRouter.js)
T031 (src/lib/delegationPresets.js + presets API + UI)
T032 (src/lib/mcp/scopePolicy.js + mcpProfilesRepo.js)
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)
1. Complete **Phase 1: Setup** (`T001`–`T003`) and **Phase 2: Foundational** (`T004`–`T007`).
2. Complete **Phase 3: US1** (`T008`–`T013`).
3. **STOP & VALIDATE**: Run `cd tests && npx vitest run unit/delegation-contract.test.js` and verify contract launch on `/dashboard/cli-agents`.

### Incremental Delivery
1. **Foundation** (`T001`–`T007`) → **US1 MVP** (`T008`–`T013`)
2. **US2 Diff & Rollback** (`T014`–`T019`) → **US3 Mid-Run & Soft-Interrupt** (`T020`–`T024`)
3. **US4 Passive Proxy Monitoring** (`T025`–`T029`) + **US5 Risk Triage, Presets & MCP Policy** (`T030`–`T035`) in parallel
4. **Phase 8 Verification Gates** (`T036`–`T038`)
