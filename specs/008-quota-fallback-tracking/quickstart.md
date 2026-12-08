# Quickstart: validating Quota Fallback Tracking end to end

Prerequisites: the dev server already running on **http://127.0.0.1:20128** (constitution V forbids
starting a second port). Dashboard session cookie from `POST /api/auth/login`.

Every scenario states what to run, what to expect, and which artifact proves it.

---

## S0 — Baseline capture (do this FIRST, before code changes)

Capture the 29 supported providers so SC-007 can be proved by diff afterwards.

```bash
cd /Users/thanhtu1/persona/9router1
node -e '
const base="http://127.0.0.1:20128";
const r=await fetch(base+"/api/providers/client?page=1&pageSize=500",{headers:{cookie:process.env.COOKIE}});
const j=await r.json();
const ids=j.connections.map(c=>c.id);
const out={};
for(const id of ids){
  const q=await fetch(`${base}/api/usage/${id}`).then(x=>x.json()).catch(e=>({error:String(e)}));
  out[id]=q;
}
console.log(JSON.stringify(out,null,2));
' > /tmp/quota-baseline-before.json
```

Note: a supported provider with no live credential will return its normal error envelope — that is a
valid baseline too, because the comparison is *before vs after*, not "has numbers".

```bash
# count how many rows will need a fallback lane
node scripts/quota-coverage-check.mjs --json
```

Expected today: 29 `account-quota`, 0 `rate-limit-header`, 101 `unavailable`.

---

## S1 — Wall lane (P1)

Pick a connection whose stored error names an allowance. From the live DB:

```bash
sqlite3 /Users/thanhtu1/.9router-dev/db/data.sqlite \
  "SELECT id, provider, json_extract(data,'\$.lastError'), json_extract(data,'\$.lastErrorAt') FROM providerConnections WHERE json_extract(data,'\$.lastError') IS NOT NULL LIMIT 10;"
```

Known-good fixtures from the operator’s instance:

| provider | stored wall text |
| --- | --- |
| `bazaarlink` | `daily limit of 60 free-model requests ... resets at 00:00 UTC. Retry after 60430 seconds` |
| `cloudflare-ai` | `used up your daily free allocation of 10,000 neurons` |
| `cheapllm` | `over the free limit of 25,000 tokens` |
| `tokenharbor` | `next rolling 7-day period starts on 11 Dec 2026 at 07:02 UTC` |

Then:

```bash
curl -s "http://127.0.0.1:20128/api/usage/<CONNECTION_ID>" | jq '{source,supported,message,quotas,fallback}'
```

Expected:
- `source: "quota-wall"`, `supported: true`
- `quotas.wall_*` carries `used`/`total` when the message names a limit, `remainingPercentage: 0`
- `resetAt` = the ISO instant derived from the message, or `null` (never invented — FR-006)
- `message` is the one-line summary carrying the same instant

Negative check (FR-005): a connection whose `lastError` is an auth failure returns
`errorCode: "auth"` and must **not** produce a `quota-wall` reading:

```bash
curl -s "http://127.0.0.1:20128/api/usage/<MUSE_WEB_CONNECTION_ID>" | jq '{source,supported,errorCode}'
# expect: {"source": <not quota-wall>, "errorCode": "auth"}
```

Unit proof:

```bash
cd tests && npx vitest run unit/quota-wall-parse.test.js
```

---

## S2 — Declared budget (P2)

Declare a budget on one connection (use a disposable one):

```bash
curl -s -X PUT "http://127.0.0.1:20128/api/providers/<ID>" \
  -H 'content-type: application/json' \
  -d '{"providerSpecificData":{"budget":{"tokens":1000,"period":"daily"}}}' | jq '.connection.providerSpecificData.budget'
```

Then read the quota row:

```bash
curl -s "http://127.0.0.1:20128/api/usage/<ID>" | jq '.fallback.readings[] | select(.origin=="local-budget")'
```

Expected: a `budget_tokens` bucket whose `total` is 1000, `used` = tokens forwarded today for that
connection, `resetAt` = next UTC midnight.

Send traffic through it, then re-read: `used` must grow.

