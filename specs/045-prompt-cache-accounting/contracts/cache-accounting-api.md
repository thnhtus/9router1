# Contracts — Prompt Cache Accounting

This feature touches three internal contracts and one diagnostic event. No new public HTTP route is required beyond the existing usage-stats API surface (`src/app/api/...usage...`), which gains the fields below.

## 1. Usage stats API (existing endpoint, extended response)

`GET` usage stats (existing path/params: time window/period). Additions in the response per scope (global + each provider):

```json
{
  "cachedTokens": 120000,
  "cacheCreationTokens": 40000,
  "savings": {
    "net": 0.42,
    "rate": 0.31,
    "unamortized": false,
    "pricingFallback": false
  },
  "hitRate": {
    "value": 0.75,
    "threshold": 0.10,
    "warn": false
  }
}
```

Invariants / contract tests:
- `usage.total = cacheRead + cacheCreation + freshInput` per provider, summed rows equal global sum (no double count). SC-001.
- `savings.unamortized === (savings.net <= 0)` always (Q3=A). SC-002/SC-003.
- `pricingFallback === true` iff at least one leg used input-rate fallback. SC-005.
- `hitRate.warn === (hitRate.value < threshold)` when any token counted; all-zero window → `warn:false`. SC-007.
- Old records without cache fields → zeros, no NaN/null in JSON. SC-008.
- Window selection changes recompute all derived fields; no cached stale warning. 

## 2. Session affinity header contract (request-side)

- Client sends existing session identifier (session header used by sticky-session routing; e.g. `X-Session-Id` / existing combo session key — implementation resolves exact header name from current auth.js session extraction).
- Gateway behavior contract:
  1. Same session header within TTL → routes to same `{connectionId, model}` if still eligible.
  2. If target ineligible → fallback per normal provider/model fallback; affinity key **retained**; diagnostic event `session_affinity_fallback` with `{provider, sessionId, from, to, reason}`.
  3. Cache miss never clears the affinity key (Q2=A). Subsequent turn can re-pin to same target if it becomes eligible again before TTL.
  4. No behavior change when client sends no session header: normal selection (round-robin sticky as today).

## 3. Marker budget diagnostic event

Emitted to the existing request-log/diagnostic event channel:

```json
{
  "event": "marker_budget_exhausted",
  "provider": "anthropic",
  "model": "claude-sonnet-4-6",
  "clientMarkerCount": 4,
  "limit": 4,
  "ts": 1735399999000
}
```

Invariants:
- Request forwarded with payload byte-identical to client's (no marker added/removed/reordered) when overflow occurs (Q1=A). SC-006.
- No event when under budget.
- Event loss must not fail the request (fire-and-forget persist).

## 4. Dashboard view contract (UI)

- Cache tab / overview cards show: hit rate, savings (net), cache-write volume, unamortized badge, pricing-fallback badge.
- Warning text/badge appears per-provider and global when `hitRate.warn`; display-only, no toast/email, no dedupe. Threshold default 10%/24h configurable.
- Marker diagnostics count + reason list available in a diagnostics panel/view filtered by window (SC-004).

No scheduled/background job contracts; everything derived on read.
