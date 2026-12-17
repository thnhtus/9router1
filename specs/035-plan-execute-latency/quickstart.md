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
