# Research: Combo Auto-Block Failed Models (with Jev Fallback)

**Feature**: `002-combo-auto-block` | **Date**: 2026-12-06

## 1. Recoverable Benching vs. Permanent Model Removal
- **Decision**: Separate recoverable upstream faults (`TRANSIENT`, `NETWORK`, `QUOTA`, `CREDENTIAL`) from permanent model-gone faults (`MODEL`, e.g., HTTP 404) and client request rejections (`REQUEST`, e.g., HTTP 400).
- **Rationale**: Dropping a member from the combo DB on a transient 5xx or 429 quota wall permanently alters user configuration. Conversely, benching a `MODEL` (404) failure would delay permanent removal via `COMBO_DROP_FAILS = 5`. Keeping `dead = (kind === ERROR_KIND.MODEL)` while benching `!dead` failures after `COMBO_BENCH_MIN_FAILS = 2` consecutive failures solves both cases cleanly.
- **Constants (`open-sse/services/combo.js:380-398`)**:
  - `COMBO_BENCH_MS`: `TRANSIENT = 15s`, `NETWORK = 15s`, `QUOTA = 5m`, `CREDENTIAL = 10m`.
  - `COMBO_BENCH_MIN_FAILS = 2` (single blip does not demote).
  - `benchMsFor(errKind)` returns `0` for unknown/request-scoped kinds.

## 2. Jev-Independent Backup Ordering
- **Decision**: Enforce bench ordering in both routing modes inside `handleComboChat` (`open-sse/services/combo.js:870-881`):
  - When `fair` (shuffle ON): `fairnessOrdered()` treats `(st?.benchUntil || 0) > now` as failed, outliving `FAIR_ERR_TURNS = 5` for 5–10 minute quota/credential holds.
  - When `!fair` (shuffle OFF / Jev paused): `benchOrdered()` moves benched members to the tail while preserving `keepHead` (`forceModel || activeStickyModel || jevPick`) and relative order of healthy members.
- **Rationale**: Previously, when Jev was paused/unavailable and shuffle was off, `rotatedModels[0]` stayed at the head every turn even after repeated 429/5xx/throws, burning the first attempt of every request.

## 3. Persistence Across Restarts & Deleted Combo Hygiene
- **Decision**: Persist `benchUntil`, `benchFails`, `lastFailKind`, `lastError`, `lastErrorAt`, `failStreak`, and `removedAt` in `fairnessKv` (`kv` table, scope `"comboFairness"`). On `hydrateComboFairness()`, drop expired `benchUntil <= now` entries. In `getComboHealthMap()`, filter against live combos from `getCombos()` and expose `purgeComboHealth()` on combo deletion (`DELETE /api/combos/[id]`).
- **Rationale**: A 5–10 minute quota/credential hold must survive a process restart, while expired holds or deleted combos must not pollute routing or dashboard UI.

## 4. Remaining Gaps (for Phase 2+ completion)
- **Manual 1-click Restore**: `clearComboMemberHealth(comboName, models)` runs automatically on combo edit/delete (`PUT/DELETE /api/combos/[id]`), but `ComboErrorsCard.js` currently displays `blocked` status without a dedicated 1-click **Unblock / Restore** button for benched (non-removed) members.
- **30-Day Audit History**: `recordBreakerEvent` logs `drop` events to `jevLogs`, whereas bench/unblock transitions are currently only reflected in live `fairnessKv` state and console logs. Adding structured bench/unblock audit events completes US3-AC3.
- **Opt-In Pool Replacement**: `fallbackPool` already appends out-of-combo models after combo exhaustion (`combo.js:907-908`), and should remain opt-in and policy-checked.
