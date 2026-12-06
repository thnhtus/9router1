# Contract: Combo Auto-Block & Health Map

**Feature**: `002-combo-auto-block` | **Date**: 2026-12-06

## 1. Engine Health & Ordering (`open-sse/services/combo.js`)

### `benchMsFor(errKind: string | null) -> number`
- Returns hold duration in ms for `ERROR_KIND.{TRANSIENT, NETWORK, QUOTA, CREDENTIAL}`.
- Returns `0` for `ERROR_KIND.MODEL`, `ERROR_KIND.REQUEST`, or unknown values (never benches).

### `markComboMember(comboName, model, failed, dead, dropFails = 5, errKind = null, errText = null)`
- On `failed === false`: resets `failStreak = 0`, `benchFails = 0`, and deletes `benchUntil`, `removedAt`, `lastDeadKind`, `lastFailKind`, `lastError`, `lastErrorAt`.
- On `failed === true && !dead`: increments `benchFails`; when `benchFails >= COMBO_BENCH_MIN_FAILS` and `benchMsFor(errKind) > 0`, sets `benchUntil = Date.now() + benchMsFor(errKind)`.
- On `dead === true`: increments `failStreak`; triggers `dropComboMember()` when `dropFails > 0 && failStreak >= dropFails` (never drops nested combos or the last remaining member).

### `benchOrdered(models, comboName, keepHead = null, now = Date.now()) -> string[]`
- Used when shuffle is OFF (including when Jev is paused/unreachable).
- Keeps `keepHead` first (if present in `models`), preserves relative order of non-benched members, and moves members with `benchUntil > now` to the tail.
- Never removes any member (fail-open when all members are benched).

### `fairnessOrdered(models, comboName, keepHead = null, softHead = null) -> string[]`
- Used when shuffle is ON.
- Treats `(st?.benchUntil || 0) > now` as failed alongside `errSeq` within `FAIR_ERR_TURNS`, ensuring 5–10m quota/credential holds outlive the 5-turn fairness window.

### `getComboHealthMap() -> Promise<Record<string, Record<string, ComboHealthMapEntry>>>`
- Merges `fairnessKv.getAll()` with in-memory `comboFairness`, filters out deleted combos using `getCombos()`, and returns only members with active `failStreak`, `removedAt`, `lastError`, or `blocked === true`.

### `clearComboMemberHealth(comboName, models)` & `purgeComboHealth(comboName)`
- `clearComboMemberHealth`: resets `failStreak`, `removedAt`, `lastDeadKind`, `benchUntil`, `benchFails` for specified models.
- `purgeComboHealth`: deletes in-memory and persisted `fairnessKv` state when a combo is deleted.

## 2. Dashboard API Surface

### `GET /api/combos` (`src/app/api/combos/route.js`)
- Includes `health: await getComboHealthMap()` alongside `combos`.

### `PUT /api/combos/[id]` & `DELETE /api/combos/[id]` (`src/app/api/combos/[id]/route.js`)
- `PUT`: when `body.models` is updated, calls `clearComboMemberHealth(combo.name, combo.models || [])`.
- `DELETE`: calls `resetComboRotation(prev.name)` and `clearComboMemberHealth(prev.name, prev.models || [])` (and `purgeComboHealth` on full cleanup).

### Proposed Phase 2+ Explicit Restore Endpoint (US3 gap)
- `POST /api/combos/[id]/health/restore` with `{ model: string }` → calls `clearComboMemberHealth(combo.name, [model])`, records an audit event, and returns `{ success: true, health }`.
