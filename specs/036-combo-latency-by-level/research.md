# Research: Combo Latency Trace by Task Difficulty

**Spec**: `specs/036-combo-latency-by-level/spec.md`  
**Date**: 2026-12-17  
**Status**: Complete — no NEEDS CLARIFICATION

## 1) Where difficulty comes from today (and why Jev failure is already safe)

### Decision
Record the level already computed per request; do not add an LLM call and do not change routing.

### Existing mechanism (evidence)
- `open-sse/services/combo.js:getTaskLevel(body)` (lines ~69-90): prompt-text regex → L1 (greeting/trivial), L2 (simple edit), L3 default, L4 (multi-step/high-stakes keywords). Used by fusion (L1–L2 skip panel), orchestrate (subtask scaling), plan-execute fast-path.
- Smart-router path (`combo.js` ~1002-1016): seeds `body[SMART_SIGNAL] = { level: getTaskLevel(body), levelConfidence: 0.5, source: "heuristic" }` **before** awaiting Jev. Jev's late answer overwrites only when it returns a level. Confidence 0.5 < 0.7 means lossy savers stay off (`open-sse/handlers/chatCore.js` ~198-206) for the heuristic-seeded case.
- Jev resolver (`src/sse/services/systemoneRouter.js:evaluate/resolveSmartChoice`): fast-path returns `{level:1,...,rationale:"fast-path: trivial prompt"}` without an LLM call; breaker (3 fails / 30s cooldown, persisted) and 400ms `SMART_WAIT_MS` cap wait; errors return `null` (fail-open). Chat handler passes `resolveSmartChoice` only for `smart` strategy combos.
- Delegation/risk floors (`assessDelegationRisk`) may raise the level (high-risk domains) before the formula pick; the final `route.level` is the effective level.

### Implication (US2)
The fallback already exists for routing. The feature work is to **surface** that same level+provenance into `comboTrace` at creation time, not to invent a second classifier. No extra Jev call (SC-005).

### Rationale
Reusing the existing signal keeps routing behaviour unchanged (spec assumption) and is fail-open by construction.

### Alternatives considered
- Call Jev again for tracing: rejected (adds latency/cost, violates SC-005, and fails when Jev is down — the opposite of US2).
- New classifier service: rejected (duplicates `getTaskLevel` / risk logic, drift risk).

## 2) Level source taxonomy

### Decision
`levelSource` ∈ {`router`, `fast-path`, `heuristic`} (clarification Q2).

- `router`: Jev answered within the wait window and supplied a level (including formula-picked model case — the *level* came from the router call / risk floor on it).
- `fast-path`: router trivial-prompt fast path (`evaluate()` returns level 1, no Jev LLM call) — distinct because it is a deterministic router decision, not a network call and not the regex fallback.
- `heuristic`: local `getTaskLevel()` seed, used when Jev is absent (non-smart strategy), unavailable, errored, breaker-open, timed out (late answer not applied to this request), or returned no level.

### Rationale
Matches the spec's three provenance buckets and is honest about "no router confidence" cases (fast-path/heuristic) vs router-classified.

### Alternatives considered
- 2 values (router/heuristic): loses the fast-path distinction the spec names.
- 4 values adding `formula`: the formula picks the *model*, not the *level*; level still came from the router answer — would mislead.

## 3) Where to capture level + source

### Decision
Capture once at trace-creation time in `open-sse/services/combo.js` and pass into `startComboTrace(..., meta)`. `startComboTrace` writes top-level `run.level` and `run.levelSource` and persists them.

### Capture points
- `handleComboChat` (fallback/round-robin/smart): compute before `startComboTrace` at ~line 1161. Level = `body?.[SMART_SIGNAL]?.level ?? getTaskLevel(body)`. Source = from signal (`smartSignal.source === "heuristic"` → `heuristic`; `smartSignal.source` undefined but level present after Jev wrote it → `router`) or `heuristic` when no smart router ran. Detect fast-path by checking `smartResult` rationale is not available here — instead derive: if smart router path ran and signal came back with confidence 0.95 & level 1 from fast-path, mark `fast-path`. Simpler and robust: add `source` to SMART_SIGNAL when seeding (`heuristic`) and when Jev returns (`router`/`fast-path`).
- `handleOrchestrateChat`: before `startComboTrace` at ~2498 (already computes `level` at 2386) — `heuristic` (orchestrate does not call Jev router today).
- `handlePlanExecuteChat`: 3 `startComboTrace` sites (~2765, 2787, 2799) — compute `getTaskLevel(body)` once; source `heuristic` (no Jev). Fast-path branch already computes level via `getTaskLevel`.

### SMART_SIGNAL source propagation (small, contained)
- In `combo.js` seed: keep `source:"heuristic"` (already set) and keep `levelConfidence:0.5`.
- In `src/sse/services/systemoneRouter.js` `evaluate()`: when returning fast-path, include `source:"fast-path"` (and level 1). When Jev returns a level, the parsed route carries level; in the combo.js write-back (`if (smartResult?.level) body[SMART_SIGNAL] = {...}`) also set `source: smartResult.source || "router"`. Add `source:"router"` on the normal Jev return (or set in parse/apply). This keeps provenance accurate with no behaviour change.

