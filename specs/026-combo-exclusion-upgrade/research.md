# Research: Combo Exclusion Upgrade

**Date**: 2026-12-11

## Baseline measurements (local instance, DB `~/.9router-dev/db/data.sqlite`)

- Last 1000 `requestDetails`: total latency p50 2,941 ms, avg 5,715 ms, p90 12,542 ms, p99 62,448 ms; 255/1000 errors (~20%).
- Combo `worker` state (`kv` scope `comboFairness`): 163 tracked members, 58 removed, 8 benched, **97 failing members neither removed nor benched**, 53,117 failed attempts on them.
- Last 3000 `comboTraces`: **786 minutes** spent inside failed attempts.
- Top wasted time: `ag/gemini-3-flash` 18,528 s (48 fails, long hangs), `ag/gemini-2.5-flash-thinking` 6,086 s, `rc/zai-org/GLM-5.3-Flash` 1,808 s, `oc/glm-5.3-flash-free` 1,436 s (231 fails but fast 429s).
- `jevBreakerEvents`: 7,958 bench events, 3,377 in the last 24 h; 200 drops, nearly all `(deprecated)` with `failStreak=1`.

## Root causes

1. **Only `kind === MODEL` counts toward removal** (`isDropWorthy = ... kind === ERROR_KIND.MODEL`, combo.js:1514). Quota/credential/transient/network failures never grow `failStreak`.
2. **A success resets `failStreak` to 0** (combo.js:500), so an occasionally-working member never reaches the threshold.
3. **Bench windows are short and fixed** (transient/network 15 s, quota 5 min, credential 10 min) and expire, returning the member to the front of the rotation.
4. **Request-scoped and aborted failures are correctly excluded**; that part is fine and must be preserved.

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Permanent failure removal | Remove on first occurrence (deprecated already does this via `effectiveDropFails = 1`) | Waiting 4 more failures cannot help a dead model and costs latency |
| Temporary failure | Bench only, exponential (double per repeat), cap 1 h | credential/quota outages commonly last longer than 10 min; transient network recovers fast |
| Success effect | Decrement removal counter by 1 | A single success does not prove health (e.g. 6,353 fails / 131 successes) but sustained success still recovers |
| Removal threshold | On/off switch (`0` = off), not a count | Permanent errors are binary; per-combo config kept for operators |
| Persistence | Existing `comboFairness` KV + `jevBreakerEvents` | Already survives restarts and is shared by the dashboard |
| Multi-instance | Out of scope | Existing in-process drop lock; single-instance assumption recorded in spec |

## Alternatives rejected

- **Flat 30-min bench for all classes**: penalizes fast-recovering network blips and hides real quota resets.
- **Removing on quota/credential**: would delete healthy members during temporary outages; spec says temporary classes only bench.
- **Time-based decay of the removal counter**: slower to recover than success-based decrement and needs a background clock; success decrement is simpler and testable.