Exercise the gate (set a tiny budget, e.g. `tokens: 1`, send one request):

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST "http://127.0.0.1:20128/v1/chat/completions" \
  -H 'content-type: application/json' -H "authorization: Bearer $API_KEY" \
  -d '{"model":"<provider>/<model>","messages":[{"role":"user","content":"hi"}]}'
# expect 402 and a message naming the budget, the period and the reset instant
```

Rollover: simulate by declaring a `daily` budget and checking that the 402 lifts once
`budgetPeriodStart` moves to the next UTC day (unit test covers this with an injected `now`).

Unit proof:

```bash
cd tests && npx vitest run unit/connection-budget.test.js
```

---

## S3 — Header lane (P3)

1. Send one normal request to a header-emitting provider (e.g. `groq`).
2. Read the quota row:

```bash
curl -s "http://127.0.0.1:20128/api/usage/<GROQ_CONNECTION_ID>" | jq '{source,quotas,message,fallback}'
```

Expected: `source: "rate-limit-header"` (only if the provider has no working account-quota read),
buckets named `requests` / `tokens`, `fallback.readings[0].ageMs` present and growing between calls.

3. Before any request has been made, the same connection returns `reason: "no_request_seen_yet"`
   (not "unavailable") — FR-023.

4. Staleness: wait past `STALE_AFTER_MS` (2 min) and confirm the reading is marked stale or dropped
   (TTL 10 min).

Unit proof:

```bash
cd tests && npx vitest run unit/rate-limit-header-cache.test.js unit/quota-fallback-layering.test.js
```

---

## S4 — Zero extra upstream requests (SC-005)

```bash
# count outbound calls before/after a page load
curl -s "http://127.0.0.1:20128/api/usage/<ID>" > /dev/null
```

Then confirm from the provider side (or from the app log) that only the pre-existing `account-quota`
branch issued a request. A connection with no live handler must issue **none**.
Cross-check: `/dashboard/usage?tab=details` shows no new upstream rows attributable to the quota page.

---

## S5 — Backwards compatibility (SC-007)

```bash
# after the change, re-run S0 into /tmp/quota-baseline-after.json, then:
node -e '
const a=JSON.parse(require("fs").readFileSync("/tmp/quota-baseline-before.json"));
const b=JSON.parse(require("fs").readFileSync("/tmp/quota-baseline-after.json"));
const KEEP=["supported","source","plan","message","errorCode","updatedAt","quotas"];
let diffs=0;
for(const id of Object.keys(a)){
  for(const k of KEEP){
    if(JSON.stringify(a[id]?.[k])!==JSON.stringify(b[id]?.[k])){
      if(a[id]?.source==="account-quota"){ console.log("DIFF",id,k); diffs++; }
    }
  }
}
console.log(diffs===0?"SC-007 OK":"SC-007 FAILED");
'
```

Only `fallback` may be new; nothing else may differ for `source === "account-quota"` rows.

---

## S6 — Lint & regression gate

```bash
cd /Users/thanhtu1/persona/9router1
npx eslint open-sse/services/quota/ open-sse/services/usage/rateLimitHeaderCache.js \
  src/sse/services/connectionBudget.js src/shared/utils/connectionBudget.js \
  src/shared/constants/connectionBudget.js src/app/api/usage/\[connectionId\]/route.js \
  src/app/api/providers/\[id\]/route.js \
  "src/app/(dashboard)/dashboard/usage/components/ProviderLimits/"

cd tests && npx vitest run unit/quota-wall-parse.test.js unit/connection-budget.test.js \
  unit/quota-fallback-layering.test.js unit/quota-response-envelope.test.js \
  unit/quota-source-matrix.test.js unit/rate-limit-header-cache.test.js

cd .. && node tests/__baseline__/verify-no-regression.mjs
```

Expected: lint clean on touched files, new tests green, no new entries in
`tests/__baseline__/known-fails.txt`.

---

## S7 — UI evidence

Open `http://127.0.0.1:20128/dashboard/quota` and confirm, in the rendered DOM:

- wall rows show the wall message + reset countdown instead of `Quota is not available ...`
- budget rows show `used / total` with a progress bar and a "declared locally" label
- header rows show remaining/total with an observation age
- a row with all three lanes shows the wall badge first (FR-031)
- no row renders a credential or key value (FR-033)