### Rationale
Single capture point per trace creation means 100% coverage (SC-001) across strategies/entry paths, including re-entry-skip and plan-execute fast-path.

### Alternatives considered
- Read level only inside comboTrace from a global: rejected (ALS coupling, breaks non-smart paths, harder to test).
- Stamp into attempts JSON only (option B): rejected by clarification Q1.

## 4) Persistence & migration

### Decision
Add nullable `level TEXT` and `levelSource TEXT` (or `level_source`) as top-level columns; one additive migration `016-combo-trace-level.js`. Update all four persistence surfaces: `schema.js` (SQLite create), `postgres.js` (CREATE TABLE DDL + index unchanged), migration up() for SQLite, and `comboTracesRepo.js` (insert/select/rowToTrace). Supabase REST insert is schemaless on columns but we must include the fields.

### Details
- SQLite migration: `ALTER TABLE comboTraces ADD COLUMN level TEXT` / `ADD COLUMN levelSource TEXT` (guarded try/catch like other migrations; table may not exist yet → no-op, schema sync creates it). Version 16.
- `postgres.js` DDL: add `"level" TEXT, "levelSource" TEXT` to CREATE TABLE (idempotent) AND run `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` equivalents are not in the DDL list pattern — follow existing pattern: CREATE TABLE IF NOT EXISTS won't add columns to an existing table, so also add migration-style ALTER in a migration that runs for pg? Check how prior additive columns were done.
- `schema.js`: add `level`/`levelSource` columns to `comboTraces.columns`.
- `comboTracesRepo.js`: `rowToTrace` maps `level: row.level ?? null, levelSource: row.levelSource ?? row.level_source ?? null`; `appendComboTrace` includes them in pg INSERT/params, supabase payload, and SQLite INSERT.
- Back-compat: null/absent → rendered as "—" (FR-007/SC-004).

### Rationale
Follows established migration pattern (012 created comboTraces; 015 shows guarded alter/index style). Additive nullable columns are safe for existing rows.

### Alternatives considered
- JSON-only (no migration): rejected (Q1).
- New table: overkill.

## 5) API shape & per-level stats

### Decision
Extend `GET /api/combos/traces` response additively:
```json
{ "runs": [...existing, each gains level, levelSource], "now": <ms>,
  "byLevel": { "L1": {"count","avgMs","maxMs"}, ... },
  "byComboLevel": { "<combo>": { "L1": {...}, ... } } }
```
Compute server-side over the returned runs (pure function, easy to unit test). Existing fields untouched (FR-009).

### Rationale
Server-side summary is testable and keeps the UI dumb; additive field does not break existing consumers (FallbackChainCard reads `runs`/`now`).

## 6) Dashboard

### Decision
- `FallbackChainCard.js`: show a small level badge (`L1`..`L4` or `—`) on each run row and in the chain header; tooltip shows `levelSource`. Add client-side filter chips (All/L1/L2/L3/L4) over `data.runs`. Render missing level as `—`.
- Optional small summary line using `data.byLevel` (count/avg/worst) for the selected filter — cheap, no new page.
- No new page/route (spec).

### Rationale
Meets FR-007/SC-003 with minimal surface area on the existing monitor.

## 7) Testing strategy

### Decision
- Unit (vitest, `tests/unit/`): `comboTrace` records level/levelSource and persists it (mock repo / in-memory); `rowToTrace` round-trips; summary function computes count/avg/max and ignores null-level runs; `getTaskLevel`-source mapping (heuristic vs router signal). Reuse existing combo test patterns.
- Verify no regression: `node __baseline__/verify-no-regression.mjs` (from `tests/`).
- Lint: `npx eslint .` on changed files.
- Live (port 20128, running instance): send one trivial and one multi-step request through a combo, then `GET /api/combos/traces` and confirm `level`/`levelSource` present and `byLevel` populated. Do NOT start a new server.

### Rationale
Constitution V: evidence-verified; baseline regression, not raw green.

## 8) Constitution alignment

| Principle | Status | Note |
|---|---|---|
| I. Provider-agnostic engine | PASS | Level capture stays in `open-sse/services/combo*.js` (engine) + `src/sse/services/systemoneRouter.js` signal source tag; no app/dashboard import into open-sse. |
| II. Format fidelity | N/A | No translator/format change. |
| III. Fail-open | PASS | Trace/meta already fail-open; level read is `?? getTaskLevel()` fallback; migration guarded; summary tolerates null. |
| IV. Config-driven | PASS | No hardcoded model/provider lists; reuses existing `getTaskLevel`/SMART_SIGNAL. |
| V. Evidence-verified | PASS | Baseline regression + lint + live 20128 verification planned in quickstart. |

No gate violations. No Complexity Tracking entries needed.
