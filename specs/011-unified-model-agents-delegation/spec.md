# Feature Specification: Unified Model Agents & Delegation

**Feature Branch**: `011-unified-model-agents-delegation`  
**Created**: 2026-12-08  
**Status**: Draft  
**Input**: User description: "Unify Model Agents and Bounded Agent Delegation with deep run-level correlation (delegationStatus, delegationSummary, riskMeta, alert-to-run linking), merged tabbed UI on /dashboard/model-agents, AgentGraph/table risk & red-flag indicators, and /dashboard/delegation redirect"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Unified Navigation & Tabbed Workspace (Priority: P1)

Operators currently switch between two separate Sidebar entries — **Model Agents** (`/dashboard/model-agents`) and **Delegation** (`/dashboard/delegation`) — to inspect agent runs, red-flag alerts, and high-risk routing decisions. They need a single unified **Model Agents** entry in the Sidebar with a two-tab workspace (`Runs` | `Delegation`) synced with the URL (`?tab=runs` | `?tab=delegation`), while keeping `/dashboard/delegation` working via a clean redirect.

**Why this priority**: Consolidates the navigation and UI shell first without breaking any existing bookmarks or workflows.

**Independent Test**: Open `/dashboard/model-agents`, switch between `Runs` and `Delegation` tabs verifying URL query synchronization (`?tab=runs` / `?tab=delegation`), verify the Sidebar shows a single `Model Agents` item with the live unacknowledged alert count badge, and visit `/dashboard/delegation` to confirm it redirects to `/dashboard/model-agents?tab=delegation`.

**Acceptance Scenarios**:

1. **Given** an authenticated operator in the dashboard, **When** viewing the Sidebar `Agents` section, **Then** a single `Model Agents` item appears (no separate `Delegation` item) and displays the unacknowledged `delegationAlerts` count badge whenever count > 0.
2. **Given** the operator opens `/dashboard/model-agents`, **When** clicking the `Delegation` tab, **Then** the URL updates to `?tab=delegation` and renders the full Delegation Tracking view (KPIs, Monitored Proxy Activity, Live Red-Flag Alerts, Recent Bounded Runs, High-Risk Triage Floor, MCP Policies & Presets, and all detail modals).
3. **Given** an operator visits `/dashboard/delegation` directly (or via an old bookmark), **When** the page loads, **Then** it redirects cleanly to `/dashboard/model-agents?tab=delegation`.

---

### User Story 2 - Deep Data Correlation Between Model Agent Runs & Delegation (Priority: P1)

Today `modelAgentRuns` tracks model-agent executions and auto-tracked chat runs (`source: "agent"` and `source: "chat"`), while `delegationDetector`, `delegationRisk`, and `delegationAlerts` operate separately without linking back to the `modelAgentRuns` row. Every traced `modelAgentRuns` record must automatically capture its passive delegation status, compact redacted scan summary, and Jev risk-triage metadata, and every `delegationAlerts` record emitted during a traced run must store the originating `modelAgentRunId`.

**Why this priority**: Provides the data backbone for Option 2 so runs, red flags, and high-risk triage are correlated in SQLite and never require manual cross-referencing.

**Independent Test**: Run `cd tests && npx vitest run unit/model-agent-delegation-link.test.js` and send a traced `/v1/chat/completions` request with `modelAgentAutoTrack=true` (or an explicit `x-9r-model-agent-run` header) containing a red-flag tool loop and a high-risk prompt; verify `modelAgentRuns` persists `delegationStatus: "flagged"`, `delegationSummary`, and `riskMeta`, and `delegationAlerts` persists `modelAgentRunId`.

**Acceptance Scenarios**:

1. **Given** a `/v1/chat/completions` request running inside an active `modelAgentTrace` (`source: "chat"` or `source: "agent"`), **When** `delegationDetector` scans the payload, **Then** the corresponding `modelAgentRuns` row is updated with `delegationStatus` (`"clean"` | `"flagged"` | `"disabled"`), a redacted compact `delegationSummary`, and the in-memory `globalThis` scan entry includes `modelAgentRunId`.
2. **Given** the same traced request triggers a `delegationAlerts` persistence via the alert sink, **When** `createDelegationAlert` writes the row, **Then** `delegationAlerts.modelAgentRunId` is populated with the traced run ID.
3. **Given** the traced request is routed through Jev smart routing (`systemoneRouter.js`) and `assessDelegationRisk` evaluates it, **When** a route decision is returned, **Then** `modelAgentRuns.riskMeta` records `{ risk, level, reasons, jevChoice, choice, comboName }`.
4. **Given** any DB write or trace correlation error occurs during `chat.js` or `systemoneRouter.js`, **When** the request executes, **Then** the error is swallowed fail-open and the upstream LLM response is never blocked or failed.

