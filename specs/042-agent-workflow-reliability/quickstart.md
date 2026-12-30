# Quickstart / Validation: Agent Workflow Reliability

Validates the feature end-to-end on the **already running** 9Router instance (do not start a new port).

## Prerequisites

- Repo: `/Users/thanhtu1/persona/9router1`
- Running instance: `http://127.0.0.1:20128` (dashboard `/dashboard/cli-agents`)
- Logged-in dashboard session (or valid API auth cookie/token for protected API routes)
- Node/npm installed; tests run from `tests/`

## 1. Targeted automated tests (primary evidence)

```bash
cd /Users/thanhtu1/persona/9router1/tests

# Existing (must remain green)
npx vitest run unit/chat-workflow-automation.test.js --reporter=verbose

# New/extended workflow reliability tests (added by implementation)
npx vitest run unit/agent-workflow-runner.test.js --reporter=verbose
npx vitest run unit/agent-workflow-triggers.test.js --reporter=verbose
npx vitest run unit/agent-workflow-schedule.test.js --reporter=verbose
```

Expected:
- all targeted files pass.
- runner tests cover: success, step failure, stop, timeout, bounded retry (max 2), dedupe `skipped-already-running`, restart recovery/interrupted.
- trigger tests cover: chat-message, webhook, task-done, delegation-alert, combo-fail final-failure once-per-combo, cooldown/no-match/disabled skips.

## 2. Lint changed files

```bash
cd /Users/thanhtu1/persona/9router1
npx eslint \
  src/lib/agentRunner/workflowRunner.js \
  src/lib/agentRunner/automations.js \
  src/lib/agentRunner/workflowSelector.js \
  src/lib/agentRunner/workflowScheduler.js \
  src/lib/db/repos/agentWorkflowsRepo.js \
  src/lib/db/schema.js \
  src/lib/db/migrations/014_workflow_reliability.js \
  src/app/api/agent-workflows/route.js \
  src/app/api/agent-workflows/[id]/run/route.js \
  src/app/api/agent-workflows/[id]/duplicate/route.js \
  src/app/api/agent-workflows/runs/route.js \
  src/app/api/agent-workflows/events/route.js \
  src/app/api/agent-workflows/trigger-test/route.js \
  src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js \
  open-sse/services/combo.js
```

Expected: exit 0 (or no new errors in changed files).

## 3. Live API smoke (existing running server)

> Use an authenticated session. Examples assume `$COOKIE` contains a valid dashboard auth cookie.

```bash
# list workflows
curl -sS -H "Cookie: $COOKIE" http://127.0.0.1:20128/api/agent-workflows | jq '.workflows | length, .triggers, .cliAgents'

# list runs
curl -sS -H "Cookie: $COOKIE" "http://127.0.0.1:20128/api/agent-workflows/runs?limit=5" | jq '.runs[0]'

# list trigger events (new)
curl -sS -H "Cookie: $COOKIE" "http://127.0.0.1:20128/api/agent-workflows/events?limit=10" | jq '.events[0]'
```

Expected: JSON 200 responses; triggers include `schedule` after implementation.

## 4. Manual run reliability (UI)

1. Open `http://127.0.0.1:20128/dashboard/cli-agents`.
2. Create workflow `smoke-manual` (manual, enabled, 1 model-agent step, model `auto`, prompt `Reply with exactly: E2E_OK`).
3. Run it with input `ping`.
4. Confirm run reaches `succeeded` and step output shows `E2E_OK`.
5. Run an invalid-target variant (bad model/agent) and confirm final `failed` with clear error (not stuck running).
6. Start a long-running workflow and click Stop; confirm final `stopped`.

Pass: no run remains `queued/running` after completion/stop.

## 5. Dedupe/concurrency

1. Create manual workflow with a slow step (or temporarily long timeout/slow model).
2. Start run A, then start run B for same workflow while A active.
3. Confirm B is skipped/rejected with reason `already-running` (UI visible / trigger event or API response).

Pass: only one active run for same workflow.

## 6. Trigger checks

### Webhook / task-done (protected)
```bash
curl -sS -X POST -H "Cookie: $COOKIE" -H "Content-Type: application/json" \
  -d '{"taskId":"T-1","status":"done"}' \
  http://127.0.0.1:20128/api/cli-agents/hooks/task-done | jq
```
Expected: 202 + results include fired/skipped reason; unauthorized request without cookie returns 401.

### Trigger test fire (new)
```bash
curl -sS -X POST -H "Cookie: $COOKIE" -H "Content-Type: application/json" \
  -d '{"triggerType":"webhook","payload":{"hello":"world"}}' \
  http://127.0.0.1:20128/api/agent-workflows/trigger-test | jq
```
Expected: evaluation outcome recorded and visible in events.

