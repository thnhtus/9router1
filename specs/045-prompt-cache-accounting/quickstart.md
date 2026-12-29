# Quickstart Validation — Prompt Cache Accounting

Runnable scenarios proving each user story end-to-end. All URL/route names assume existing usage-stats + dashboard surfaces; adjust path if repo conventions differ. No implementation code here — commands + expected outcomes.

## Prerequisites

- Repo at `/Users/thanhtu1/persona/9router1`, Node deps installed.
- Existing app running on its normal port (do NOT open a new port — use the running dev/prod server per project rule). Determine port with `lsof -i -P -n | grep LISTEN | grep node`.
- A test usage record set or an actual cached request against a provider that returns `cache_read_input_tokens` / `cache_creation_input_tokens`.

## US1 — Cost breakdown correctness (P1)

1. Seed/send one usage record: `promptTokens=1000, cachedTokens=600, cacheCreationTokens=200, model` with known pricing (input 3/M, cached 0.3/M, write 3.75/M).
2. Read the usage stats endpoint/dashboard for that window.
3. **Expected**: net savings = `600×(3−0.3)/1e6 − 200×(3.75−3)/1e6` = positive value matching formula; cached tokens are not charged at input rate again; `pricingFallback=false`.
4. Repeat with a model that has no cached/write price → `savings.net=0` contribution with `pricingFallback=true`; no crash/NaN.
5. Remove cache fields from a record (legacy row) → zeros, no NaN, no error.

## US2 — Dashboard savings + hit-rate warning (P2)

1. With the window selected, view dashboard cache card: hit rate, net savings, cache-write volume, savings rate visible.
2. Seed a window where cached read < cache write cost → `unamortized` badge shown (net ≤ 0).
3. Seed a provider with hitRate < 10% over 24h → warning shown for that provider AND global (display only, no toast/notification). Switch window → warning recomputed.
4. All-zero window → no warning.
5. Change threshold in settings → warning respects new threshold after reload.

## US3 — Session affinity on retry/reconnect (P3)

1. Send request #1 with session header `X-Session-Id: s1` (or existing key) → record chosen `{connectionId, model}` (log/trace).
2. Send request #2 same session within TTL → **Expected**: same target pinned (log shows pinned), no new selection.
3. Simulate target unavailable (disable connection / force error) → request falls back to another target; log `session_affinity_fallback`; **session key still present** (inspect in-memory store or next log).
4. Re-enable target; with session TTL not expired, request #3 → re-pins to original target (hit cache possible).
5. No session header → normal round-robin sticky behavior unchanged.

## US4 — Marker budget overflow diagnostics (P3)

1. Craft request for Anthropic/model with client markers count = limit (e.g. 4).
2. Send via gateway → **Expected**: forwarded payload markers identical to client payload (byte-identical marker set, same order, no additions). Request succeeds.
3. Diagnostics view/window shows event count incremented with reason `marker_budget_exhausted` and provider/model breakdown.
4. Under-budget request → no event count change, gateway may add its own marker per normal policy.
5. Tracker/db persist failure (simulate) → request still succeeds (fire-and-forget diagnostic).

## Global assertions

- Sum of per-provider `usage` equals global summary (no double count).
- No new DB migration needed; data dir works with old rows.
- Run existing test suite (repo: `npm test` or equivalent script; verify in package.json before running) — all existing tests pass.
