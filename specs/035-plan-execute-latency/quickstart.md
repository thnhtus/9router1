# Quickstart & Verification: 035 Plan-Execute Latency & Continuation Reliability

**Feature**: `035-plan-execute-latency` | **Date**: 2026-12-16

All live checks use the already-running gateway on port **20128**. Do NOT start a second dev server or open a new port (global rule + Constitution V). If nothing is listening on 20128, ask before starting one.

## 0. Before editing

- Read `docs/ARCHITECTURE.md` (request lifecycle/fallback) and `open-sse/AGENTS.md` (binding engine conventions).
- Work on a feature/fix branch; never push protected branches, never `reset --hard` / `stash` / `clean` a dirty tree, never read `.env`.

## 1. Confirm the running instance

```bash
lsof -nP -iTCP:20128 -sTCP:LISTEN
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:20128/v1/models   # 200
```

## 2. Before/after live measurement (unique nonce, no response-cache hit)

Reuse the benchmark pattern from the deep-dive (`/tmp/bench-auto.sh` if still present), or run a streaming request per target. Load the key from `apiKeys` without printing it:

```bash
KEY=$(node -e 'const D=require("better-sqlite3");const db=new D(require("os").homedir()+"/.9router-dev/db/data.sqlite",{readonly:true});const r=db.prepare("SELECT key FROM apiKeys WHERE isActive=1 AND COALESCE(limitRpm,0)=0 ORDER BY createdAt LIMIT 1").get();process.stdout.write(r?r.key:"")')
NONCE="verify-$(date +%s)-$RANDOM"
curl -sS --max-time 170 -X POST http://127.0.0.1:20128/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -H "Cache-Control: no-cache" \
  --data-binary "{\"model\":\"auto\",\"stream\":true,\"max_tokens\":400,\"messages\":[{\"role\":\"user\",\"content\":\"Reply with one short sentence. Ref $NONCE\"}]}" \
  -D /tmp/v-h.txt -o /tmp/v-out.txt \
  -w 'http=%{http_code} total=%{time_total}s ttfb=%{time_starttransfer}s\n'
grep -ao '"model":"[^"]*"' /tmp/v-out.txt | head -1
```

Run for `auto`, `worker`, and `cmc/deepseek/deepseek-v4.1-flash`; keep the nonce/time and served model. Baseline (2026-12-16): `auto` 63.5/44.5/74.6 s (worst case 141 s, two 60 s brain timeouts), `worker` 4.6/2.0 s, direct deepseek 16/67/64 s.

Trace read-only (by nonce/time) — count planner cycles, brain 504 timeouts, continuation legs, echo markers:

```bash
node <<'EOF'
const Database=require("better-sqlite3");
const db=new Database(require("os").homedir()+"/.9router-dev/db/data.sqlite",{readonly:true});
const rows=db.prepare("SELECT combo,strategy,startedAt,endedAt,status,attempts FROM comboTraces WHERE combo IN ('auto','brain','worker') ORDER BY rowid DESC LIMIT 12").all().reverse();
const iso=ms=>new Date(Number(ms)).toISOString().slice(11,19);
for(const t of rows){
  const dur=t.startedAt&&t.endedAt?((Number(t.endedAt)-Number(t.startedAt))/1000).toFixed(1)+"s":"?";
  let a=[]; try{for(const x of JSON.parse(t.attempts||"[]")){if(x.status==="skipped")continue;a.push(`${x.model}:${x.status}${x.code?"/"+x.code:""} ${x.ms?Math.round(x.ms/100)/10+"s":"?"}`)}}catch{}
  console.log(iso(t.startedAt),t.combo,t.strategy,t.status,dur,"|",a.join(" ; "));
}
EOF
```

Pass criteria (SC-001/002/004/005): simple `auto` median ≤ 15 s and no full 60 s planner wait while a worker is healthy; ≤ 1 planning cycle per non-retried turn; no internal markers (`[EXECUTION PLAN FROM BRAIN]`, `You are the BRAIN`, `skipped: none`, `add when:`) in client output; planner/continuation failure still returns a worker answer or graceful response. Explicit client retries are allowed to start a new cycle.

