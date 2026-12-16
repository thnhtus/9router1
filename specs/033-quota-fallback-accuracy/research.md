# Research — Quota Fallback Accuracy

**Feature**: 033-quota-fallback-accuracy
**Date**: 2026-12-16

## Findings from live review (2026-12-16, instance 127.0.0.1:20128)

- `GET /api/usage/<connId>` for no-quota providers (cloudflare-ai, agnes, plugsky, …) returns `source: "local-usage"` with 6 buckets (`forwarded_{tokens,requests}_{daily,weekly,monthly}`) — values match `usageHistory` sums exactly at the API timestamp.
- `COUNT(*)` in `readConnectionUsage` (`src/lib/db/repos/usageRepo.js`) counts every row of `usageHistory`, including rows whose status is `FAILED 400/403/503/...` (failed rows carry 0 tokens / 0 cost).
- `ProviderLimits/index.js` appends `data.fallback.readings[*].usedOnly` buckets on top of `parseQuotaData(provider, data)` rows; `parseQuotaData` default branch never sets `.key`, so the guard `parsedQuotas.some(row => row.key === key)` never matches → every forwarded bucket is rendered twice (6 → 12 rows, "12 quotas").
- Windows come from `connectionBudgetPeriodStart()` in `src/shared/utils/connectionBudget.js` — UTC day/week/month; the UI rows don't state the UTC boundary.
- `parseWall()` (`open-sse/services/quota/wall.js`) classifies by status code first: 401/403 → AUTH; unmatched text → THROTTLE. Observed: byteplus `lastError` "[404]: Your account … has not activated the model …" renders "Provider is throttling this account — reset time unknown"; agnes/vertex 403 quota messages are dropped as AUTH.
- `calculateCost()` (`usageRepo.js`) returns 0 when `getPricingForModel()` returns null (unknown pricing) as well as when pricing is `ZERO_PRICING` (true free). Forwarded usage message only prints `$` when cost > 0, but declared cost-budget readings show `$0.00 / $X` and never trip for unpriced providers.

## Decisions

### D-001 — Successful request predicate

**Decision**: A usage row is "successful" when its status is NULL or matches neither `%FAIL%`, `%ERROR%`, nor `%PENDING%` (case-insensitive), i.e. the same predicate already used by `getConnectionLastSuccessAt` and the daily stats queries in `usageRepo.js`. Failed statuses in the DB are written as `FAILED <code>`, pending as `PENDING`, successful as `ok` / legacy `success`.
**Rationale**: One convention across the repo; keeps legacy `success` and future statuses that aren't failures counted, and automatically excludes `FAILED*`/`PENDING` per FR-002.
**Alternatives**: `status IN ('ok','success')` (too narrow — drops NULL); filter only in UI (leaves API semantics wrong).
**Applied to**: `readConnectionUsage()` — `requests`, `tokens`, `cost` aggregates all restricted to successful rows.

### D-002 — UTC window boundary visibility

**Decision**: Keep UTC boundaries (`connectionBudgetPeriodStart`) and surface them: forwarded-usage bucket labels carry the window + boundary (e.g. `Daily (UTC) tokens forwarded`) and the reading message names the reset boundary (`daily 00:00 UTC`).
**Rationale**: Provider quotas in this codebase already use UTC resets (FR-007); changing to local time would break the existing budget contract; a visible label removes the operator confusion at UTC+7.
**Alternatives**: browser-local windows (shifts every existing budget period), silent UTC (status quo problem).

### D-003 — Cost known vs unknown

**Decision**: Persist a `costKnown` boolean when cost is computed in `calculateCost()`: `true` only when `getPricingForModel()` returned a pricing object (including `ZERO_PRICING` free models), `false` when null/exception; store it inside the existing `usageHistory.meta` JSON (no schema migration). `readConnectionUsage` also returns `costKnown` for a window (any successful row with `costKnown !== false`; legacy rows without the flag infer known when `cost > 0` or the model is a declared free model via `isFreeModel`). `usageReading()`/`budgetReading()` omit the cost figure (or render "unknown") when `costKnown` is false.
**Rationale**: Distinguishes "free = $0" from "we don't know the price"; additive JSON keeps all stored/consumed shapes stable (spec 008 FR-032).
**Alternatives**: NULL in `cost` column (migration + breaks simple SUM consumers), lookup pricing per row at read time (drift if pricing table changes).

### D-004 — Wall classification

**Decision**: Classify quota wall from message content before status code: auth/credential wording → AUTH (never a quota wall); quota/allowance/credit/rate-limit wording → PAYMENT/ALLOWANCE/THROTTLE (including behind 402/403); model/resource errors — "model not found", "model not activated", "unknown model", "not supported", "does not exist", invalid request — are **not** walls (`parseWall` returns null). Unrecognised block messages no longer default to a throttling wall unless a 429/rate-limit signal is present.
**Rationale**: FR-005/FR-006; matches observed real `lastError` strings (byteplus 404, agnes/vertex 403 quota, gemini 429 quota).
**Alternatives**: keep status-first rule and patch provider-specific strings (rejected: hardcoded providers break constitution IV).

### D-005 — Dedupe fallback buckets in the quota UI

**Decision**: Keep `parseQuotaData()` as the single normaliser but make it preserve the envelope bucket key (`key`) on default-branch rows; in `ProviderLimits/index.js` collect `usedOnly` fallback buckets keyed by bucket key (and by display name as fallback) and skip any bucket already present. Extract the merge as a pure helper (e.g. `mergeQuotaRows(parsed, fallback, envelope)` in `ProviderLimits/utils.js`) so it can be unit-tested without React.
**Rationale**: Fixes duplicate rows for local-usage envelopes while still appending forwarded totals beside wall/header/budget badges as spec 008 FR-016 requires.
**Alternatives**: suppress the fallback loop entirely (loses forwarded totals next to wall readings), dedupe only by label in JSX (untestable, brittle).

## Existing tests that constrain the change

- `tests/unit/quota-fallback-lanes.test.js` — lanes, precedence, used-only buckets.
- `tests/unit/rate-limit-header-cache.test.js`, `tests/unit/usage-*.test.js` (many usage-lookup tests).
- New targeted tests: usageRepo success aggregate, wall classification matrix, fallback usage reading/budget unknown cost, quota row merge helper.
