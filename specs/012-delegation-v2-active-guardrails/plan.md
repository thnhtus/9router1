# Implementation Plan: Delegation v2 — Active Guardrails, Shell Inspection & Intent-Aware Triage

**Branch**: `012-delegation-v2-active-guardrails` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)  
**Input**: Feature specification from `/specs/012-delegation-v2-active-guardrails/spec.md`

## Summary

Upgrade Bounded Agent Delegation to v2 across three high-ROI areas without adding any SQLite migrations or npm dependencies:
1. **Bash/Shell Inspection & Normalized Error Hashing** in `open-sse/services/delegationDetector.js` (`shell-danger` alerts, shell sensitive-path `scope-drift`, and volatile token stripping in `normalizeErrorLine`).
2. **Intent-Aware Risk Triage & Once-Per-Request Scanning**: distinguish read-only Q&A/planning from mutating/destructive tasks in `open-sse/services/delegationRisk.js`, and move `recordAndEmitDelegationRedFlags` out of `handleSingleModelChat`'s `while (true)` account-retry loop into `dispatchChat` (using a request-scoped `WeakMap`).
3. **Opt-In Active Loop-Breaker Nudge & Auto-Escalation**: extend `settings.delegationMonitor` with `loopBreakerNudge`, `autoEscalateOnLoop`, and `escalationModel`; append `[Delegation Loop-Breaker]` to `promptInstructionsText`; floor smart combos at `L4` (or route a single turn to `escalationModel` after `enforceKeyAccess`); surface `shell-danger` and `nudged`/`escalated` badges in the UI.

## Technical Context

**Language/Version**: JavaScript (ES Modules, Node.js `>= 22.5`) + React 19 / Next.js 16.5.0 (webpack standalone)  
**Primary Dependencies**: Existing Next.js, `@/shared/components`, SQLite JSON `settings` store — **zero new npm dependencies**  
**Storage**: Existing `settings` (`delegationMonitor` JSON), `delegationAlerts` (`alertType` TEXT supports `"shell-danger"`), `modelAgentRuns` (`delegationSummary.interventions`), and `globalThis.__9routerDelegationScanState`  
**Testing**: Vitest (`cd tests && npx vitest run ...`), ESLint (`npx eslint ...`)  
**Target Platform**: Local & self-hosted Node.js / macOS / Linux server (`:20128` standalone)  
**Project Type**: Full-stack Next.js App Router + `open-sse/` routing engine  
**Constraints**: Zero `src/` imports in `open-sse/`; strictly fail-open; zero DB migrations; enforce `enforceKeyAccess` on `escalationModel`

## Constitution Check

- **I. Provider-Agnostic Engine**: PASS — `open-sse/services/delegationDetector.js` and `open-sse/services/delegationRisk.js` remain pure JS with zero `src/` imports.
- **II. Format Fidelity Through Translators**: PASS — Loop-breaker nudge uses existing `promptInstructionsText` channel handled identically by all translators.
- **III. Fail-Open, Degrade Gracefully**: PASS — All shell parsing, intent detection, nudge injection, and escalation checks are fail-open (`try/catch`, never reject `/v1/*` requests).
- **IV. Config-Driven, Never Hardcoded**: PASS — Active interventions are opt-in via `settings.delegationMonitor`, validated in `PATCH /api/settings`.
- **V. Evidence-Verified Change**: PASS — Verified via Vitest, ESLint, `npm run build` standalone check, and `:20128`.

## Project Structure

### Documentation (this feature)

```text
specs/012-delegation-v2-active-guardrails/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── tasks.md
├── checklists/
│   └── requirements.md
└── contracts/
    └── delegation-v2-api.md
```

### Source Code (repository root)

```text
open-sse/
└── services/
    ├── delegationDetector.js                 # Shell rules, shell sensitive writes, normalizeErrorLine, interventions
    └── delegationRisk.js                     # Intent-aware assessDelegationRisk (read-only vs write/destructive)

src/
├── lib/
│   ├── db/repos/settingsRepo.js              # Defaults: loopBreakerNudge, autoEscalateOnLoop, escalationModel
│   └── modelAgent/requestTrace.js            # Persist interventions in delegationSummary
├── sse/
│   ├── handlers/chat.js                      # Once-per-request scan in dispatchChat + nudge + escalation
│   └── services/systemoneRouter.js           # forceMinLevel & escalationReason support in evaluateSystemOneRoute
└── app/
    ├── api/
    │   ├── settings/route.js                 # Validate loopBreakerNudge, autoEscalateOnLoop, escalationModel
    │   └── delegation/overview/route.js      # alertsByType["shell-danger"], sanitize scan interventions
    └── (dashboard)/dashboard/
        ├── delegation/DelegationDashboardClient.js  # shell-danger filter, Thresholds controls, intervention badges
        ├── agents/page.js                    # shell-danger filter + Thresholds controls
        └── model-agents/ModelAgentsClient.js # Show nudged/escalated badges in Delegation & Risk modal

tests/unit/
├── delegation-detector.test.js               # Shell danger, sensitive shell writes, normalized error hashing
├── delegation-risk.test.js                   # Read-only vs mutating/destructive intent tests
└── delegation-v2-active.test.js              # Once-per-request scan, loopBreakerNudge, autoEscalateOnLoop, settings validation
```

## Complexity Tracking

No Constitution violations. Zero new dependencies and zero DB migrations.
