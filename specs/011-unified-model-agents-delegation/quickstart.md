# Quickstart Validation Guide: Unified Model Agents & Delegation

**Feature**: `011-unified-model-agents-delegation` | **Date**: 2026-12-08

## Automated Verification Commands

```bash
# 1. Targeted unit & DB migration tests
cd tests && npx vitest run \
  unit/model-agent-delegation-link.test.js \
  unit/delegation-detector.test.js \
  unit/delegation-e2e-db.test.js \
  unit/delegation-contract.test.js \
  unit/delegation-risk.test.js \
  unit/mcp-scope-policy.test.js

# 2. Lint all touched files
npx eslint open-sse/services/delegationDetector.js src/instrumentation.js \
  src/lib/db/schema.js src/lib/db/migrations/006-unified-model-agents-delegation.js \
  src/lib/db/repos/modelAgentRunsRepo.js src/lib/db/repos/delegationAlertsRepo.js \
  src/lib/modelAgent/requestTrace.js src/sse/handlers/chat.js src/sse/services/systemoneRouter.js \
  src/app/api/model-agents src/app/api/delegation/overview/route.js \
  src/shared/components/Sidebar.js "src/app/(dashboard)/dashboard/model-agents" \
  "src/app/(dashboard)/dashboard/delegation"

# 3. Baseline regression & production build
node tests/__baseline__/verify-no-regression.mjs
npm run build
```

## Live End-to-End Scenarios (Port `20128`)

### Scenario 1 — Unified Navigation & Redirect
1. Visit `http://127.0.0.1:20128/dashboard/delegation` → **Expected**: redirects to `/dashboard/model-agents?tab=delegation`.
2. Verify Sidebar `Agents` shows one `Model Agents` item (with unacknowledged alert count badge when > 0).
3. Toggle between `Runs` (`?tab=runs`) and `Delegation` (`?tab=delegation`).

### Scenario 2 — Auto-Tracked Chat Run Correlation (Flagged + High Risk)
1. Ensure `modelAgentAutoTrack = true` in settings.
2. Send a `/v1/chat/completions` request to `model: "worker"` containing a 3-turn `bash` error loop and a high-risk prompt (*"Modify JWT auth middleware and run production DB migration"*).
3. **Expected**:
   - `GET /api/model-agents/runs` returns the `source: "chat"` run with `delegationStatus: "flagged"` and `riskMeta.risk === "high"`.
   - `GET /api/model-agents/runs/<id>` returns `delegationAlerts` with `modelAgentRunId === <id>`.
   - `AgentGraph` renders a red/amber ring on that node; `Recent runs` shows `flagged` and `L4 high` badges.

### Scenario 3 — Inline Acknowledge & Bidirectional Cross-Link
1. Open the flagged run in the `Agent run` detail modal → click `Acknowledge` on the linked alert → verify alert becomes `acknowledged`.
2. Switch to `?tab=delegation` → open a correlated alert/scan → click `Inspect Model Run` → verify it opens the originating `Agent run` modal.

### Scenario 4 — Fail-Open & Auto-Track Disabled Independence
1. Set `modelAgentAutoTrack = false`.
2. Send a `/v1/chat/completions` request → verify `Monitored Proxy Activity` in `?tab=delegation` still records the scan (`modelAgentRunId: null`) with zero errors.
