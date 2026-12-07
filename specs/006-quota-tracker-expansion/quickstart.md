# Quickstart — Quota Tracker Expansion

**Date**: 2026-12-07 | **Ref**: [plan.md](plan.md), [data-model.md](data-model.md), [contracts/](contracts/)

## Prerequisites

- Dev instance already running — **do not start a new server**. Current listener: `http://127.0.0.1:20128` (verified via `lsof -nP -iTCP -sTCP:LISTEN`, PID 93257).
- Tests live in the independent `tests/` package: `cd tests && npx vitest run <path>`.
- No new env vars, no DB migration.

## 1. Read-only baseline (before any change)

```bash
cd /Users/thanhtu1/persona/9router1

# coverage facts
node -e "const d=require('./docs/quota-tracker-active-inventory.json');console.log(d.summary)"

# current gate
grep -n "isUsageEligible" -A3 src/app/api/providers/client/route.js
```

Expected today: `active:130, supported:29, missingUsage:101`.

## 2. Envelope + source resolution (unit)

```bash
cd tests && npx vitest run unit/quota-source-matrix.test.js
cd tests && npx vitest run unit/quota-normalizer.test.js
```

Expected:
- every inventory id resolves to exactly one of `account-quota` / `rate-limit-header` / `unavailable`;
- `normalizeUsage()` keeps `quotas` object shape and always sets `supported`, `source`, `updatedAt`;
- unsupported result has empty `quotas` and a non-empty `reason`.

## 3. API contract (live, existing port)

```bash
# supported connection (pick any id from the quota page)
curl -s "http://127.0.0.1:20128/api/usage/<connectionId>" | jq '{supported,source,updatedAt,quotaKeys:(.quotas|keys)}'

# unsupported provider connection → still HTTP 200, supported:false
curl -s -o /tmp/q.json -w "%{http_code}\n" "http://127.0.0.1:20128/api/usage/<unsupportedConnectionId>"
jq '{supported,source,reason,errorCode}' /tmp/q.json

# providers client gains usageSource
curl -s "http://127.0.0.1:20128/api/providers/client?page=1&pageSize=20" \
  | jq '.connections[0:3] | map({provider,usageSource})'
```

Expected: HTTP 200 for both supported and unsupported; `reason` present only when `supported:false`; no token/secret strings in output.

## 4. Two-way coverage check (the SC-001 proof)

```bash
node scripts/quota-coverage-check.mjs --base http://127.0.0.1:20128
# (script created in Batch 2; until then use the temporary inline check below)
node -e "fetch('http://127.0.0.1:20128/api/providers/client?page=1&pageSize=500').then(r=>r.json()).then(d=>{const inv=require('./docs/quota-tracker-active-inventory.json');const ids=new Set(inv.active.map(p=>p.id));const returned=new Set(d.connections.map(c=>c.provider));const unknown=[...returned].filter(p=>!ids.has(p));const missing=[...ids].filter(p=>!returned.has(p));console.log('inventory',ids.size,'returned',returned.size,'unknownIds',unknown.length,'notConnected',missing.length);process.exit(unknown.length?1:0)})"
```

Expected: `inventory=130  resolved=130  unknownIds=0` and exit code 0. Any id in the inventory without a resolvable source, or any returned provider id outside the inventory, exits non-zero.

## 5. UI check

Open `http://127.0.0.1:20128/dashboard/quota`:
- supported rows render quota bars as before;
- unsupported-but-connected rows render a muted "Not available" badge with the reason;
- no row shows a fabricated 0%/100% bar for an unsupported provider.

## 6. Regression guard

```bash
cd tests && npx vitest run unit/kimi-usage.test.js unit/ollama-usage.test.js
npx eslint open-sse/services/usage.js open-sse/services/usage/normalize.js \
  open-sse/services/quotaSources.js open-sse/utils/rateLimitHeaderCache.js \
  'src/app/api/usage/[connectionId]/route.js' src/app/api/providers/client/route.js
```

Expected: existing usage tests unchanged in result set (compare against `tests/__baseline__/known-fails.txt`), eslint exit 0 on changed files.
