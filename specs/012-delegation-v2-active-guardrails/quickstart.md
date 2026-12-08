# Quickstart Validation Guide: Delegation v2

**Feature**: `012-delegation-v2-active-guardrails` | **Date**: 2026-12-08

## Automated Verification Commands

```bash
cd tests && npx vitest run \
  unit/delegation-detector.test.js \
  unit/delegation-risk.test.js \
  unit/delegation-v2-active.test.js \
  unit/model-agent-delegation-link.test.js \
  unit/delegation-e2e-db.test.js

npx eslint open-sse/services/delegationDetector.js open-sse/services/delegationRisk.js \
  src/lib/db/repos/settingsRepo.js src/app/api/settings/route.js \
  src/lib/modelAgent/requestTrace.js src/sse/handlers/chat.js src/sse/services/systemoneRouter.js \
  src/app/api/delegation/overview/route.js \
  "src/app/(dashboard)/dashboard/delegation/DelegationDashboardClient.js" \
  "src/app/(dashboard)/dashboard/agents/page.js" \
  "src/app/(dashboard)/dashboard/model-agents/ModelAgentsClient.js" \
  tests/unit/delegation-detector.test.js tests/unit/delegation-risk.test.js tests/unit/delegation-v2-active.test.js

npm run build
```

## Live Scenarios on `:20128`
1. **Read-Only vs Write Risk Triage**: Send *"phần migration plan còn gì chưa làm không"* to `worker` → verify `jevLogs._formula.risk === "medium"` (`level <= 2`); send *"Run ALTER TABLE migration on production db"* → verify `risk === "high"` (`level === 4`).
2. **Bash Danger & Normalized Error Loop**: Send `/v1/chat/completions` with `bash` `rm -rf /var/app` and 3 errors with varying timestamps → verify `shell-danger` + `error-loop` alerts and exactly 1 scan entry.
3. **Active Loop-Breaker & Auto-Escalation**: Enable `loopBreakerNudge: true, autoEscalateOnLoop: true` via `PATCH /api/settings`, send 3-turn `error-loop` to `worker`, verify `nudged: true` & `escalated: true` in `Monitored Proxy Activity` and `L4` floor in `jevLogs`.