## 3. Automated tests

```bash
cd /Users/thanhtu1/persona/9router1
npx vitest run --config tests/vitest.config.js \
  tests/unit/combo-plan-execute.test.js \
  tests/unit/combo-length-continuation.test.js \
  tests/unit/combo-failover-latency.test.js \
  tests/unit/combo-orchestrate.test.js \
  tests/unit/combo-error-resilience.test.js
```

(Equivalent per constitution: `cd tests && npx vitest run unit/combo-plan-execute.test.js ...`.) Add/extend cases for: planner output budget not truncated; planner-panel continuation hop/time bound; `skipContinue`/internal-leg propagation and single cycle; simple-turn fast path; planner timeout → worker fallback; echo block + fail-open; no last-member drop.

Regression gate and lint:

```bash
node tests/__baseline__/verify-no-regression.mjs
npx eslint open-sse/services/combo.js open-sse/services/lengthContinuation.js src/sse/handlers/chat.js
```

The repo has a large pre-existing red set (`tests/__baseline__/known-fails.txt`, ~938 pass / ~64 fail); judge by no NEW failures vs baseline, not a raw all-green run.

## 4. Immediate config lever (no engine code)

Lower the planner wait for `auto` via existing settings path (plan-execute reads `orchestrateTuning`; see `chat.js:368/587` and `combo.js:2486`):

```json
{ "comboStrategies": { "auto": { "orchestrateTuning": { "plannerTimeoutMs": 15000 } } } }
```

Apply through the dashboard/settings API rather than writing SQLite directly while the server and other agents are active; re-measure on 20128. Switching `auto.fallbackStrategy` to `smart` is the operational no-planner alternative (worker-like latency) but gives up plan-execute quality.

## 3. Implemented tuning keys (2026-12-17)

`handlePlanExecuteChat` resolves these from `comboStrategies.<combo>.orchestrateTuning` through
`resolvePlanExecuteOptions()` in `open-sse/services/combo.js`:

| Key | Default | Effect |
|---|---|---|
| `plannerTimeoutMs` | 60000 | Hard planner wait; timeout/error/empty fails open to the worker. |
| `plannerMaxTokens` | 2048 | Planner output floor (does not lower a larger client cap); worker keeps the client cap. |
| `fastPath.enabled` | false | Opt-in: short, simple, tool-free fresh turns skip planning. |
| `fastPath.maxInputChars` | 4000 | Max current-turn text length for the fast path. |
| `fastPath.requireNoTools` | true | Tool-bearing turns always plan. |
| `fastPath.maxTaskLevel` | 2 | Uses the existing `getTaskLevel()` L1–L4 heuristic. |
| `continuation.panelMaxHops` | 0 | 0 = keep the global `COMBO_CONTINUE_MAX_HOPS`; >0 bounds the nested planner/panel answer. |
| `continuation.maxAddedMs` | 0 | 0 = unlimited; >0 is a wall-clock cap across continuation legs. |

Set them through the settings API (never write SQLite directly while the gateway is running):

```bash
curl -s http://127.0.0.1:20128/api/settings \
  -H "Authorization: Bearer $NINEROUTER_KEY" \
  -H 'Content-Type: application/json' \
  -X PATCH -d '{
    "comboStrategies": {
      "auto": {
        "fallbackStrategy": "plan-execute",
        "judgeModel": "brain",
        "orchestrateTuning": {
          "plannerTimeoutMs": 15000,
          "plannerMaxTokens": 2048,
          "fastPath": { "enabled": true, "maxInputChars": 4000, "requireNoTools": true, "maxTaskLevel": 2 },
          "continuation": { "panelMaxHops": 1, "maxAddedMs": 20000 }
        }
      }
    }
  }'
```