### Chat-message
- Send a normal chat in Basic Chat; confirm no regression in response.
- Configure a chat-message workflow with filter and confirm matching message creates run; non-matching does not.

### Combo-fail (final failure only)
- Use a test combo that fails after fallback (all members fail) and confirm exactly one `combo-fail` workflow trigger event/run for that failed combo request.
- Confirm a single provider attempt failure that falls over to success does **not** fire `combo-fail`.

### Delegation-alert
- Existing delegation-alert path remains wired (instrumentation hook); confirm trigger event record on emitted alert.

## 7. Schedule

1. Create schedule workflow: cron `*/1 * * * *` (server local), enabled.
2. Wait up to ~90s.
3. Confirm run created and `nextRunAt` advanced.
4. Disable workflow; confirm no further scheduled runs.
5. Save invalid cron (`* * *`) and confirm validation error.

## 8. Retention / bounds

- Create > retention cap in test env or run prune routine; confirm oldest terminal runs/events pruned, active runs kept.
- Confirm large step output is truncated with marker and UI remains readable.

## Evidence to report

- Vitest command(s) + pass counts.
- ESLint command + exit status.
- Live API responses (status + key fields).
- UI screenshots/notes for: manual success, failure, stop, dedupe skip, trigger event visibility.
- Explicitly note anything not verified (e.g. real combo-fail production traffic if only synthetic test used).

## Evidence (2026-12-22, post-rebuild :20128)

- Targeted vitest: `cd tests && npx vitest run unit/chat-workflow-automation.test.js unit/agent-workflow-runner.test.js unit/agent-workflow-triggers.test.js unit/agent-workflow-schedule.test.js --reporter=verbose` → **4 files passed, 27 tests passed**.
- ESLint: `npx eslint 'src/app/(dashboard)/dashboard/cli-agents/AgentWorkflowsSection.js' src/app/api/agent-workflows/route.js src/app/api/agent-workflows/[id]/run/route.js src/app/api/agent-workflows/runs/route.js src/app/api/agent-workflows/runs/[runId]/route.js src/app/api/agent-workflows/events/route.js src/app/api/agent-workflows/trigger-test/route.js src/app/api/agent-workflows/[id]/duplicate/route.js tests/unit/chat-workflow-automation.test.js tests/unit/agent-workflow-triggers.test.js` → exit 0.
- Live API smoke (`:20128`, authenticated session cookie):
  - `POST /api/auth/login` (`password=123456`) → `200 {"success":true,...}`
  - `GET /api/agent-workflows` → `200`, `workflows=7` (includes `scheduleCron/nextRunAt/lastRunStatus/maxRetries/maxStepTimeoutMs/maxRunTimeoutMs` fields).
  - `GET /api/agent-workflows/runs?limit=5` → `200`, returned recent runs (includes interrupted/succeeded combo-fail runs).
  - `GET /api/agent-workflows/events?limit=10` → `200`, returned trigger evaluation events (`chat-message` skipped-no-match/skipped-disabled reasons visible).
  - `POST /api/agent-workflows/trigger-test` for `combo-fail-triage` (`triggerType=combo-fail`, sample payload) → `200 {"ok":true,"outcome":"fired",...,"runId":"wrun-1797923799042-w8ltmr"}`.

## Evidence (2026-12-30 live re-check on `:20128`)

- `GET /api/agent-workflows` → `200` (7 workflows)
- `GET /api/agent-workflows/runs?limit=5` → `200`
- `GET /api/agent-workflows/events?limit=10` → `200`
- `POST /api/cli-agents/hooks/task-done` (unauthenticated) → `403`
- Playwright `/dashboard/cli-agents` → `Workflows` UI rendered with 0 pageerrors (manual run/stop/timeout UI mutation skipped to avoid polluting active standalone DB).
  - `GET /api/agent-workflows/runs/{runId}` for fired run → run visible (`running` then `stopped` after stop).
  - `POST /api/agent-workflows/runs/{runId}/stop` → `200 {"status":"stopped"...}`.
  - `POST /api/cli-agents/hooks/task-done` without auth cookie/CLI token → `403 {"error":"Local only: CLI token required"}` (protected boundary confirmed).
- Not browser-click verified in this turn: dashboard UI manual create/run/stop/timeout flow in `/dashboard/cli-agents` (API paths exercised), and a forced timeout case (needs controllable slow step/model). Existing UI was updated to surface skip/timeout/retry/attempts, filters, trigger events, trigger-test/duplicate actions, and schedule/autoSelect fields.
