# Implementation Plan: Combo Latency Trace by Task Difficulty

**Branch**: `036-combo-latency-by-level` | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/036-combo-latency-by-level/spec.md`

## Summary

Record the task difficulty level (L1–L4) and its provenance (`router` | `fast-path` | `heuristic`) on every combo trace as top-level fields, reusing the level already computed per request (Jev smart router or the local `getTaskLevel` heuristic — no extra Jev call, routing unchanged). Persist the two fields via one additive migration, expose them in `GET /api/combos/traces` together with an additive server-side per-level latency summary, and surface level badges + a level filter in the existing combo monitor. When Jev is unavailable/slow/breaker-open, the existing heuristic seed is the fallback level and provenance is marked `heuristic`; the feature also tags the existing SMART_SIGNAL with its source so provenance is accurate.

## Technical Context

**Language/Version**: JavaScript (ES modules), Node ≥22.5

**Primary Dependencies**: Next.js App Router (route handler + dashboard client), `open-sse` engine (plain ESM), existing DB adapter chain (bun:sqlite → better-sqlite3 → node:sqlite → sql.js; optional Postgres via `DATABASE_URL`, Supabase REST) — no new dependencies.

**Storage**: Existing `comboTraces` table (SQLite/Postgres/Supabase) + in-memory trace ring (`open-sse/services/comboTrace.js`, MAX=100). Additive columns `level`, `levelSource`.

**Testing**: vitest under `tests/unit/` (`cd tests && npx vitest run <file>`), baseline regression via `tests/__baseline__/verify-no-regression.mjs`, `npx eslint .` on changed files, live check on running port 20128.

**Target Platform**: Existing 9Router server + dashboard (server-side engine + Next.js app).

**Project Type**: Single repo web app + standalone engine (`open-sse/`).

**Performance Goals**: Zero added request latency; trace level capture is a pure in-memory read; summary computed over ≤100 runs in the existing traces endpoint.

**Constraints**: No new Jev calls (SC-005); fail-open (Constitution III); no change to existing routing behaviour; additive-only API/schema changes (FR-009); `open-sse/` must not import from `src/app/` (Constitution I).

**Scale/Scope**: Trace window MAX=100 runs; small UI change on one existing component; ~9 files touched + 1 migration + tests.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine** — PASS. Level capture lives in `open-sse/services/combo.js` / `comboTrace.js`; provenance tagging of `resolveSmartChoice` result lives in `src/sse/services/systemoneRouter.js` (app-side glue, already there) — actually SMART_SIGNAL is already written in `combo.js` from the `resolveSmartChoice` callback result; we only add `source` to the returned object there. No app import into `open-sse/`.
- **II. Format Fidelity Through Translators** — N/A. No translator/format changes.
- **III. Fail-Open, Degrade Gracefully** — PASS. Trace/meta writes remain try/catch fail-open; level falls back to `getTaskLevel` default L3; migration guarded; repo and summary tolerate null/legacy values; Jev failure path already returns null and keeps the heuristic seed.
- **IV. Config-Driven, Never Hardcoded** — PASS. Reuses existing `getTaskLevel`, SMART_SIGNAL, level labels L1–L4; no model/provider constants added.
- **V. Evidence-Verified Change** — PASS. Plan includes targeted vitest, baseline regression compare, eslint, and live verification on port 20128 (no new port). Verification strategy is in `quickstart.md`.

**Result**: PASS (no violations → Complexity Tracking empty).

## Project Structure

### Documentation (this feature)

```text
specs/036-combo-latency-by-level/
├── plan.md              # This file
├── research.md          # Phase 0 output
├── data-model.md        # Phase 1 output
├── quickstart.md        # Phase 1 output
├── contracts/
│   └── combo-traces-api.md
├── checklists/
│   └── requirements.md
├── spec.md
└── tasks.md             # Phase 2 output (/speckit.tasks — NOT created here)
```

### Source Code (repository root)

```text
open-sse/services/
├── combo.js             # capture level+source at each startComboTrace site; SMART_SIGNAL seeding/write-back
└── comboTrace.js        # run.level/run.levelSource top-level; persistTrace carries them; summary helper

src/sse/services/
└── systemoneRouter.js   # tag evaluate() returns with source: "fast-path" | "router"

