# Quickstart: Quota Source Expansion (009)

Runnable validation for the four fronts of the plan. Every step names an **existing** running
instance (`:20128`) — never start a second port (constitution V + AGENTS.md).

Prereqs:

```bash
cd /Users/thanhtu1/persona/9router1
# engine + app already running on :20128
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:20128/api/health   # expect 200
```

CLI auth header for `/api/*` (guard `src/dashboardGuard.js` expects `x-9r-cli-token`):

```bash
TOKEN=$(node -e '
const c=require("crypto"),fs=require("fs"),os=require("os"),p=require("path");
const d=p.join(os.homedir(),".9router-dev");
const mid=fs.readFileSync(p.join(d,"machine-id"),"utf8").trim();
const sec=fs.readFileSync(p.join(d,"auth","cli-secret"),"utf8").trim();
console.log(c.createHash("sha256").update(mid+"9r-cli-auth"+sec).digest("hex").slice(0,16));
')
curl -s -H "x-9r-cli-token: $TOKEN" http://localhost:20128/api/providers/client | head -c 200
```

---

## S0 — Baseline (before any change)

Purpose: prove additive-only behaviour (no drift for the 29 resolved providers).

```bash
curl -s -H "x-9r-cli-token: $TOKEN" http://localhost:20128/api/providers/client \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      const c=JSON.parse(s).connections||[];
      console.log(JSON.stringify(c.map(x=>({id:x.id,provider:x.provider,
        usageSource:x.usageSource,usageReason:x.usageReason})),null,1));
    })' > /tmp/quota-baseline-before.json
node -e 'const a=require("/tmp/quota-baseline-before.json");
  const n={}; a.forEach(x=>{n[x.usageSource]=(n[x.usageSource]||0)+1});
  console.log(a.length, n)'     # expect e.g. 30 { "account-quota":5, "unavailable":25 }
```

Record: total connections and the `usageSource` histogram.

## S1 — Reason categories resolve for all six values

```bash
curl -s -H "x-9r-cli-token: $TOKEN" http://localhost:20128/api/usage/coverage | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const r=JSON.parse(s);
  const cats=Object.keys(r.totals);
  const sum=x=>Object.values(x).reduce((a,b)=>a+b,0);
  console.log("total", sum(r.totals), "(connections)");
  console.log(r.totals);
  const byProv=sum(Object.fromEntries(Object.entries(r.byProvider).map(([k,v])=>[k,v.total])));
  if (sum(r.totals)!==byProv) throw new Error("SC-5 VIOLATED: totals != byProvider sum");
  const unknown=cats.filter(c=>!r.reasonCategories.includes(c));
  if (unknown.length) throw new Error("unknown category "+unknown);
  console.log("SC-5 OK");
});'
```

Expected: `SC-5 OK`, and every category present in `reasonCategories`.

## S2 — New account-quota handler (siliconflow / deepinfra)

Only meaningful with a connection for one of them. (Create one in the UI first, with the real key.)

```bash
CID=$(curl -s -H "x-9r-cli-token: $TOKEN" http://localhost:20128/api/providers/client \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      const c=(JSON.parse(s).connections||[]).find(x=>/siliconflow|deepinfra/.test(x.provider));
      console.log(c?c.id:"");})')
echo "connection: $CID"
curl -s -H "x-9r-cli-token: $TOKEN" "http://localhost:20128/api/usage/$CID" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const e=JSON.parse(s);
  console.log({supported:e.supported, source:e.source, reasonCategory:e.reasonCategory,
               quotas:e.quotas, errorCode:e.errorCode});
  if (e.source!=="account-quota") throw new Error("registry flags not picked up");
  if (e.reasonCategory!=="resolved") console.log("note: category", e.reasonCategory);
});'
```

Zero-safety check (R6): a provider reporting `remaining: 0` must still be `supported:true` — call it
on a depleted key if available; otherwise this is covered by
`tests/unit/quota-expansion-handlers.test.js`.

## S3 — Admin lane: no credential ⇒ `admin_required`, zero upstream calls

