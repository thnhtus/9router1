# Quickstart & Validation: Stream Failover and Terminal-Error Normalization

**Feature**: `044-stream-failover-normalization`
**Date**: 2026-12-28

Runnable validation guide. No full implementation code, migrations or complete test suites live here; those are produced in `/speckit.tasks` and implementation. Commands follow Constitution V (the committed `npm test` Unix workaround is **not** the test path; use vitest directly).

---

## 1. Prerequisites

- Repo: `/Users/thanhtu1/persona/9router1` (Node ≥22.5; dependencies already installed).
- Engine conventions read: `open-sse/AGENTS.md`; request lifecycle reference `docs/ARCHITECTURE.md` (persistence sections are stale; the SQLite layer under `src/lib/db/` is authoritative).
- Running gateway (do **not** start a second server/port): standalone production build on `http://127.0.0.1:20128` (`npm run start:standalone`, data dir `~/.9router-dev`). Check:

  ```bash
  curl -s -m 3 http://localhost:20128/api/health        # {"ok":true,...}
  lsof -iTCP:20128 -sTCP:LISTEN -n -P | head -3        # existing node PID
  ```

- Auth for smoke tests uses the existing env key; never print it:

  ```bash
  AUTH=(); [ -n "$NINEROUTER_KEY" ] && AUTH=(-H "Authorization: Bearer $NINEROUTER_KEY")
  BASE="${NINEROUTER_URL%/}"; BASE="${BASE:-http://localhost:20128/v1}"
  ```

- Code changes under `open-sse/` or `src/` are **not** hot-reloaded by the standalone build. Activating them requires an operator-scheduled rebuild/restart (`npm run build`, then restart the existing standalone process). Do not kill PID 99032 or open a new port without explicit user approval.

---

## 2. Automated tests (primary evidence; deterministic, no live mutation)

Run from the `tests/` directory with vitest. Existing related suites:

```bash
cd /Users/thanhtu1/persona/9router1/tests
npx vitest run \
  unit/combo-empty-failover.test.js \
  unit/combo-error-resilience.test.js \
  unit/combo-failover-latency.test.js \
  unit/combo-failover-latency-034.test.js \
  unit/account-fallback-4xx.test.js \
  unit/combo-credit-fallback.test.js \
  unit/combo-group-fallback.test.js \
  unit/combo-group-fallback-timeout.test.js \
  unit/combo-length-continuation.test.js
```

New/changed coverage expected from tasks (file names may vary; assert behavior, not exact names):

- `finishReasons` / `emptyFailover`: `insufficient_system_resource`, unknown `other`/`failed`, reasoning-only-then-abort, incomplete tool-call terminal → failover-able; `content_filter`/refusal stays no-retry; normal `stop`/`tool_calls`/`length` unchanged.
- `errorConfig` / `accountFallback`: capacity/resource-exhausted wording → transient/quota backoff; request-scoped 4xx → no credential rotation/cooling; 401/402/403/404/410/429 existing rules unchanged.
- Combo pre-commit rotation: empty/notice/echo/timeout/peek-error/zero-content advances to next worker/peer and marks health; last candidate / no-retry preserves block or returns normalized final error; no infinite loop; group fallback still works.
- Post-commit: abort/stall/abnormal-clean terminal emits the normalized error frame (`buildStreamErrorBytes` / `event: error` / Responses `response.failed`), marks `"mid-stream drop"`/transient health, and does **not** execute an incomplete tool call or rotate bytes.
- Logging: `onStreamComplete` carries `finishReason`; abnormal/aborted/exhausted completion upserts `requestDetails` with `status:"error"` + finish/aborted/hasToolCalls/upstream status/sanitized error; failover-then-success logs final `success`; redaction and size truncation hold; logging failure never breaks the stream.