src/lib/db/
├── schema.js            # comboTraces columns += level, levelSource
├── postgres.js          # PG DDL comboTraces += columns; ADD COLUMN IF NOT EXISTS alters
├── migrations/016-combo-trace-level.js   # new guarded ALTER migration (version 16)
├── migrations/index.js  # register m016
└── repos/comboTracesRepo.js              # insert/select/rowToTrace carry level, levelSource

src/app/api/combos/traces/route.js        # additive byLevel/byComboLevel summary
src/app/(dashboard)/dashboard/combos/FallbackChainCard.js  # level badge + provenance tooltip + filter chips (+ summary)

tests/unit/
└── combo-trace-level-036.test.js (+ extend existing combo trace tests as appropriate)
```

**Structure Decision**: Single project (existing layout). Engine changes stay under `open-sse/`; DB schema/persistence under `src/lib/db/` (imports from `@/lib/db`, repo in `src/lib/db/repos/`); API route + dashboard under `src/app/`.

## Phase 0: Research (complete)

See [research.md](./research.md). Key decisions:
- Reuse existing level computation (heuristic seed + Jev level), no extra classifier/call.
- `levelSource` enum: `router` | `fast-path` | `heuristic`; tag `SMART_SIGNAL` with source when Jev answers/fast-paths (seed already `heuristic`).
- Capture at `startComboTrace` creation time in each strategy path; store as top-level trace fields (per clarification Q1).
- Additive migration 016; update SQLite schema, Postgres DDL/alters, repo, and Supabase payload.
- Additive `byLevel` / `byComboLevel` summary computed server-side in the existing traces route.

## Phase 1: Design & Contracts (complete)

- Entities & persistence rules: [data-model.md](./data-model.md)
- API contract: [contracts/combo-traces-api.md](./contracts/combo-traces-api.md)
- Validation/run guide: [quickstart.md](./quickstart.md)

### Design decisions summary

1. **Capture** (FR-001..FR-005): at every `startComboTrace` call site in `open-sse/services/combo.js` (general combo ~1161, orchestrate ~2498, plan-execute ~2765/2787/2799), compute `level = normalize(signal?.level ?? getTaskLevel(body))`, `source = canonical(signal?.source ?? "heuristic")` and pass via `meta`. `startComboTrace` writes top-level `run.level`, `run.levelSource` (not attempts JSON) and includes them in `persistTrace`/`appendComboTrace`.
2. **Provenance tagging**: in `src/sse/services/systemoneRouter.js` include `source: "fast-path"` on the trivial fast-path return and `source: "router"` on the normal route return; in `combo.js` write-back keep `source` on `body[SMART_SIGNAL]` when Jev returns a level. Seed remains `{level: heuristic, levelConfidence: 0.5, source: "heuristic"}`. Late Jev answers (after the 400 ms wait) do not change the level of the current request — the trace reads the seeded signal at trace creation, which is before the late answer can overwrite (`onLate` only updates sticky).
3. **Persistence** (FR-006): migration 016 adds nullable `level`, `levelSource`; `schema.js`, postgres DDL + `ADD COLUMN IF NOT EXISTS`, repo `appendComboTrace`/`rowToTrace` carry them. Legacy rows → null.
4. **API** (FR-007..FR-009): `GET /api/combos/traces` adds `byLevel` (`L1`–`L4`,`unknown` → `{count, avgMs, maxMs}`) and `byComboLevel` computed by a pure helper in `comboTrace.js` (or route-local module) over the returned runs; elapsed = `(endedAt ?? now) - startedAt`. Existing response fields unchanged.
5. **Dashboard** (FR-007): `FallbackChainCard.js` shows level badge (`L1`–`L4`, `—` for null) + provenance tooltip on each run, level filter chips (All/L1–L4), and (optional) compact summary from `byLevel`; no new page.
6. **Fail-open / Jev down** (US2): no change needed to routing; the trace records `heuristic` when Jev is unavailable/timed out/breaker-open/no-level; `fast-path` when router trivial fast-path returns level 1; unit tests cover each branch by feeding signals and by mocking `resolveSmartChoice` failure.

### Post-design Constitution re-check
All gates PASS (same rationale as above; design adds no translator/config changes and keeps everything fail-open).

## Complexity Tracking

No violations — empty.
