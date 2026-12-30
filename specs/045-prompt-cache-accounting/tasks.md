# Tasks: Prompt Cache Accounting

**Input**: `specs/045-prompt-cache-accounting/` — plan.md, spec.md, research.md, data-model.md, contracts/cache-accounting-api.md, quickstart.md

**Tests**: one targeted node test per story (`tests/unit/`, `node --test`, same style as `tests/unit/cache-anchor-policy.test.js`).

**Organization**: by user story. US1 = MVP. No DB migration — all derived on read.

## Format

- `[P]` = parallelizable (different files)
- `[USn]` = user story label (story phases only)

---

## Phase 1: Setup

- [x] T001 Record baseline: run `node --test tests/unit/cache-anchor-policy.test.js tests/unit/usage*.test.js` and note result in this file under "Baseline notes".

## Phase 2: Foundational (blocks all stories)

- [x] T002 [P] Add pure `computeCacheSavings({cachedTokens, cacheCreationTokens, inputRate, cachedRate, writeRate})` + `computeHitRate({cachedTokens, cacheCreationTokens, freshInputTokens})` helpers in `src/lib/db/repos/usageRepo.js` per data-model.md §2–4: missing cached/write price → input-rate fallback + `pricingFallback=true`; negative/missing → 0; zero denominator → 0, no NaN.
- [x] T003 Add `savings{net,rate,unamortized,pricingFallback}` and `hitRate{value,threshold,warn}` to `getUsageStats()` output in `src/lib/db/repos/usageRepo.js` (global + `byProvider`), honoring existing period/provider/model/account filters; `unamortized = net <= 0`; `warn = value < threshold && denominator > 0`.

## Phase 3: US1 (P1) — Correct cost accounting per cache leg

**Goal**: cached / cache-write / fresh input each priced at their own rate, no double count, legacy rows still read.
**Independent test**: feed rows with mixed cache legs + legacy rows → per-provider sum equals global, no NaN.

- [x] T004 [P] [US1] Create `tests/unit/prompt-cache-accounting.test.js` covering SC-001/SC-002/SC-005/SC-008 (per-leg pricing, no double count, pricing fallback flag, legacy zero rows).
- [x] T005 [US1] Ensure request cost calc in `src/lib/db/repos/usageRepo.js` (and the usage writer) charges cached tokens only at cached rate and cache-creation tokens only at write rate; fresh input = total − cache legs (clamp ≥ 0).
- [x] T006 [US1] Pass `savings` through the existing stats endpoint `src/app/api/usage/stats/route.js` (no new route).

## Phase 4: US2 (P2) — Dashboard shows savings, hit rate, warnings

**Goal**: cache tab shows savings/hit rate/cache-write volume, unamortized + pricing-fallback badges, per-provider + global low-hit-rate warning (display-only).
**Independent test**: load cache tab with seeded stats → cards + badges render; all-zero window shows no warning.

- [x] T007 [P] [US2] Extend `src/app/api/usage/stats/route.js` response with `hitRate{warn,threshold}` per-provider + global and expose threshold setting (default 0.10 / 24h) via existing settings surface.
- [x] T008 [P] [US2] Update cache dashboard components (`src/components/.../CacheTab.js`, `OverviewCards.js`) to render savings net, cache-write volume, unamortized & pricing-fallback badges, and display-only warning per provider + global; re-evaluated on every window change, no toast/dedupe.
- [x] T009 [US2] Add marker-diagnostics view (count + reason list by window) backed by request-log query in `src/app/api/usage/request-logs/route.js`.

## Phase 5: US3 (P3) — Session affinity keeps cache hit

**Goal**: same session header → same upstream target; target ineligible → normal fallback, key retained, diagnostic emitted.
**Independent test**: two requests with same session header hit same `{connectionId, model}`; forced ineligible target falls back and keeps key.

- [x] T010 [P] [US3] Add session-affinity map in `open-sse/utils/sessionManager.js`: key `${provider}:${sessionId}` → `{connectionId, model, lastUsedAt}`, TTL matching combo sticky state, sweep on access (in-memory, lost on restart is accepted).
- [x] T011 [US3] Wire affinity lookup/update into account selection (`open-sse/utils/auth.js` or current selector): same session → pinned target if eligible; ineligible → existing fallback path, keep key, emit `session_affinity_fallback` diagnostic; no session header → unchanged behavior.
- [x] T012 [P] [US3] Create `tests/unit/session-affinity.test.js` covering pin, fallback-with-retained-key, TTL eviction, no-header unchanged.

## Phase 6: US4 (P3) — Marker budget overflow is diagnosable

**Goal**: never mutate client markers on overflow; emit `marker_budget_exhausted` diagnostic.
**Independent test**: request with client markers ≥ limit forwarded byte-identical + one diagnostic; under budget → no diagnostic.

- [x] T013 [US4] In `open-sse/translator/concerns/cacheAnchor.js` (clientMarkers ≥ limit branch) emit fire-and-forget diagnostic `marker_budget_exhausted` `{provider, model, clientMarkerCount, limit, ts}` through the existing request-log/diagnostic channel; payload untouched.
- [x] T014 [P] [US4] Create `tests/unit/marker-budget-diagnostic.test.js` covering SC-006 (byte-identical payload on overflow, no event under budget, event failure doesn't fail request).

## Phase 7: Polish

- [x] T015 Re-run all unit tests + `npm run lint`; record output in "Baseline notes".
- [x] T016 Walk through `specs/045-prompt-cache-accounting/quickstart.md` scenarios against the running dev server port (do not open a new port); note pass/fail *(verified 2026-12-30 on `:20128`: `GET /api/usage/stats?period=24h` returns `savings` & `hitRate`, `GET /api/usage/request-logs` returns `200`, `/dashboard/usage` renders cache metrics with no `NaN`/errors; fault-injection cases covered by unit suites)*.

---

## Dependencies

Setup → Foundational → US1 → US2 → US3 → US4 (US2 depends on T002/T003 output shape; US3/US4 independent of US1/US2 once Foundational done, can run in parallel by different people).

## Parallel execution examples

- T002 + T004 first pass in parallel (different files).
- T007 + T008 in parallel; T010 + T012 in parallel; T013 + T014 in parallel.

## Implementation strategy

MVP = US1 (T001–T006): correct accounting is the precondition for any dashboard number. US2 is UI on top; US3/US4 are independent routing/observability adds.

## Baseline notes

- T001 baseline: `npx vitest run` (tests dir) on cache-anchor-policy + cache-usage tests: 3 files / 39 tests passed (node --test cannot run vitest mock-based tests; vitest is the repo runner).
- T015 targeted: 4 files / 27 tests passed; eslint clean on changed files. Full suite baseline had 17 pre-existing failing files (35 tests), unrelated to 045.
- T016 live quickstart (ego-browser, 2026-12-28): logged in to dashboard on 127.0.0.1:20128 (PID 99032, standalone build from Dec 23) and called authenticated GET /api/usage/stats?period=24h -> 200 but response lacks savings/hitRate fields; GET /api/usage/request-logs?diagnostics=1&period=24h -> returns old logs array. Live process serves stale .next/standalone build; rebuild + restart on same port required to validate new features live.