---

### User Story 3 - Inline Delegation & Risk Visibility in AgentGraph, Runs Table & Run Detail Modal (Priority: P2)

Operators monitoring the `Runs` tab need immediate visual indicators on `AgentGraph`, the `Recent runs` table, and the `Agent run` detail modal showing which runs are `clean`, `flagged`, or `high`-risk without switching tabs.

**Why this priority**: Surfaces the correlated data directly where operators watch live runs.

**Independent Test**: Trigger a flagged or high-risk `modelAgentRuns` entry, open `/dashboard/model-agents?tab=runs`, verify `AgentGraph` renders a red/amber ring & badge on the node, the `Recent runs` table `Guardrail` column shows `flagged` / `L4 high` badges and filters work (`All`, `Flagged`, `High Risk`, `Chat`, `Agent`), and opening the `Agent run` modal displays the **Delegation & Risk** card with linked alerts and an inline `Acknowledge` button.

**Acceptance Scenarios**:

1. **Given** a `modelAgentRuns` row with `delegationStatus === "flagged"` or `riskMeta.risk === "high"`, **When** rendered in `AgentGraph`, **Then** the node displays a distinct warning/error ring and indicator badge, and clicking it opens the `Agent run` modal.
2. **Given** the `Recent runs` table on the `Runs` tab, **When** the operator selects quick filters (`All`, `Flagged`, `High Risk`, `Chat`, `Agent`), **Then** the table filters matching runs and shows a `Guardrail` column summarizing `delegationStatus` and `riskMeta.level`/`risk`.
3. **Given** the operator opens an `Agent run` modal via `GET /api/model-agents/runs/[id]`, **When** the run has `delegationSummary`, `riskMeta`, or linked `delegationAlerts`, **Then** the modal renders a **Delegation & Risk** section with alert summaries, an inline `Acknowledge` button, and a `View in Delegation tab` button.
4. **Given** a live run is updated via `GET /api/model-agents/stream` (SSE), **When** `delegationStatus` or `riskMeta` changes on the server, **Then** the SSE delta stamp detects the change and pushes the updated run to the UI immediately.

---

### User Story 4 - Bidirectional Cross-Linking from Delegation Tab to Model Agent Runs (Priority: P3)

When an operator is inspecting an alert or a monitored proxy scan in the `Delegation` tab (`?tab=delegation`) that originated from a `modelAgentRuns` execution, they should be able to jump straight to that run's `Agent run` detail modal in one click.

**Why this priority**: Completes the two-way navigation loop between Delegation alerts/scans and Model Agent runs.

**Independent Test**: Open `/dashboard/model-agents?tab=delegation`, open a scan or alert that has `modelAgentRunId`, click `Inspect Model Run`, and confirm the workspace switches to `?tab=runs` (or opens the `Agent run` modal directly) with that run loaded.

**Acceptance Scenarios**:

1. **Given** a `delegationAlerts` item or `Monitored Proxy Activity` scan item with a non-null `modelAgentRunId`, **When** viewed in the `Delegation` tab or its detail modal, **Then** an `Inspect Model Run` action is shown and clicking it opens the corresponding `Agent run` detail modal.

---

### Edge Cases

