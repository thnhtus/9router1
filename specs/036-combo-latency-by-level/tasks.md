---

description: "Task list for Combo Latency Trace by Task Difficulty"
---

# Tasks: Combo Latency Trace by Task Difficulty

**Input**: Design documents from `specs/036-combo-latency-by-level/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/combo-traces-api.md, quickstart.md

**Tests**: Included (constitution V requires evidence-verified change; plan/quickstart mandate targeted vitest + baseline regression + live 20128 verification).

**Organization**: Tasks are grouped by user story to enable independent implementation and testing.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: US1 / US2 / US3
- Exact file paths are relative to `/Users/thanhtu1/persona/9router1`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Additive persistence layer for `level` and `levelSource` on combo traces (blocking all stories).

- [ ] T001 Create guarded migration `src/lib/db/migrations/016-combo-trace-level.js` (version 16): `ALTER TABLE comboTraces ADD COLUMN level TEXT` and `ADD COLUMN levelSource TEXT`; no-op if table missing; swallow duplicate-column errors (follow 014/015 style) and register `m016` in `src/lib/db/migrations/index.js`
- [ ] T002 [P] Add `level: "TEXT"` and `levelSource: "TEXT"` to `comboTraces.columns` in `src/lib/db/schema.js`
- [ ] T003 [P] Update Postgres DDL in `src/lib/db/postgres.js`: add `"level" TEXT, "levelSource" TEXT` to the `comboTraces` CREATE TABLE and append two idempotent `ALTER TABLE "comboTraces" ADD COLUMN IF NOT EXISTS ...` statements to the `DDL` array
- [ ] T004 Update `src/lib/db/repos/comboTracesRepo.js`: carry `level`/`levelSource` in `appendComboTrace` (pg INSERT columns+params, Supabase payload, SQLite INSERT) and map them in `rowToTrace` (`row.level ?? null`, `row.levelSource ?? row.level_source ?? null`)

**Checkpoint**: Persistence ready.

---

## Phase 2: Foundational (Blocking Prerequisites for US1/US2/US3)

**Purpose**: Top-level trace fields, level normalization helper, and capture plumbing shared by all stories.

- [ ] T005 In `open-sse/services/comboTrace.js`: accept `meta.level` / `meta.levelSource` in `startComboTrace`, write top-level `run.level` / `run.levelSource` (validated: level `L1`–`L4` or null; source canonical `router|fast-path|heuristic` or null), include both in `persistTrace`/`appendComboTrace` payload. Run stays additive; never throw (fail-open)
- [ ] T006 In `open-sse/services/combo.js` export/define a small pure helper `normalizeLevel(v)` (accepts `"L1".."L4"`, `1..4`, or null → `"L3"` default) and `canonicalLevelSource(v)` (accepts `router|fast-path|heuristic`, else `heuristic`); reuse in capture sites below. Export `getTaskLevel` if not already exported so trace capture and tests can use it
- [ ] T007 In `src/app/api/combos/traces/route.js`: response passes through each run's `level`/`levelSource` (already via `listComboTraces` → `rowToTrace`; verify returned `runs` include them) — ensure legacy rows serialize as `null` without changing any existing field

**Checkpoint**: Trace record and API can carry `level`/`levelSource` top-level.

---

## Phase 3: User Story 1 - Record task difficulty on every combo trace (Priority: P1) 🎯 MVP

**Goal**: Every new combo run (all strategies/entry paths) records a top-level L1–L4 `level` and persists it; legacy traces render as null.

**Independent Test**: Send trivial vs multi-step requests through a combo; `GET /api/combos/traces` newest run has matching `level`; restart keeps it; old rows have `level: null`.

- [ ] T008 [P] [US1] Write unit test `tests/unit/combo-trace-level-036.test.js` covering: `startComboTrace(..., {level:'L3',levelSource:'heuristic'})` writes top-level fields; `persistTrace` payload carries them; repo `rowToTrace` round-trips both and returns null for legacy rows; `normalizeLevel` maps 1..4 / "L1".."L4" / invalid → "L3"
- [ ] T009 [US1] In `open-sse/services/combo.js`, capture level+source at the general `startComboTrace` site (~line 1161 in `handleComboChat`): compute `signal = body?.[SMART_SIGNAL]`, `level = normalizeLevel(signal?.level ?? getTaskLevel(body))`, `levelSource = canonicalLevelSource(signal?.source ?? "heuristic")`, pass as 4th meta arg to `startComboTrace`
- [ ] T010 [US1] In `open-sse/services/combo.js`, capture the same at `handleOrchestrateChat` (~line 2498, reuse the already-computed `level`) and at all three `handlePlanExecuteChat` `startComboTrace` sites (~lines 2765, 2787, 2799; compute `getTaskLevel(body)` once at top of that function and reuse, source `heuristic`)
- [ ] T011 [US1] Verify persistence end-to-end: run `cd tests && npx vitest run unit/combo-trace-level-036.test.js` and `cd tests && node __baseline__/verify-no-regression.mjs`, confirm no new failures vs `tests/__baseline__/known-fails.txt`; `npx eslint` the changed files

**Checkpoint**: US1 done — level present on every new trace, persisted, backward compatible.

---

## Phase 4: User Story 2 - Difficulty classification still works when Jev is down (Priority: P1)

**Goal**: Provenance (`router | fast-path | heuristic`) recorded accurately; Jev unavailable/error/timeout/breaker-open still yields a heuristic level with no added wait and no failed request.

**Independent Test**: With Jev failing/breaker open, send trivial + multi-step prompts through a smart combo: responses succeed within existing routing wait; trace has level with `levelSource: "heuristic"`. With Jev working: `levelSource: "router"` (or `"fast-path"` for trivial fast path).

- [ ] T012 [P] [US2] Extend `tests/unit/combo-trace-level-036.test.js` (or add sibling test file) for provenance: seed signal `{source:"heuristic"}` → trace `heuristic`; Jev return `{level, source:"router"}` → `router`; fast-path return `{level:1, source:"fast-path"}` → `fast-path`; `resolveSmartChoice` returns null / rejects → heuristic level, request not failed; late answer past 400ms wait does not change current trace level
- [ ] T013 [US2] In `src/sse/services/systemoneRouter.js` `evaluate()`: include `source: "fast-path"` on the trivial fast-path return object and `source: "router"` on the normal parsed route return (no behavior/level change). Also ensure `parseSystemOneRouteAnswer`/evaluate returns are unchanged otherwise
- [ ] T014 [US2] In `open-sse/services/combo.js` SMART_SIGNAL write-back (~line 1013): when `smartResult?.level`, also persist `source: smartResult.source || "router"` on `body[SMART_SIGNAL]`; keep the pre-Jev seed `{level: getTaskLevel(body), levelConfidence: 0.5, source: "heuristic"}` untouched so timeout/error/breaker keeps `heuristic`
- [ ] T015 [US2] Run targeted tests for provenance + existing combo smart-router tests (e.g. `tests/unit/combo-*.test.js` related to smart/orchestrate/plan-execute) and confirm no new baseline failures

**Checkpoint**: US2 done — provenance honest, Jev failure never loses the level and never blocks/fails the request.

---

## Phase 5: User Story 3 - Latency viewable/groupable by difficulty (Priority: P2)

**Goal**: API exposes additive per-level latency summary; dashboard shows level badge + provenance tooltip + level filter chips on the existing combo monitor.

**Independent Test**: With runs across levels, `GET /api/combos/traces` returns `byLevel`/`byComboLevel` with count/avgMs/maxMs; dashboard badges match API and chips filter the visible runs; legacy rows render `—`.

- [ ] T016 [P] [US3] Write pure summary helper (in `open-sse/services/comboTrace.js` or a small route-local module `open-sse/services/comboTraceSummary.js`) `summarizeTraces(runs, now)` → `{byLevel, byComboLevel}` per `contracts/combo-traces-api.md`; unit test in `tests/unit/combo-trace-level-036.test.js`: buckets L1–L4 + unknown, elapsed `(endedAt ?? now) - startedAt`, null levels → unknown, empty input
- [ ] T017 [US3] In `src/app/api/combos/traces/route.js` add `byLevel` and `byComboLevel` to the JSON response computed from `runs` via the helper; keep `runs`/`now` unchanged; errors/malformed data fail-open
- [ ] T018 [US3] Update `src/app/(dashboard)/dashboard/combos/FallbackChainCard.js`: show level badge (`L1`–`L4`, `—` when null) with provenance tooltip on each run/header, add client-side level filter chips (All/L1–L4) over `data.runs`, and optionally a compact per-level count/avg/worst line from `data.byLevel`; no new page or route
- [ ] T019 [US3] Run the new summary tests, `npx eslint` on `FallbackChainCard.js` and the route, and confirm `ComboErrorsCard.js` (other consumer of `/api/combos/traces`) is unaffected by additive fields

**Checkpoint**: US3 done — latency comparable across L1–L4 in API + dashboard.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [ ] T020 [P] Update `specs/036-combo-latency-by-level/` notes/checklists if implementation deviates from contract; keep no leftover sample text
- [ ] T021 Run full quickstart validation on the existing server (port 20128; do NOT start a new server): trivial + multi-step requests through a combo, `GET /api/combos/traces` shows `level`/`levelSource`/`byLevel`; Jev-down path verified (breaker/config toggle, then restore); dashboard badges + filter verified
- [ ] T022 Final evidence capture: `cd tests && npx eslint` changed files, targeted vitest result, `verify-no-regression.mjs` result, live JSON excerpt; record in the completion report (and update `tasks.md` checkboxes)

---

## Dependencies

- Phase 1 (T001–T004) blocks everything (persistence).
- Phase 2 (T005–T007) blocks US1, US2, US3.
- US1 (T008–T011): after Phase 2. T008 parallel with T009/T010 (test file separate); T011 after T009–T010.
- US2 (T012–T015): after Phase 2; T012 independent; T013/T014 touch different files (can run parallel, T014 depends on T013 contract only conceptually — both after T012 if TDD).
- US3 (T016–T019): T016 after Phase 2; T017 depends on T016; T018 depends on T007/T017 contract; T019 after all.
- Polish T020–T022 after US1+US2+US3.

## Parallel Execution Examples

- Phase 1: T002, T003 parallel after T001.
- US1: T008 || T009 || T010.
- US2: T013 || T014 (different files).
- US3: T016 || T018 (helper vs UI can start, but T018 needs agreed summary shape from contract).

## Implementation Strategy

- **MVP first** = Phase 1 + Phase 2 + US1 (T001–T011): difficulty level recorded and persisted on every combo trace, exposed in API.
- Then US2 (provenance + Jev fallback hardening), then US3 (summary + dashboard).
- Verify incrementally with targeted tests, baseline regression compare, eslint, and live port 20128.
