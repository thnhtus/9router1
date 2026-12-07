# Implementation Plan: Bounded Agent Delegation

**Branch**: `007-bounded-agent-delegation` | **Date**: 2026-12-07 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/007-bounded-agent-delegation/spec.md`

## Summary

Introduce **Bounded Agent Delegation** into 9Router across two cleanly separated architectural layers:
- **Enforce Layer (CLI Agents & Opt-In MCP Profiles):** Extend `src/lib/agentRunner/` with structured 5-part Delegation Contracts (`Goal`, `In-Scope`, `Out-of-Scope`, `Constraints`, `Ambiguity Protocol`), delegation levels (`full` / `partial` / `advise-only`) mapped to per-agent execution postures, pre-run git/dirty-file baseline snapshots (`workspaceGuard.js`), glob scope classification (`scopeMatcher.js`), real per-file diff verification & selective per-file rollback, mid-run workspace monitoring, and soft-interrupt with session continuation (plus transparent degradation for unsupported agents). Add opt-in `scopePolicy` enforcement in `src/lib/mcp/hubManager.js` (covering both direct `tools/call` and Code Mode `callToolExposed`).
- **Assist & Observe Layer (Fail-Open Gateway & Dashboard):** Add pure, zero-`src/`-import `open-sse/services/delegationDetector.js` (passive error-loop & scope-drift detection wired via async sink in `src/sse/handlers/chat.js`), `open-sse/services/delegationRisk.js` (risk-aware triage floor in `src/sse/services/systemoneRouter.js`), built-in delegation instruction presets in `/dashboard/prompt-instructions`, and live alert visibility on `/dashboard/agents`.

## Technical Context

**Language/Version**: JavaScript (ESM, Node `>= 22.5`, Next.js `16.4.6` App Router, React `19.2.4`)  
**Primary Dependencies**: None new (Node built-ins `node:child_process`, `node:fs`, `node:path`, `node:crypto`; existing `src/lib/db/`, `open-sse/translator/schema/`, `src/lib/mcp/`)  
**Storage**: SQLite (`SCHEMA_VERSION` `11` → `12`, migration `005-bounded-delegation.js` + `src/lib/db/schema.js`) with `agentRuns` & `mcpProfiles` additive columns, new `agentRunInterventions` & `delegationAlerts` tables, `settings` JSON (`delegationMonitor`, `promptInstructions`), and `<DATA_DIR>/delegation-baselines/<runId>/` for pre-existing dirty file snapshots (`0o600`)  
**Testing**: Vitest (`cd tests && npx vitest run <path>`), ESLint (`npx eslint <changed-files>`), `node tests/__baseline__/verify-no-regression.mjs`  
**Target Platform**: macOS / Linux local & self-hosted server (port `20128`)  
**Project Type**: Web dashboard + local agent/MCP host (`src/`) + standalone provider-agnostic SSE engine (`open-sse/`)  
**Performance Goals**: Passive proxy red-flag detection `< 2ms` synchronous overhead; workspace baseline/diff checks non-blocking on request threads; mid-run workspace poll non-overlapping at `3s` interval  
**Constraints**: `open-sse/` MUST NOT import from `src/`; all proxy/routing hooks MUST be fail-open; `shell: false` on all subprocesses; all paths validated against `resolveSafeCwd`; secrets redacted before persistence; upstream `decolua/9router` mergeability preserved  
**Scale/Scope**: Single-node process; `MAX_PROMPT_CHARS` raised to `24000`; dirty baseline snapshots capped at `512 KiB`/file; `delegationAlerts` auto-pruned after `14` days; `MAX_CONCURRENCY` bounded by existing runner limits

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine** — **PASS.** Pure detection (`open-sse/services/delegationDetector.js`) and risk assessment (`open-sse/services/delegationRisk.js`) live in `open-sse/` with zero `src/` imports. `src/sse/handlers/chat.js` injects an async alert sink via `installDelegationAlertSink()`, and `src/sse/services/systemoneRouter.js` calls `assessDelegationRisk()`.
- **II. Format Fidelity Through Translators** — **PASS.** `delegationDetector.js` inspects `messages` / `input` / `contents` using constants from `open-sse/translator/schema/` (`ROLE`, `CLAUDE_BLOCK`, `OPENAI_BLOCK`, `RESPONSES_ITEM`) and never mutates request/response payloads or translators.
- **III. Fail-Open, Degrade Gracefully** — **PASS.** Passive proxy detection and risk triage catch all errors and degrade to no-op. Local runners lacking soft-interrupt (`devin`, `goose`) or non-git workspaces degrade cleanly with explicit capability notices.
- **IV. Config-Driven, Never Hardcoded** — **PASS.** Thresholds (`loopThreshold`, `maxDistinctFiles`, `sensitivePathPatterns`, `retentionDays`) live in `settings.delegationMonitor`; per-agent capabilities are declared in `AGENT_RUNNERS`; built-in presets are data-driven in `src/lib/delegationPresets.js`; zero new npm dependencies.
- **V. Evidence-Verified Change (NON-NEGOTIABLE)** — **PASS.** Verification uses targeted Vitest unit suites, `npx eslint`, `tests/__baseline__/verify-no-regression.mjs`, and live checks against the already-running `:20128` instance.
- **Platform & Security Constraints** — **PASS.** Uses `src/lib/db/` driver-agnostic SQLite (`SCHEMA_VERSION` bumped `11` → `12`), cookie auth + `force-dynamic` on new routes, `shell: false` + `resolveSafeCwd`, and secret redaction via `src/lib/mcp/secretStore.js` + `src/lib/agentRunner/redact.js`.

**Post-Phase-1 Re-check**: All gates remain **PASS**; zero violations; Complexity Tracking remains empty.

## Project Structure

### Documentation (this feature)

```text
specs/007-bounded-agent-delegation/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── checklists/
│   └── requirements.md
└── contracts/
    ├── cli-agents-delegation-api.md
    └── delegation-monitoring-and-policy-api.md
