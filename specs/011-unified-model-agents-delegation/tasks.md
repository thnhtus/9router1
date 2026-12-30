# Tasks: Unified Model Agents & Delegation

**Input**: Design documents from `/specs/011-unified-model-agents-delegation/`  
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/unified-agents-delegation-api.md](./contracts/unified-agents-delegation-api.md), [quickstart.md](./quickstart.md)

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: Which user story this task belongs to (`[US1]`–`[US4]`)

---

## Phase 1: Setup & Schema Migration

- [X] T001 Bump `SCHEMA_VERSION` from `12` to `13` and add `modelAgentRuns` (`delegationStatus`, `delegationSummary`, `riskMeta`) + `delegationAlerts` (`modelAgentRunId`, `idx_da_run`) in `src/lib/db/schema.js`
- [X] T002 [P] Create additive SQLite migration `src/lib/db/migrations/006-unified-model-agents-delegation.js` (version `6`, name `"unified-model-agents-delegation"`) and register it in `src/lib/db/migrations/index.js`

---

## Phase 2: Foundational (Repositories & Pure Engine Helper)

- [X] T003 [P] Extend `src/lib/db/repos/modelAgentRunsRepo.js` to serialize/deserialize `delegationStatus`, `delegationSummary`, and `riskMeta` (allowing updates via `updateModelAgentRun`)
- [X] T004 [P] Extend `src/lib/db/repos/delegationAlertsRepo.js` to persist `modelAgentRunId`, support `listDelegationAlerts({ modelAgentRunId })`, and map `modelAgentRunId` in `rowToAlert`
- [X] T005 [P] Add `recordAndEmitDelegationRedFlags(context, body, config)` returning `{ emitted, scanEntry }` (recording `modelAgentRunId: context?.modelAgentRunId || null` in `scanEntry`) while keeping `emitDelegationRedFlags` backward-compatible in `open-sse/services/delegationDetector.js`

**Checkpoint**: Schema, repos, and pure engine helper ready.

---

## Phase 3: User Story 2 — Deep Data Correlation (Priority: P1) 🎯

**Goal**: Automatically correlate traced `modelAgentRuns` with passive delegation scans, Jev risk triage, and persisted `delegationAlerts` (strictly fail-open).  
**Independent Test**: `cd tests && npx vitest run unit/model-agent-delegation-link.test.js`

- [X] T006 [US2] Add `attachRunDelegationMeta(summary)` and `attachRunRiskMeta(riskMeta)` helpers (using `redactDelegationText` / `redactStringArray`, strictly fail-open) in `src/lib/modelAgent/requestTrace.js`
- [X] T007 [US2] Wire `modelAgentRunId = getModelAgentTrace()?.runId || null` into `recordAndEmitDelegationRedFlags` and call `attachRunDelegationMeta(scanEntry)` in `src/sse/handlers/chat.js`
- [X] T008 [US2] Forward `ctx?.modelAgentRunId || null` into `createDelegationAlert` inside `src/instrumentation.js`
- [X] T009 [US2] Call `attachRunRiskMeta(...)` when `riskAssessment` is evaluated in `src/sse/services/systemoneRouter.js`
- [X] T010 [P] [US2] Extend `src/app/api/model-agents/stream/route.js` SSE change stamp with `delegationStatus` and `riskMeta`, extend `src/app/api/model-agents/runs/[id]/route.js` to return linked `delegationAlerts`, and ensure `src/app/api/delegation/overview/route.js` preserves `modelAgentRunId`
- [X] T011 [P] [US2] Write unit tests in `tests/unit/model-agent-delegation-link.test.js` covering ALS correlation, `delegationAlerts.modelAgentRunId`, `riskMeta` persistence, secret redaction, and fail-open behavior, and update `tests/unit/delegation-detector.test.js` + `tests/unit/delegation-e2e-db.test.js` (`SCHEMA_VERSION = 13`)

---