```bash
CID=$(curl -s -H "x-9r-cli-token: $TOKEN" http://localhost:20128/api/providers/client \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      const c=(JSON.parse(s).connections||[]).find(x=>["openai","anthropic","xai","aihubmix"].includes(x.provider));
      console.log(c?c.id:"");})')
curl -s -H "x-9r-cli-token: $TOKEN" "http://localhost:20128/api/usage/$CID" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const e=JSON.parse(s);
  console.log({reasonCategory:e.reasonCategory, reason:e.reason, supported:e.supported});
  if (e.reasonCategory!=="admin_required") throw new Error("expected admin_required");
  if (/sk-|key/i.test(JSON.stringify(e).replace(/admin API key required/i,"")))
     throw new Error("SUSPECTED SECRET ECHO in payload");
});'
```

Then add the key through the UI (or PUT) and re-run: expect `reasonCategory: "resolved"` and real
numbers, and confirm the response still contains **no** credential value.

```bash
curl -s -X PUT -H "x-9r-cli-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"providerSpecificData":{"quotaAdminKey":"<test-key>","quotaAdminOrgId":"org-test"}}' \
  "http://localhost:20128/api/providers/$CID" | head -c 400
# expect no "quotaAdminKey" in the echoed body
```

## S4 — Stale serving (FR-005)

1. Open the provider row and note the numeric reading.
2. Force an upstream failure: temporarily set a bad key (or disconnect network) for that provider.
3. Re-open → expect the last numbers, `stale: true`, `staleSince` set, and the banner
   "Quota request failed upstream. Showing last successful reading."
4. Restore the key → `stale` disappears on the next successful read.

## S5 — No extra upstream traffic on the page path

```bash
# before/after opening the quota page, count requests in the server log
tail -n 200 /tmp/9router-dev.log 2>/dev/null | grep -c 'GET /v1/' || true
```

Expected: opening `/dashboard/quota` adds **zero** `/v1/` requests (providers whose category is
`no_public_endpoint` / `web_only` / `admin_required`-without-key never call out). Reading a frame
from the coverage route adds none either.

## S6 — Unit suites (constitution V)

```bash
cd /Users/thanhtu1/persona/9router1/tests
npx vitest run unit/quota-reason-category.test.js \
               unit/quota-admin-credential.test.js \
               unit/quota-admin-lane.test.js \
               unit/quota-expansion-handlers.test.js \
               unit/quota-coverage-summary.test.js
# plus the 008 suites that must not regress:
npx vitest run unit/quota-fallback-lanes.test.js unit/quota-normalizer.test.js \
               unit/quota-source-matrix.test.js
cd .. && npx eslint open-sse/services/quotaSources.js open-sse/services/usage \
              src/shared/utils/quotaAdminCredential.js src/app/api/usage src/app/api/providers \
              'src/app/(dashboard)/dashboard/usage/components/ProviderLimits'
```

Expected: all green; eslint exit 0 (pre-existing warnings in unrelated files are not a gate).

## S7 — Additive-only proof (SC-7 style)

```bash
curl -s -H "x-9r-cli-token: $TOKEN" http://localhost:20128/api/providers/client \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      const c=JSON.parse(s).connections||[];
      console.log(JSON.stringify(c.map(x=>({id:x.id,provider:x.provider,
        usageSource:x.usageSource,usageReason:x.usageReason})),null,1));
    })' > /tmp/quota-baseline-after.json
node -e '
const before=require("/tmp/quota-baseline-before.json");
const after=require("/tmp/quota-baseline-after.json");
const byId=new Map(before.map(x=>[x.provider,x]));
let changed=[];
for (const a of after) {
  const b=byId.get(a.provider);
  if (!b) continue;
  // an unsupported provider MAY become supported (the point of the feature);
  // a previously supported provider must not lose its source.
  if (b.usageSource==="account-quota" && a.usageSource!=="account-quota") changed.push([a.provider,b,a]);
}
if (changed.length) { console.error("REGRESSION", changed); process.exit(1); }
console.log("additive-only OK");
'
```

## S8 — UI evidence

Open `http://localhost:20128/dashboard/quota` and capture:

1. the coverage strip counts, compared with S1's JSON;
2. an `admin_required` row showing the reason **and** the inline "Add admin key" action;
3. a `stale` row showing the stale banner and the last numbers;
4. a `no_public_endpoint` row still showing the legacy sentence.
