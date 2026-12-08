# Tasks: Delegation v2 — Active Guardrails, Shell Inspection & Intent-Aware Triage

**Input**: Design documents from `/specs/012-delegation-v2-active-guardrails/`  
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/delegation-v2-api.md](./contracts/delegation-v2-api.md), [quickstart.md](./quickstart.md)

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Setup & Settings Config

- [x] T001 Add `loopBreakerNudge: false`, `autoEscalateOnLoop: false`, and `escalationModel: ""` defaults to `delegationMonitor` in `src/lib/db/repos/settingsRepo.js`
- [x] T002 [P] Validate `delegationMonitor.loopBreakerNudge` (boolean), `autoEscalateOnLoop` (boolean), and `escalationModel` (string ≤ 200 chars) in `src/app/api/settings/route.js`

---

## Phase 2: User Story 2 — Bash/Shell Inspection & Normalized Error Hashing (Priority: P1)

- [x] T003 [US2] Add `SHELL_TOOLS`, `DANGEROUS_SHELL_RULES`, and `extractShellMutationTargets` to inspect `bash`/`sh`/`shell`/`run_command`/`execute_command`/`terminal`/`exec` calls for destructive commands (`shell-danger`, `severity: "high"`) and sensitive-path writes (`scope-drift`) in `open-sse/services/delegationDetector.js`
- [x] T004 [US2] Add `normalizeErrorLine(text)` stripping timestamps, UUIDs, PIDs, hex tokens, tmp paths, and `:line:col` before SHA-1 hashing in `open-sse/services/delegationDetector.js`
- [x] T005 [P] [US2] Add `interventions` field and `recordScanIntervention(scanId, patch)` helper on `globalThis.__9routerDelegationScanState` (keeping zero `src/` imports) in `open-sse/services/delegationDetector.js`
- [x] T006 [P] [US2] Add unit tests for `shell-danger`, shell sensitive-path `scope-drift`, and normalized timestamp/PID/line-number error hashing in `tests/unit/delegation-detector.test.js`

---

## Phase 3: User Story 3 — Intent-Aware Risk Triage & Once-Per-Request Scan (Priority: P1)

- [x] T007 [US3] Update `assessDelegationRisk(text)` in `open-sse/services/delegationRisk.js` with `DESTRUCTIVE_EXEC_PATTERN`, `MUTATING_INTENT_PATTERN`, and `READ_ONLY_INTENT_PATTERN` (English + Vietnamese) returning `intent: "read-only" | "write"` and downgrading pure read-only queries to `medium` (`minLevel: 2`)
- [x] T008 [P] [US3] Add unit tests for Vietnamese/English read-only vs mutating/destructive prompts in `tests/unit/delegation-risk.test.js`
- [x] T009 [US3] Move `recordAndEmitDelegationRedFlags` out of `handleSingleModelChat`'s `while (true)` account-retry loop into `dispatchChat` (cached per `request` in a `WeakMap`) in `src/sse/handlers/chat.js`

---

## Phase 4: User Story 1 — Active Loop-Breaker Nudge & Auto-Escalation (Priority: P1)

- [x] T010 [US1] Extend `resolveSmartChoice` / `evaluate` in `src/sse/services/systemoneRouter.js` to accept optional `forceMinLevel` and `escalationReason`, apply `Math.max(route.level, forceMinLevel)`, and record `escalatedBy` in `json._formula` and `attachRunRiskMeta`
- [x] T011 [US1] Wire `delegationMonitor.loopBreakerNudge` into `promptInstructionsText` and `delegationMonitor.autoEscalateOnLoop` into `resolveSmartChoice` (`forceMinLevel: 4`) or single-turn `escalationModel` override (guarded by `enforceKeyAccess` and self-escalation check), calling `recordScanIntervention` and updating `attachRunDelegationMeta` in `src/sse/handlers/chat.js`
- [x] T012 [P] [US1] Include `interventions` in `attachRunDelegationMeta` inside `src/lib/modelAgent/requestTrace.js`
- [x] T013 [P] [US1] Write unit tests in `tests/unit/delegation-v2-active.test.js` covering loop-breaker nudge, `autoEscalateOnLoop`, `enforceKeyAccess` guard, once-per-request scan behavior, and `PATCH /api/settings` validation

---

## Phase 5: Dashboard UI & Verification Gates

- [x] T014 [P] Update `src/app/api/delegation/overview/route.js` (`alertsByType["shell-danger"]` and sanitized `interventions` on scans)
- [x] T015 [P] Add `shell-danger` filter, `Loop-breaker nudge` / `Auto-escalate on loop` / `Escalation model` controls in Thresholds, and `nudged` / `escalated` badges on scans & scan modal in `src/app/(dashboard)/dashboard/delegation/DelegationDashboardClient.js` and `src/app/(dashboard)/dashboard/agents/page.js`
- [x] T016 [P] Surface `nudged` / `escalated` intervention badges in the **Delegation & Risk** modal section of `src/app/(dashboard)/dashboard/model-agents/ModelAgentsClient.js`
- [x] T017 Run targeted Vitest suites (`delegation-detector`, `delegation-risk`, `delegation-v2-active`, `model-agent-delegation-link`, `delegation-e2e-db`)
- [x] T018 Run ESLint on all touched files and verify zero `src/` imports in `open-sse/services/delegation*.js`
- [x] T019 Run `npm run build` and verify standalone bundle retains `globalThis` singletons and new logic
- [x] T020 Execute live validation scenarios from `quickstart.md` against `:20128`
