# Data Model: Combo Auto-Block Failed Models (with Jev Fallback)

**Feature**: `002-combo-auto-block` | **Date**: 2026-12-06

## Entities

### 1. ComboMemberHealth (persisted per combo in `fairnessKv`)
Stored under `kv` scope `"comboFairness"`, key = `<comboName>`, field `members[model]`.

| Field | Type | Notes |
|---|---|---|
| `lastSeq` | number | Last turn sequence where member was active. |
| `errSeq` | number \| undefined | Turn sequence of most recent error. |
| `ok` | number | Cumulative success count. |
| `fail` | number | Cumulative failure count. |
| `failStreak` | number | Consecutive `dead` (`MODEL`) failures toward `COMBO_DROP_FAILS` (5). |
| `benchFails` | number | Consecutive recoverable (`!dead`) failures toward `COMBO_BENCH_MIN_FAILS` (2). |
| `benchUntil` | number \| undefined | Epoch ms until which member is demoted; cleared on success, restore, or expiry on hydrate. |
| `lastFailKind` | string \| undefined | `ERROR_KIND`: `transient` \| `network` \| `quota` \| `credential` \| `model` \| `request`. |
| `lastDeadKind` | string \| undefined | Last `ERROR_KIND` when `dead === true`. |
| `lastError` | string \| undefined | Truncated error message (max 500 chars). |
| `lastErrorAt` | string \| undefined | ISO-8601 timestamp of last error. |
| `removedAt` | string \| undefined | ISO-8601 timestamp when `doDrop()` removed member from combo. |

### 2. ComboBenchRule (config constants in `open-sse/services/combo.js`)
| Constant | Value | Meaning |
|---|---|---|
| `COMBO_BENCH_MIN_FAILS` | `2` | Consecutive recoverable failures before benching. |
| `COMBO_DROP_FAILS` | `5` | Consecutive `MODEL` (404) failures before combo removal. |
| `COMBO_BENCH_MS.transient` | `15000` (15s) | Bench hold for transient 5xx / zero-content. |
| `COMBO_BENCH_MS.network` | `15000` (15s) | Bench hold for thrown socket/network faults. |
| `COMBO_BENCH_MS.quota` | `300000` (5m) | Bench hold for 429 / quota walls. |
| `COMBO_BENCH_MS.credential` | `600000` (10m) | Bench hold for 401/403 auth faults. |

### 3. ComboHealthMapEntry (API projection in `GET /api/combos`)
Returned under `health[comboName][model]`:
- `failStreak`: number
- `removedAt`: string | null
- `removedKind`: string | null
- `lastError`: string | null
- `lastErrorAt`: string | null
- `kind`: string | null
- `blocked`: boolean (`(benchUntil || 0) > now`)
- `benchUntil`: number | null
- `benchRemainingMs`: number (`blocked ? benchUntil - now : 0`)

## State Transitions

```text
ACTIVE
  ├─ recoverable fail (< 2)        ──▶ FAILING (benchFails += 1, not demoted)
  ├─ recoverable fail (>= 2)       ──▶ BLOCKED (benchUntil = now + benchMsFor(kind), demoted to tail)
  ├─ dead fail (MODEL, < 5)        ──▶ FAILING (failStreak += 1)
  └─ dead fail (MODEL, >= 5)       ──▶ REMOVED (removedAt set, removed from combo.models if >1 left)

BLOCKED
  ├─ benchUntil <= now (or hydrate)──▶ ACTIVE (benchUntil/benchFails cleared on next success/hydrate)
  ├─ success response              ──▶ ACTIVE (all failure/bench fields cleared)
  └─ operator manual restore       ──▶ ACTIVE (clearComboMemberHealth clears bench + failStreak)
```
