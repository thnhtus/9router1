# Phase 0 Research & Resolutions: Prompt Cache Accounting

Feature: `045-prompt-cache-accounting` · Date: 2026-12-28
All Technical Context unknowns from `plan.md` are resolved below. No NEEDS CLARIFICATION remains.

## 1. Marker overflow — leave client payload untouched

- **Decision**: `applyPromptCachePolicy` never adds, removes, or reorders `cache_control` / `prompt_cache_key` markers already present in client payload. On overflow (client marker count ≥ provider `markerLimit`), the function returns the payload unchanged AND reports a diagnostic (`marker budget exhausted`, including provider, model, client marker count, limit).
- **Rationale**: Principle III (fail-open) + US3.5/US4.2 clarified acceptance; mutating client markers risks breaking the client's own breakpoint strategy and cache-hit assumptions, and makes retry behavior unpredictable.
- **Alternatives considered**: B) drop surplus client markers to free slots for gateway markers — rejected: rewrites client intent, can silently invalidate cache the client is relying on. C) relocate/merge client markers to last breakpoint — rejected: same intent-mutation risk, plus more code for no measurable cost benefit in v1.
- **Mechanism**: `applyPromptCachePolicy` today returns only the (possibly mutated) body with side effects only on overflow. Add an out-param / return object: `{ body, diagnostics: [{ type: "marker_budget_exhausted", provider, model, clientCount, limit }] }` (backwards-compat: existing callers read `.body`). Diagnostics flow to the same request-log/meta path that carries `usage` (see §5).

## 2. Reconnect / cache-miss session stickiness

- **Decision**: Session affinity key = `${provider}:${sessionId}` (fall back to `${provider}:${comboName}` when no session id). On retry/reconnect, route to the same upstream account/connection/model when that target is still eligible; on cache miss, the normal fallback chain runs (provider fallback → model fallback), and the session key is **retained** (not cleared) so subsequent turns can re-warm. Diagnostics logged on both "sticky target still alive → pinned" and "sticky target dead/unavailable → fell back to {target}".
- **Rationale**: US3.5/US3.2 clarified acceptance; clearing the key would force cold-cache re-runs and waste the warm prefix that survived on another target.
- **Alternatives considered**: B) always re-pick fresh target — rejected: guarantees cache miss on reconnect, contradicts spec. C) sticky only within same provider, never re-pick model — rejected: model fallback is a stated requirement of the provider-fallback feature.

## 3. "Unamortized" threshold direction

- **Decision**: Compute from **cumulative net savings over the selected window** (same formula as existing `computeSavings`: `cached×(input−cachedRate) − created×max(0, write−input)`), flag when `net ≤ 0` within that window.
- **Rationale**: US2.4 clarified acceptance; matches the "savings" definition already in the spec so there is exactly one source of truth for the number and its sign.
- **Alternatives considered**: B) per-request `cacheCreation > cacheRead` — rejected: per-request noise; a write-heavy first turn followed by many reads still nets positive. C) per-session aggregation — rejected: session granularity not needed for v1 and complicates the DB aggregation (no session column on usage rows yet).

## 4. Warning threshold direction (per-provider + global)

- **Decision**: Evaluate hit-rate warning **per-provider AND global** over the selected window; display-only (no notification, no dedupe, re-evaluated on every dashboard load). Default threshold 10% over 24h, overridable via existing settings surface.
- **Rationale**: US2.2/US2.3 clarified acceptance; per-provider gives actionable signal ("Anthropic cache stopped hitting") while global catches systemic issues.
- **Alternatives considered**: B) global only — rejected: hides a single-provider regression. C) per-combo — rejected: combo granularity is already covered by per-provider drill-down in the dashboard; adding a third axis multiplies config surface without new signal in v1.

## 5. Marker diagnostics plumbing (request log path)

- **Decision**: Diagnostics from `applyPromptCachePolicy` are attached to the request context (next to `usage`) in `chatCore` and persisted via the existing usage/diagnostic event channel — no new API endpoint, no new DB table; a new `event` type reuses the existing request-log schema (`{ event: "marker_budget_exhausted", provider, model, clientCount, limit, ts }`).
- **Rationale**: spec SC-004 (count + reasons view) only requires storage + aggregation; reusing the event channel avoids schema migration and matches the "diagnostic event" language in the spec.
- **Alternatives considered**: dedicated DB table for cache diagnostics — rejected for v1 (no retention/purge policy needed yet); can be added if volume grows.

## 6. Session affinity store shape

- **Decision**: In-memory TTL map `sessionId → { provider, connectionId, model, lastUsedAt }`, same lifecycle pattern as existing combo sticky-state (`systemoneRouter.js` / `combo.js`). Persist nothing to disk in v1; lost affinity on restart is acceptable (cache re-warm cost < implementation cost of durable store).
- **Rationale**: Principle I/YAGNI; affinity is a latency/cost optimization, not correctness.
- **Alternatives considered**: Redis/durable store — rejected: no cluster persistence requirement in scope.

## 7. Cost formula edge cases

- **Decision**: When a model has cached-price or write-price unset, fall back to input price for that leg (existing `computeSavings` behavior) and surface a "fallback pricing" flag in the summary row so users can distinguish exact vs. estimated savings.
- **Rationale**: SC-005 fallback requirement; explicit flag prevents silent estimation.
- **Alternatives considered**: exclude unpriced legs from the total — rejected: hides real cache behavior; better to estimate + flag.
