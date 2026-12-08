# Implementation Plan: Unified Model Agents & Delegation

**Branch**: `011-unified-model-agents-delegation` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)  
**Input**: Feature specification from `/specs/011-unified-model-agents-delegation/spec.md`

## Summary

Merge **Model Agents** and **Bounded Agent Delegation** both visually (unified tabbed workspace on `/dashboard/model-agents`, single Sidebar item with alert badge, `/dashboard/delegation` redirect) and at the data layer (Option 2: correlate `modelAgentRuns` with `delegationStatus`, `delegationSummary`, and Jev `riskMeta`, link `delegationAlerts.modelAgentRunId`, surface inline guardrail/risk indicators in `AgentGraph`, `Recent runs`, and the `Agent run` modal, and provide bidirectional cross-links).

## Technical Context

**Language/Version**: JavaScript (ES Modules, Node.js `>= 22.5`) + React 19 / Next.js 16.5.0 (webpack standalone)  
**Primary Dependencies**: Existing Next.js, Tailwind CSS, `@/shared/components` (`SegmentedControl`, `Modal`, `Badge`, `Card`, `Button`, `Toggle`), SQLite adapter (`bun:sqlite` → `better-sqlite3` → `node:sqlite` → `sql.js`) — **zero new npm dependencies**  
**Storage**: SQLite (`DATA_DIR/db/data.sqlite`, `SCHEMA_VERSION = 13` via additive migration `006`) + `globalThis`-backed in-memory ring buffer (`__9routerDelegationScanState`)  
**Testing**: Vitest (`cd tests && npx vitest run ...`), ESLint (`npx eslint ...`), baseline regression (`node tests/__baseline__/verify-no-regression.mjs`)  
**Target Platform**: Local & self-hosted Node.js / macOS / Linux server (`:20128` standalone)  
**Project Type**: Full-stack Next.js App Router + `open-sse/` routing engine  
**Performance Goals**: `< 1 ms` overhead per `/v1/*` request (async fire-and-forget SQLite updates via `AsyncLocalStorage`, no extra upstream calls)  
**Constraints**: Strictly fail-open on all trace/DB writes; zero `src/` imports inside `open-sse/`; zero new dependencies; secret redaction on all persisted summaries  
**Scale/Scope**: 100-item in-memory scan ring buffer, 50–100 recent runs in UI/SSE, additive columns on `modelAgentRuns` and `delegationAlerts`

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine**: PASS — `open-sse/services/delegationDetector.js` remains pure with zero `src/` imports; ALS trace correlation lives strictly in `src/lib/modelAgent/requestTrace.js`, `src/sse/handlers/chat.js`, and `src/sse/services/systemoneRouter.js`.
- **II. Format Fidelity Through Translators**: PASS — No translator behavior or format conversion is altered.
- **III. Fail-Open, Degrade Gracefully**: PASS — Every `attachRunDelegationMeta`, `attachRunRiskMeta`, `createDelegationAlert`, and `recordAndEmitDelegationRedFlags` call is wrapped in `.catch(() => {})` / `try/catch`; `/v1/*` requests never fail due to tracking or DB errors.
- **IV. Config-Driven, Never Hardcoded**: PASS — Reuses existing `delegationMonitor` settings, `SCHEMA_VERSION` + additive migration `006`, and existing UI primitives. Zero new npm dependencies.
- **V. Evidence-Verified Change**: PASS — Verified via targeted Vitest unit/DB suites, ESLint, `verify-no-regression.mjs`, `npm run build` standalone bundle check, and live validation on `:20128`.

## Project Structure

### Documentation (this feature)

```text
specs/011-unified-model-agents-delegation/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── tasks.md
├── checklists/
│   └── requirements.md
└── contracts/
    └── unified-agents-delegation-api.md
```

### Source Code (repository root)

```text
open-sse/
└── services/
    └── delegationDetector.js                     # Add recordAndEmitDelegationRedFlags + modelAgentRunId in scanEntry

src/
├── instrumentation.js                            # Pass ctx?.modelAgentRunId into createDelegationAlert
├── lib/
│   ├── db/
│   │   ├── schema.js                             # Bump SCHEMA_VERSION 12 -> 13 + additive columns
│   │   ├── migrations/
│   │   │   ├── 006-unified-model-agents-delegation.js
│   │   │   └── index.js                          # Register m006
│   │   └── repos/
│   │       ├── modelAgentRunsRepo.js             # Serialize/deserialize delegationStatus, delegationSummary, riskMeta
│   │       └── delegationAlertsRepo.js           # Persist/filter modelAgentRunId
│   └── modelAgent/
│       └── requestTrace.js                       # Add attachRunDelegationMeta() & attachRunRiskMeta() via ALS
├── sse/
│   ├── handlers/
│   │   └── chat.js                               # Pass modelAgentRunId to detector & attach delegation meta to run
│   └── services/
│       └── systemoneRouter.js                    # Attach riskMeta to traced run on Jev route decision
├── shared/
│   └── components/
│       └── Sidebar.js                            # Merge Model Agents & Delegation into single Model Agents nav item
└── app/
    ├── api/
    │   ├── model-agents/
    │   │   ├── stream/route.js                   # Include delegationStatus & riskMeta in SSE change stamp
    │   │   └── runs/[id]/route.js                # Return linked delegationAlerts alongside run
    │   └── delegation/
    │       └── overview/route.js                 # Pass through modelAgentRunId on alerts & scans
    └── (dashboard)/dashboard/
        ├── delegation/
        │   ├── page.js                           # Server redirect -> /dashboard/model-agents?tab=delegation
        │   └── DelegationDashboardClient.js      # Accept embedded/cross-link props (onInspectModelRun)
        └── model-agents/
            ├── page.js                           # Server wrapper / render UnifiedAgentsClient
            ├── UnifiedAgentsClient.js            # URL-synced 2-tab shell (?tab=runs | ?tab=delegation)
            ├── ModelAgentsClient.js              # Guardrail column, filters, Delegation & Risk modal section
            └── AgentGraph.js                     # Visual ring/badge for flagged & high-risk runs

tests/
└── unit/
    ├── model-agent-delegation-link.test.js       # ALS correlation, DB roundtrip, redaction, SSE stamp
    ├── delegation-detector.test.js               # recordAndEmitDelegationRedFlags + modelAgentRunId
    └── delegation-e2e-db.test.js                 # Update SCHEMA_VERSION expectation 12 -> 13 + alert linking
```

**Structure Decision**: Keep existing App Router layout (`src/app/(dashboard)/dashboard/*`) and `open-sse/` engine separation intact, reusing `ModelAgentsClient.js` and `DelegationDashboardClient.js` inside a thin `UnifiedAgentsClient.js` tab shell rather than rewriting either component from scratch.

## Complexity Tracking

No Constitution violations. All additions are additive, fail-open, and dependency-free.