```

### Source Code (repository root)

```text
open-sse/
└── services/
    ├── delegationDetector.js                 # NEW: passive error-loop & scope-drift detector (zero src/ imports)
    └── delegationRisk.js                     # NEW: reversibility/blast-radius risk scorer for routing triage

src/
├── instrumentation.js                        # Wire delegation alert sink on server boot
├── lib/
│   ├── delegationPresets.js                  # NEW: built-in Checkpoint Summary, Ambiguity & Scope presets
│   ├── agentRunner/
│   │   ├── agents.js                         # Extend AGENT_RUNNERS with capabilities, posture flags, MAX_PROMPT_CHARS=24000
│   │   ├── automations.js                    # Add "delegation-alert" to AUTOMATION_TRIGGERS
│   │   ├── contract.js                       # NEW: 5-part contract validation & deterministic prompt compiler
│   │   ├── redact.js                         # NEW: secret redaction helper for diffs, logs & state reports
│   │   ├── runner.js                         # Baseline capture, workspace lock, 3s monitor, stream-json & soft-interrupt
│   │   ├── scopeMatcher.js                   # NEW: POSIX glob matcher (outOfScope always wins over inScope)
│   │   └── workspaceGuard.js                 # NEW: git baseline, dirty-file snapshots, real diff & selective rollback
│   ├── mcp/
│   │   ├── hubManager.js                     # Enforce opt-in scopePolicy in direct tools/call & Code Mode callToolExposed
│   │   └── scopePolicy.js                    # NEW: ToolScopePolicy validator & argument path evaluator
│   └── db/
│       ├── schema.js                         # Bump SCHEMA_VERSION 11→12; extend agentRuns/mcpProfiles; add interventions/alerts
│       ├── migrations/
│       │   ├── index.js                      # Register 005-bounded-delegation
│       │   └── 005-bounded-delegation.js     # NEW: additive schema migration
│       └── repos/
│           ├── agentRunsRepo.js              # Persist contract, level, baseline, diffSummary, sessionRef, parentRunId
│           ├── agentInterventionsRepo.js     # NEW: CRUD for agentRunInterventions
│           ├── delegationAlertsRepo.js       # NEW: CRUD, ack & retention pruning for delegationAlerts
│           ├── mcpProfilesRepo.js            # Validate & persist scopePolicy JSON
│           └── settingsRepo.js               # Default delegationMonitor config
├── sse/
│   ├── handlers/chat.js                      # Call fail-open emitDelegationRedFlags() on multi-turn tool requests
│   └── services/systemoneRouter.js           # Integrate assessDelegationRisk() floor into Jev triage
└── app/
    ├── api/
    │   ├── cli-agents/
    │   │   ├── route.js                      # Expose per-agent capabilities
    │   │   └── runs/
    │   │       ├── route.js                  # Accept delegationContract, delegationLevel, parentRunId, 409 lock
    │   │       └── [id]/
    │   │           ├── diff/route.js         # NEW: GET real workspace diff & scope classification
    │   │           ├── rollback/route.js     # NEW: POST selective per-file rollback
    │   │           ├── soft-interrupt/route.js # NEW: POST soft-interrupt + state report
    │   │           └── interventions/route.js  # NEW: GET intervention history
    │   ├── delegation/
    │   │   └── alerts/
    │   │       ├── route.js                  # NEW: GET/DELETE passive proxy & MCP policy alerts
    │   │       └── [id]/route.js             # NEW: PATCH acknowledge alert
    │   └── prompt-instructions/
    │       └── presets/route.js              # NEW: GET built-in delegation presets
    └── (dashboard)/dashboard/
        ├── cli-agents/CLIAgentsClient.js     # Bounded Delegation builder, diff review, selective rollback, soft-interrupt UI
        ├── agents/page.js                    # Live Red-Flag Alerts panel + acknowledge/clear controls
        ├── prompt-instructions/PromptInstructionsClient.js # One-click Delegation Presets toggles
        └── mcp-hub/                          # Opt-in Tool Scope Policy editor on MCP Profile modal

tests/unit/
├── delegation-contract.test.js               # NEW: contract compilation, out-of-scope precedence, posture flags
├── workspace-guard.test.js                   # NEW: dirty baseline protection, scope classification, selective rollback
├── delegation-detector.test.js               # NEW: error-loop, scope-drift, deduplication, fail-open
├── delegation-risk.test.js                   # NEW: high-risk triage floor preventing economy downgrade
└── mcp-scope-policy.test.js                  # NEW: direct + Code Mode denial, unrestricted profile passthrough
```

**Structure Decision**: Keep all stateless detection/risk logic under `open-sse/services/` (Principle I), all workspace/process enforcement in `src/lib/agentRunner/` and `src/lib/mcp/`, all persistence in `src/lib/db/`, and extend existing dashboard pages (`/dashboard/cli-agents`, `/dashboard/agents`, `/dashboard/prompt-instructions`, `/dashboard/mcp-hub`) rather than creating fragmented top-level pages.

## Complexity Tracking

> No constitution violations. Table intentionally empty.

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| — | — | — |