Use fake/stub upstreams and SSE fixtures (the repo's existing combo/executor test style) to inject: empty 200 + `insufficient_system_resource`, 200 quota wall, mid-stream abort after a tool-call delta, 429/403/400, and all-workers-unavailable. Do not depend on the live free route for pass/fail.

### Regression gate and lint

```bash
cd /Users/thanhtu1/persona/9router1
node tests/__baseline__/verify-no-regression.mjs
npx eslint open-sse/services/emptyFailover.js open-sse/services/combo.js \
  open-sse/config/errorConfig.js open-sse/services/accountFallback.js \
  open-sse/translator/schema/finishReasons.js open-sse/utils/stream.js \
  open-sse/utils/streamHelpers.js open-sse/utils/error.js \
  open-sse/handlers/chatCore/streamingHandler.js \
  open-sse/handlers/chatCore/requestDetail.js open-sse/handlers/chatCore.js
```

Pre-existing red is catalogued in `tests/__baseline__/known-fails.txt` (~938 pass / ~64 fail baseline), plus expected `unit/embeddings.cloud.test.js` (cloud worker dir absent) and `unit/xai-oauth-service.test.js` (5s discovery timeout). Any **new** failure vs `verify-no-regression.mjs` is a regression to fix. `combo.js`/`comboTrace.js`/`executors/opencode.js`/`providers/capabilities.js`/`providers/registry/opencode.js` contain uncommitted user WIP — do not revert, stash, clean or overwrite; any additive `combo.js` hook must be minimal and flagged in the report.

---

## 3. Non-destructive live smoke on 20128 (current build; before/after restart)

Read-only and normal-request checks only. Do not mutate provider config, keys or accounts.

```bash
# health + model visibility
curl -s -m 10 "${AUTH[@]}" "$BASE/models" | python3 -c "import sys,json;d=json.load(sys.stdin);ids=[m.get('id','') for m in d.get('data',[])];print('models',len(ids));print([i for i in ids if 'deepseek-v4.1' in i][:8])"

# healthy basic turn (full model id; the shortened cmc/deepseek-v4.1-flash id is expected to 403)
curl -s -m 60 "${AUTH[@]}" -H 'Content-Type: application/json' -w '\nHTTP:%{http_code}\n' \
  "$BASE/chat/completions" -d '{"model":"cmc/deepseek/deepseek-v4.1-flash","messages":[{"role":"user","content":"Reply with exactly: ok"}],"max_tokens":20}'

# healthy tool-call turn: expect finish_reason tool_calls and a write call; no file is written by curl
curl -s -m 90 "${AUTH[@]}" -H 'Content-Type: application/json' -w '\nHTTP:%{http_code}\n' \
  "$BASE/chat/completions" -d '{"model":"cmc/deepseek/deepseek-v4.1-flash","messages":[{"role":"user","content":"Use the write tool to create /tmp/smoke.txt with content hi."}],"tools":[{"type":"function","function":{"name":"write","description":"Write content to a file","parameters":{"type":"object","properties":{"path":{"type":"string"},"content":{"type":"string"}},"required":["path","content"]}}}],"tool_choice":"auto","max_tokens":400}'
```

Expected on the healthy standalone build: `{"ok":true}`; model list includes `cmc/deepseek/deepseek-v4.1-flash`; basic/tool calls return 200 with `stop`/`length`/`tool_calls`. A `403 ... Model/provider not recognized: anthropic:deepseek-v4.1-flash (reset after 2m)` is the known response to the deliberately shortened wrong id and its cooldown; it is not the reported bug and should not be re-triggered repeatedly.

After the operator rebuilds/restarts with the 044 changes, repeat the smoke and (if a fault-injection route/stub is available in the environment) confirm: pre-commit abnormal terminal rotates to another worker when available; post-commit abort yields a normalized error terminal and an `error` request-detail with finish reason; all-unavailable yields 503 + retry-after + real message. Do not force failures against real free-provider accounts.

---

## 4. Evidence report (separate verified vs not)

At handoff, report:

- **Verified**: exact vitest files + pass/fail counts, `verify-no-regression.mjs` result, `eslint` exit/status, live `curl` HTTP statuses and finish reasons on 20128, and whether the running build included the change (old standalone vs rebuilt/restarted).
- **Not verified / pending**: live deterministic failover against real upstreams (if not safely injectable), post-restart behavior, cross-format Claude/Responses terminal frames if only OpenAI chat was exercised, and any additive `combo.js` hook coordination with the user's WIP.
- **Safety**: no new port/server, no killed process, no git reset/stash/clean, no branch switch in the dirty main worktree, no `.env`/secret read, no WIP overwrite.