- **Legacy `modelAgentRuns` rows**: Existing rows created before migration `006` have `NULL` for `delegationStatus`, `delegationSummary`, and `riskMeta`. The UI and API MUST treat `NULL` gracefully as untracked (`—`) without throwing JSON parse errors.
- **`modelAgentAutoTrack = false`**: When chat auto-tracking is disabled, `getModelAgentTrace()` returns `undefined`. Passive proxy scanning (`Monitored Proxy Activity`), `delegationAlerts`, and `High-Risk Triage Floor` in the `Delegation` tab MUST continue working independently without requiring `modelAgentRuns`.
- **`delegationMonitor.enabled = false`**: Traced runs record `delegationStatus: "disabled"` and emit zero alerts.
- **Secret redaction**: Any `delegationSummary` or `riskMeta` stored in `modelAgentRuns` MUST pass through `redactDelegationText` / `redactStringArray` before persistence so API keys or tokens in tool snippets or targets never leak to SQLite or SSE.
- **Next.js webpack split bundles**: `globalThis.__9routerDelegationAlertSink`, `globalThis.__9routerDelegationDedupCache`, `globalThis.__9routerDelegationScanState`, and `globalThis.__modelAgentTraceAls` MUST remain on `globalThis` so `instrumentation.js`, `/v1/*`, `/api/model-agents/*`, and `/api/delegation/*` share live state in standalone builds.
- **Combo retry attempts**: When a smart combo retries across multiple member models within a single `chat.js` invocation, `delegationSummary` updates idempotently on the single `modelAgentRuns` row and `riskMeta` retains the high-risk floor assessment.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST consolidate the Sidebar `Agents` navigation so a single `Model Agents` entry (`/dashboard/model-agents`) represents both Model Agents and Delegation, retaining the live unacknowledged alert badge.
- **FR-002**: System MUST redirect `/dashboard/delegation` to `/dashboard/model-agents?tab=delegation` to preserve backward compatibility for existing links and bookmarks.
- **FR-003**: System MUST provide a URL-synchronized two-tab workspace (`?tab=runs` | `?tab=delegation`) on `/dashboard/model-agents` using the shared `SegmentedControl` component.
- **FR-004**: System MUST add additive SQLite schema columns (`modelAgentRuns.delegationStatus`, `modelAgentRuns.delegationSummary`, `modelAgentRuns.riskMeta`, and `delegationAlerts.modelAgentRunId` with an index) via migration `006` (`SCHEMA_VERSION = 13`) compatible with all 4 SQLite drivers.
- **FR-005**: System MUST expose `recordAndEmitDelegationRedFlags` in `open-sse/services/delegationDetector.js` returning both `{ emitted, scanEntry }` while keeping `emitDelegationRedFlags` backward-compatible with existing callers and maintaining zero `src/` imports in `open-sse/`.
- **FR-006**: System MUST correlate `chat.js` passive delegation scans (`delegationStatus`, redacted `delegationSummary`) and `systemoneRouter.js` Jev risk triage (`riskMeta`) onto the active `modelAgentTrace` run row strictly fail-open.
- **FR-007**: System MUST pass `modelAgentRunId` from the active trace context into `delegationAlerts` records created by the alert sink.
- **FR-008**: System MUST include `delegationStatus`, `delegationSummary`, and `riskMeta` in `GET /api/model-agents/runs`, `GET /api/model-agents/runs/[id]` (plus `delegationAlerts`), and `GET /api/model-agents/stream` (including those fields in the SSE change-detection stamp).
- **FR-009**: System MUST surface `delegationStatus` and `riskMeta` badges/rings on `AgentGraph`, a `Guardrail` column and quick filters (`All`, `Flagged`, `High Risk`, `Chat`, `Agent`) in the `Recent runs` table, and a **Delegation & Risk** panel with inline `Acknowledge` in the `Agent run` detail modal.
- **FR-010**: System MUST display `modelAgentRunId` cross-links (`Inspect Model Run`) on correlated alerts and proxy scans in the `Delegation` tab.

### Key Entities

- **ModelAgentRun (`modelAgentRuns`)**: Represents a single model-agent execution or auto-tracked chat request; extended with `delegationStatus` (`clean` | `flagged` | `disabled` | `null`), `delegationSummary` (JSON), and `riskMeta` (JSON).
- **DelegationAlert (`delegationAlerts`)**: Represents a persisted red-flag event (`error-loop`, `scope-drift`, `mcp-policy-denied`); extended with nullable `modelAgentRunId` referencing `modelAgentRuns.id`.
- **ProxyScanEntry (`__9routerDelegationScanState`)**: In-memory ring-buffer entry for each scanned `/v1/*` request; extended with nullable `modelAgentRunId`.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of traced `/v1/*` chat requests with `modelAgentAutoTrack=true` (or `x-9r-model-agent-run`) persist `delegationStatus` and (when Jev routes) `riskMeta` onto their `modelAgentRuns` row with zero added request failures.
- **SC-002**: 100% of `delegationAlerts` triggered inside a traced run record a non-null `modelAgentRunId` and appear inside `GET /api/model-agents/runs/[id]`.
- **SC-003**: `/dashboard/delegation` redirects to `/dashboard/model-agents?tab=delegation` with HTTP 307/308 or Next.js `redirect`, and `/dashboard/model-agents` renders both tabs without console/hydration errors.
- **SC-004**: All targeted Vitest unit/DB suites, ESLint checks on changed files, `tests/__baseline__/verify-no-regression.mjs`, and `npm run build` pass cleanly.

## Assumptions

- Existing `modelAgentRuns` and `delegationAlerts` tables are already present at `SCHEMA_VERSION = 12` (migration `005-bounded-delegation.js`).
- `SCHEMA_VERSION` advances from `12` to `13` with an additive-only migration `006-unified-model-agents-delegation.js` (no destructive column drops or data rewrites).
- Standalone `CLI Agents` (`/dashboard/cli-agents`) remains its own Sidebar page for local CLI workspace runs (`claude`, `goose`, `codex`) and is still reachable from the `Delegation` tab's `Launch Bounded Run` button.