## Phase 4: User Story 1 — Unified Navigation & Tabbed Workspace (Priority: P1)

**Goal**: Single `Model Agents` Sidebar item with alert badge, 2-tab workspace (`?tab=runs` | `?tab=delegation`), and `/dashboard/delegation` redirect.  
**Independent Test**: Open `/dashboard/delegation` → redirects to `/dashboard/model-agents?tab=delegation`; switch tabs and inspect Sidebar.

- [X] T012 [US1] Create `src/app/(dashboard)/dashboard/model-agents/UnifiedAgentsClient.js` using `SegmentedControl` synced to `?tab=runs|delegation` and update `src/app/(dashboard)/dashboard/model-agents/page.js`
- [X] T013 [P] [US1] Replace `src/app/(dashboard)/dashboard/delegation/page.js` with `redirect("/dashboard/model-agents?tab=delegation")`
- [X] T014 [P] [US1] Merge `Model Agents` and `Delegation` into a single `/dashboard/model-agents` entry in `src/shared/components/Sidebar.js` keeping the unacknowledged alert badge

---

## Phase 5: User Story 3 — Inline Delegation & Risk Visibility in Runs Tab (Priority: P2)

**Goal**: Surface `delegationStatus` and `riskMeta` directly in `AgentGraph`, `Recent runs` table, and `Agent run` detail modal.  
**Independent Test**: Trigger a flagged/high-risk run and inspect `AgentGraph`, table filters, and modal **Delegation & Risk** section.

- [X] T015 [US3] Highlight `delegationStatus === "flagged"` and `riskMeta.risk === "high"` nodes with status ring/badge in `src/app/(dashboard)/dashboard/model-agents/AgentGraph.js`
- [X] T016 [US3] Add `Guardrail` column, quick filters (`All`, `Flagged`, `High Risk`, `Chat`, `Agent`), and **Delegation & Risk** modal section (with linked alerts, inline `Acknowledge`, and `View in Delegation tab` callback) in `src/app/(dashboard)/dashboard/model-agents/ModelAgentsClient.js`

---

## Phase 6: User Story 4 — Bidirectional Cross-Linking (Priority: P3)

**Goal**: Jump from correlated alerts or proxy scans in the `Delegation` tab straight to the originating `Agent run` modal.  
**Independent Test**: Click `Inspect Model Run` on a correlated alert/scan in `?tab=delegation` and confirm it opens the run modal.

- [X] T017 [US4] Accept optional `onInspectModelRun(runId)` prop in `src/app/(dashboard)/dashboard/delegation/DelegationDashboardClient.js` and render `Inspect Model Run` action in alert/scan rows and detail modals whenever `modelAgentRunId` is present
- [X] T018 [US4] Wire `onInspectModelRun` and `onOpenDelegationTab` callbacks between `DelegationDashboardClient` and `ModelAgentsClient` inside `src/app/(dashboard)/dashboard/model-agents/UnifiedAgentsClient.js`

---

## Phase 7: Verification Gates

- [X] T019 Run targeted Vitest suites (`model-agent-delegation-link`, `delegation-detector`, `delegation-e2e-db`, `delegation-contract`, `delegation-risk`, `mcp-scope-policy`, `workspace-guard`)
- [X] T020 Run ESLint on all modified files, verify zero `src/` imports in `open-sse/services/delegationDetector.js`, and run `node tests/__baseline__/verify-no-regression.mjs`
- [X] T021 Run `npm run build` and verify standalone bundle retains `globalThis` singletons (`__9routerDelegationAlertSink`, `__9routerDelegationScanState`, `__modelAgentTraceAls`)
- [x] T022 Execute live validation scenarios from `quickstart.md` against `:20128` *(verified 2026-12-30: `/dashboard/delegation` -> `/dashboard/model-agents?tab=delegation` redirect + tab switch, `GET /api/model-agents/runs` & `GET /api/delegation/overview` `200`; destructive setting toggles skipped on live instance)*
