# Quickstart: Combo Latency Trace by Task Difficulty

**Spec**: `specs/036-combo-latency-by-level/spec.md`  
**Plan**: `specs/036-combo-latency-by-level/plan.md`

This is a validation/run guide, not an implementation recipe. All commands run from repo root `/Users/thanhtu1/persona/9router1`.

## Prerequisites
- Dependencies installed (`node_modules/`), Node ≥22.5.
- For live checks: the 9Router server already running on **port 20128** (see repo AGENTS rule — do NOT start a new port). Dashboard auth cookie available (see existing `/tmp` helper scripts or login via `/api/auth/login`).
- A combo exists (e.g. `auto` or any configured combo) on the running instance.

## 1. Unit / regression checks
```bash
cd tests && npx vitest run unit/<new-combo-trace-level-test>.test.js
cd tests && node __baseline__/verify-no-regression.mjs
cd .. && npx eslint open-sse/services/combo.js open-sse/services/comboTrace.js \
  src/sse/services/systemoneRouter.js src/lib/db/repos/comboTracesRepo.js \
  src/lib/db/migrations/016-combo-trace-level.js src/lib/db/schema.js src/lib/db/postgres.js \
  src/app/api/combos/traces/route.js \
  "src/app/(dashboard)/dashboard/combos/FallbackChainCard.js"
```
Expected: new tests pass; baseline unchanged vs `tests/__baseline__/known-fails.txt` (no new failures); eslint exit 0.

## 2. Migration / persistence check (no live server needed)
- Existing DB with old `comboTraces` rows: start/require the DB layer (or run migration via existing migration runner) → migration 016 applies; `PRAGMA table_info(comboTraces)` shows `level`, `levelSource`; old rows have `NULL`.
- Insert a trace with `level:'L3', levelSource:'heuristic'` via `appendComboTrace` then `listRecentComboTraces(1)` returns them (`rowToTrace` round-trip).
- Restart persistence: after server restart, `GET /api/combos/traces` still shows stored `level`/`levelSource` for persisted runs (FR-006).

## 3. Live verification (port 20128, existing server)
1. Capture the current auth cookie for the dashboard API (existing login flow).
2. Send through a combo:
   - a trivial prompt (`hi`) → expect `level: "L1"` (source `heuristic` or `fast-path` depending on strategy/Jev)
   - a multi-step/high-stakes prompt (e.g. lines with numbered steps + "migration/architecture") → expect `level: "L4"`
3. Read traces:
```bash
curl -s -H "Cookie: <auth-cookie>" http://127.0.0.1:20128/api/combos/traces | jq '.runs[0] | {combo, strategy, level, levelSource}, .byLevel'
```
Expected: newest run has non-null `level` and `levelSource`; `byLevel` has a bucket for that level with count ≥ 1 and numeric `avgMs`/`maxMs`.

## 4. Jev-down fallback check (US2)
Force the router to fail (e.g. temporarily set the router model/combo config to an unavailable router model via the existing settings/API, or rely on Jev breaker-open state observed on the Jev Router page):
1. Send a trivial prompt and a multi-step prompt through a `smart` combo.
2. Confirm the combo still answers within the normal routing wait (no added delay beyond the existing 400 ms window; circuit breaker open skips the router entirely).
3. `GET /api/combos/traces` → `level` is still populated (`L1` for trivial, `L3`/`L4` for multi-step) and `levelSource` is `"heuristic"` (or `"fast-path"` if the trivial fast path applied).
4. Restore the router config afterwards.

## 5. Dashboard check (SC-003 / SC-004)
Open `/dashboard/combos` (existing combo monitor):
- Newest runs show a level badge (`L1`–`L4`) with a provenance tooltip; older runs without level show `—` without errors.
- Level filter chips filter the run list; summary (if present) shows count/avg/worst per level and matches the API `byLevel`.
- Existing monitor fields (strategy, attempts, durations, cost) render unchanged.

## Evidence to report at implementation completion
- Vitest targeted test counts + baseline regression compare result.
- ESLint exit code on changed files.
- Live HTTP status + trace JSON excerpt (level/levelSource/byLevel) from port 20128.
- Note whether Jev-down scenario was verified live or only unit-tested.
