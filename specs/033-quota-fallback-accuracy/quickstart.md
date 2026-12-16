# Quickstart — Quota Fallback Accuracy Validation

**Feature**: 033-quota-fallback-accuracy | **Date**: 2026-12-16

Prerequisites: repo root `/Users/thanhtu1/persona/9router1`; the running instance on `http://127.0.0.1:20128` (do NOT start a new port/server; read the dashboard auth token from `~/.9router-dev` as existing session tooling does — never print keys). DB read-only: `~/.9router-dev/db/data.sqlite`.

## 1. Unit tests (targeted)

```bash
cd tests
npx vitest run unit/quota-fallback-lanes.test.js unit/quota-wall-classification.test.js \
  unit/quota-fallback-cost-known.test.js unit/usage-connection-windows.test.js \
  unit/quota-row-merge.test.js unit/rate-limit-header-cache.test.js
```

Expected: all green. Coverage mapped to the spec:

| Test file | Covers |
|---|---|
| `quota-wall-classification.test.js` | FR-005/FR-006 — matrix in `contracts/wall-classification.md` |
| `usage-connection-windows.test.js` | FR-002/FR-003 — failed/pending rows excluded from requests; token/cost sums over successful rows only; UTC period starts |
| `quota-fallback-cost-known.test.js` | FR-008 — `costKnown` true only with pricing (incl. free ZERO_PRICING); unknown cost omitted from reading and cost budget |
| `quota-row-merge.test.js` | FR-004 — 6 envelope buckets + fallback readings → 6 rows, no dupes by key/name; appended when only badge lane present |
| `quota-fallback-lanes.test.js` (existing) | FR-007/FR-009/FR-011 — UTC label present, lane precedence preserved, account-quota untouched |

## 2. Lint

```bash
cd /Users/thanhtu1/persona/9router1
npx eslint src/lib/db/repos/usageRepo.js open-sse/services/quota/fallback.js open-sse/services/quota/wall.js \
  src/sse/services/connectionQuotaStatus.js \
  "src/app/(dashboard)/dashboard/usage/components/ProviderLimits/index.js" \
  "src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js"
```

Expected: no output, exit 0.

## 3. Live verification on the running instance (20128)

a. Fetch quota for a no-quota connection (e.g. cloudflare-ai connection id from `providerConnections`) and confirm:
- `source` = `local-usage` (or wall if lastError is quota-related), `quotas` has `forwarded_{tokens,requests}_{daily,weekly,monthly}` — 6 buckets at most.
- message/labels state UTC boundary.
- `costKnown` present; no `$0` cost presented when unknown.

Compare immediately against DB read-only counts for the same UTC window:

```sql
SELECT COUNT(*) FILTER (WHERE status IS NULL OR (status NOT LIKE '%FAIL%' AND status NOT LIKE '%ERROR%' AND status NOT LIKE '%PENDING%')) AS requests,
       SUM(CASE WHEN status IS NULL OR (status NOT LIKE '%FAIL%' AND status NOT LIKE '%ERROR%' AND status NOT LIKE '%PENDING%')
                THEN COALESCE(promptTokens,0)+COALESCE(completionTokens,0) ELSE 0 END) AS tokens
FROM usageHistory
WHERE connectionId = '<connId>' AND timestamp >= '<UTC period start ISO>';
```

Expected: API `forwarded_requests_daily.used` == requests; `forwarded_tokens_daily.used` == tokens (accounting for requests arriving after the API call).

b. Wall classification live-ish check (read-only DB seed not needed): test the pure `parseWall` through the unit matrix; optionally verify an existing connection whose `lastError` is "[404] account has not activated the model" (byteplus) no longer returns a `quota-wall` reading ("throttling") — `/api/usage/<connId>` `fallback.readings[].origin` must not contain `quota-wall`.

c. Dashboard `/dashboard/quota`: for a local-usage connection expect exactly 6 rows (no duplicated labels) and a quota count of 6; each daily/weekly/monthly row label states UTC.

d. Account-quota providers regression: `/api/usage/<connId>` for `commandcode`, `github`, `openrouter` keeps existing fields (`source: account-quota`, same quotas keys `Credits`/`Session (5h)` etc.).

## 4. Completion report requirements

Separate verified (vitest paths + counts, eslint exit, live status/fields) from not verified (e.g. browser pixel check if only API inspected). No secrets in output.