Alternative with no planner at all: set `auto.fallbackStrategy = "smart"` (operational choice, outside
this feature's code scope). Global continuation hops remain `COMBO_CONTINUE_MAX_HOPS` (default 4).

## 4. Verification evidence (2026-12-17)

- `npx vitest run --config tests/vitest.config.js tests/unit/combo-plan-execute.test.js tests/unit/combo-length-continuation.test.js tests/unit/combo-failover-latency.test.js tests/unit/combo-failover-latency-034.test.js tests/unit/combo-orchestrate.test.js tests/unit/combo-error-resilience.test.js tests/unit/combo-empty-failover.test.js tests/unit/response-normalize.test.js` → all pass.
- Full suite comparison against `master` (clean worktree): identical 24 pre-existing failures, **0 new
  failures**. `tests/__baseline__/known-fails.txt` is stale relative to master, so
  `verify-no-regression.mjs` reports those 24 as regressions on master too.
- `npx eslint` clean on all changed files.
- Live check on the existing port 20128 was **inconclusive**: the running `next-server` predates these
  changes, `worker` timed out at 120 s, and `auto` answered in ~45 s from `plugsky-lite`. No second
  server/port was started. Re-measure after a server restart with a healthy provider.
- `cycleCount` is trace-only (15 s TTL). It surfaces duplicate fresh dispatches but deliberately does not
  block them, because an explicit client retry is indistinguishable from an internal re-dispatch.

## 5. Final pass (2026-12-17 evening)

- `onHops` callback added to `continueOnLength`/`continueJsonOnLength`; combo trace attempts now carry
  `continuationHops` + `continuationReason`, and plan-execute records `plannerContinuationHops`.
- Same-request re-entry: `planExecutedBodies` WeakSet skips planning on a re-dispatch of the SAME body
  object (`entry=reentry-skipped`), while a cloned/new retry body still plans. `skipContinue` was not
  threaded through provider callbacks (unsafe for legitimate answer continuation).
- Applied tuning on the live instance (`PATCH /api/settings`, backup in `/tmp/settings-backup-035-*.json`):
  `plannerTimeoutMs=15000`, `plannerMaxTokens=2048`,
  `fastPath={enabled:true,maxInputChars:4000,requireNoTools:true,maxTaskLevel:2}`,
  `continuation={panelMaxHops:1,maxAddedMs:20000}` for `comboStrategies.auto`.
- Rebuilt `.next/standalone` and restarted the existing server on port 20128.
- Live evidence (unique nonces): auto complex ×3 = 13.55/23.90/30.77 s (median 23.9 s, planner 5.3-13.8 s,
  `cycleCount=1`, `plannerStatus=ok`, `plannerTruncated=false`, `entry=fresh`; planner timeout 15 s →
  worker fail-open observed); auto simple ×3 with fast-path = 13.63/9.31/19.86 s (median 13.63 s,
  `entry=fast-path`); worker = 0.79 s with parallel probe (`probe: won` + `probe: cancelled`); zero
  internal echo markers in client responses.

## 6. Smoke-test follow-up fixes (2026-12-17)

- **Internal wrapper leak**: added strong marker `explore_tool_call` (`/\[\s*explore tool call\s*\]/i`)
  to `detectInternalEchoMarker`; a response containing that block is treated as an echo and failed over.
- **Client output cap**: `continueOnLength` / `continueJsonOnLength` now return the truncated response
  unchanged when the request sets `max_tokens` or `max_completion_tokens`, so multi-leg continuation
  can no longer exceed the client's requested cap (observed live: cap=20 returned 56 tokens).
- Rebuilt standalone and restarted port 20128; targeted suite 184 tests pass, eslint clean.
  Live retests: explain-bullets request answered with real bullets after rebuild; `max_tokens=20`
  retest returned `finish_reason=length` with `completion_tokens=20` and no continuation beyond 20
  (content empty because all 20 tokens were reasoning).
