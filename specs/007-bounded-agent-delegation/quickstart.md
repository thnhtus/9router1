# Quickstart Validation Guide: Bounded Agent Delegation

**Feature**: `007-bounded-agent-delegation` | **Date**: 2026-12-07

## Prerequisites

1. Node.js `>= 22.5` installed and root/test dependencies installed (`npm install && (cd tests && npm install)`).
2. Existing 9Router instance running on port `20128` (do **not** launch a second server port; reuse the running instance per `AGENTS.md`).
3. A disposable git workspace for manual/API testing under `/tmp/9router-delegation-test` (inside `os.tmpdir()`).

---

## Automated Verification Commands

```bash
# 1. Unit tests for all bounded-delegation modules
cd tests && npx vitest run \
  unit/delegation-contract.test.js \
  unit/workspace-guard.test.js \
  unit/delegation-detector.test.js \
  unit/delegation-risk.test.js \
  unit/mcp-scope-policy.test.js

# 2. Lint changed files
npx eslint src/lib/agentRunner src/lib/mcp src/lib/db open-sse/services

# 3. Baseline regression check (must introduce zero new failures)
node tests/__baseline__/verify-no-regression.mjs
```

---

## End-to-End Validation Scenarios (US1–US5)

### Scenario 1 — Structured Delegation Contract & Posture (US1)
1. Open `/dashboard/cli-agents` and switch to the **Bounded Delegation** form.
2. Fill **Goal**, **In-Scope Paths** (`src/allowed.js`), **Out-of-Scope Paths** (`src/forbidden.js`), **Constraints**, **Ambiguity Protocol** (`stop-and-ask`), and select **Delegation Level** (`advise-only`).
3. Submit via `POST /api/cli-agents/runs` (see [cli-agents-delegation-api.md](./contracts/cli-agents-delegation-api.md)).
4. **Expected**: Returns `202 Accepted`; compiled prompt places Out-of-Scope before In-Scope; run row persists `delegationContract` and `delegationLevel: "advise-only"`.

### Scenario 2 — Baseline Diff Verification & Selective Rollback (US2)
1. In `/tmp/9router-delegation-test`, create a clean tracked file `src/allowed.js`, a clean tracked file `src/forbidden.js`, and a dirty tracked file `src/preexisting.js` with uncommitted operator edits.
2. Launch a `partial` run and simulate edits to `src/allowed.js` and `src/forbidden.js`.
3. Call `GET /api/cli-agents/runs/<id>/diff`.
4. **Expected**: `src/allowed.js` is classified `in-scope`, `src/forbidden.js` is classified `forbidden`, and `src/preexisting.js` is not misattributed.
5. Call `POST /api/cli-agents/runs/<id>/rollback` with `{ "paths": ["src/forbidden.js"] }`.
6. **Expected**: `src/forbidden.js` is restored to `HEAD`, while `src/allowed.js` and `src/preexisting.js` remain intact.

### Scenario 3 — Mid-Run Monitoring & Soft-Interrupt (US3)
1. Start a `claude` run (`capabilities.softInterrupt === true`) and trigger `POST /api/cli-agents/runs/<id>/soft-interrupt`.
2. **Expected**: Active edits stop cleanly, `agentRunInterventions` records the structured `stateReport`, `sessionRef` is preserved, and `GET /api/cli-agents/runs/<id>/diff` reflects real workspace changes.
3. Repeat on `goose` (`capabilities.softInterrupt === false`): **Expected** `degraded: true` with explicit capability notice and standard stop + diff review.

### Scenario 4 — Passive Proxy Red-Flag Detection (US4)
1. Send a `/v1/chat/completions` payload containing 3 consecutive `is_error` tool results for the same tool/target.
2. **Expected**: Gateway returns normal upstream response (`200`) with zero added latency/errors; `GET /api/delegation/alerts` lists an `error-loop` alert and `/dashboard/agents` renders it.
3. Send a malformed `messages` array: **Expected** zero failures (fail-open).

### Scenario 5 — Risk Triage, Prompt Presets & MCP Scope Policy (US5)
1. Route a high-risk prompt (e.g., *"Modify JWT authentication middleware and run production DB migration"*) through Jev Router: **Expected** `assessDelegationRisk` floors the task at `L3`/`L4` and never selects an economy-tier model when higher-capability candidates exist.
2. Open `/dashboard/prompt-instructions`, toggle **Checkpoint Summary**, and confirm it appears in `settings.promptInstructions` with `presetId`.
3. Configure `scopePolicy` (`enabled: true`, `mode: "bounded"`, `deniedPathPatterns: ["src/auth/**"]`) on a non-default MCP profile and invoke a tool targeting `src/auth/jwt.js` via direct `tools/call` and Code Mode `run_code`.
4. **Expected**: Both paths return `isError: true` with `[POLICY_DENIED]` and log an `mcp-policy-denied` alert, while the `default` profile remains unaffected.
