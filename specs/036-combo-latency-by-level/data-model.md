# Data Model: Combo Latency Trace by Task Difficulty

**Spec**: `specs/036-combo-latency-by-level/spec.md`  
**Date**: 2026-12-17

## Entities

### Combo Run Trace (`comboTraces` record + in-memory run)

Existing fields (unchanged):
| Field | Type | Notes |
|---|---|---|
| id | int (PK) | sequence |
| combo | text | combo name |
| strategy | text | fallback / round-robin / smart / fusion / orchestrate / plan-execute |
| status | text | trying / answered / failed |
| cost | number | aggregated attempt cost |
| attempts | JSON array | per-attempt {model, status, code, reason, kind, ms, cost, tokens, assignment, …} |
| startedAt / endedAt | epoch ms | run wall-clock window |

New top-level fields (FR-001, FR-002, FR-006):
| Field | Type | Nullable | Values | Notes |
|---|---|---|---|---|
| level | text | yes (legacy rows) | `L1` \| `L2` \| `L3` \| `L4` | task difficulty for this run |
| levelSource | text | yes (legacy rows) | `router` \| `fast-path` \| `heuristic` | provenance of the recorded level |

Validation rules:
- `level` written as `L1`–`L4`; any missing/invalid value is coerced to the heuristic level (default L3) at trace creation — never stored as an empty string for new runs.
- `levelSource` is one of the three canonical values for new runs.
- Legacy rows keep `NULL` for both; the API returns `null` and the UI renders `—` (SC-004).
- Fields are additive; no existing field changes type/semantics (FR-009).

### Level derivation at trace creation (inputs, not persisted)

For one request:
1. `heuristicLevel = getTaskLevel(body)` (L1–L4).
2. `smartSignal = body[SMART_SIGNAL]` when the smart router ran:
   - seeded by combo before Jev: `{ level: heuristicLevel, levelConfidence: 0.5, source: "heuristic" }`
   - Jev answered in window with level: `{ level, levelConfidence, levelLowProbability, source: "router" }`
   - Jev fast-path (trivial prompt, no LLM call): `{ level: 1, levelConfidence: 0.95, source: "fast-path" }`
   - Jev unavailable/errored/timed out/no level: seed remains → source `heuristic`
3. Trace stores `level = normalizeLevel(signal?.level ?? heuristicLevel)` and
   `levelSource = signal?.source ?? "heuristic"` (only the three canonical values accepted; anything else → `heuristic`).
4. Non-smart strategies (fallback/round-robin/fusion/orchestrate/plan-execute): `heuristic`.

### Level Source (enum)
- `router` — level supplied by the smart router answer (LLM or its formula pick).
- `fast-path` — router trivial-prompt fast path (no router network call).
- `heuristic` — local prompt-text heuristic fallback.

### Recent Trace Summary (API-only, not stored)
Derived server-side from recent runs:
```
ByLevel: { [level: "L1".."L4" | "unknown"]: { count, avgMs, maxMs } }
ByComboLevel: { [combo: string]: ByLevel }
```
- Elapsed per run = `endedAt ?? now` − `startedAt` (trying runs count to `now`, consistent with existing `elapsed` in the UI).
- Runs without level aggregate under `unknown` (or are excluded from L1–L4 buckets — contract pins `unknown`).
- Only includes runs currently in the trace window (last MAX=100), matching existing retention.

## Database changes

### Migration `016-combo-trace-level.js` (version 16)
```sql
ALTER TABLE comboTraces ADD COLUMN level TEXT;
ALTER TABLE comboTraces ADD COLUMN levelSource TEXT;
```
- Guarded: if `PRAGMA table_info(comboTraces)` is empty (table not yet created), return; duplicate-column errors swallowed.
- Append `m016` to `MIGRATIONS` in `src/lib/db/migrations/index.js`.

### `src/lib/db/schema.js`
Add to `comboTraces.columns`:
```js
level: "TEXT",
levelSource: "TEXT",
```

### `src/lib/db/postgres.js` DDL
- Extend the `comboTraces` CREATE TABLE with `"level" TEXT, "levelSource" TEXT`.
- Add idempotent alters for existing deployments:
  `ALTER TABLE "comboTraces" ADD COLUMN IF NOT EXISTS "level" TEXT`,
  `ALTER TABLE "comboTraces" ADD COLUMN IF NOT EXISTS "levelSource" TEXT`.

### `src/lib/db/repos/comboTracesRepo.js`
- `appendComboTrace`: carry `level`, `levelSource` in pg INSERT (columns + params), Supabase payload, SQLite INSERT.
- `rowToTrace`: `level: row.level ?? null`, `levelSource: row.levelSource ?? row.level_source ?? null`.
- `listRecentComboTraces`: unchanged (SELECT *).

## State transitions
None. `level`/`levelSource` are set once at `startComboTrace` and immutable for the run's lifetime. Persisted on run end (existing `persistTrace`).

## Scale / retention
Same as today: MAX=100 runs retained; summary computed over those. No long-term per-level store (spec assumption).
