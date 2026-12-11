# Implementation Plan: Combo Exclusion Upgrade

**Branch**: `026-combo-exclusion-upgrade` | **Date**: 2026-12-11 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/026-combo-exclusion-upgrade/spec.md`

## Summary

Upgrade combo member exclusion so a failing member stops costing latency. Today only `ERROR_KIND.MODEL` failures count toward removal, one success resets the streak, and bench windows are short and fixed. The plan changes `markComboMember` health accounting to: remove on first permanent failure (model-gone, permanently revoked credential, deprecated), never remove on temporary classes (quota/transient/network) but bench them exponentially (double on repeat, cap 1h), decrement the removal counter by 1 per success instead of resetting it, and surface the richer state in the existing combo UI/API. All state stays in the existing `comboFairness` KV scope and `jevBreakerEvents` audit table, so it survives restarts.

## Technical Context

**Language/Version**: JavaScript (ESM), Node >= 22.5

**Primary Dependencies**: Next.js 16 (app), `open-sse/` engine (no new dependency)

**Storage**: SQLite via `src/lib/db` adapter chain; KV scope `comboFairness` (per-combo member health) and table `jevBreakerEvents` (audit)

**Testing**: vitest under `tests/` (`cd tests && npx vitest run <path>`)

**Target Platform**: macOS/Linux server, local instance on port 20128

**Project Type**: Web application + routing engine (`open-sse/`)

**Performance Goals**: >= 30% lower median combo latency; < 5% of requests wasting > 10 s in failed attempts (baseline: p50 2.9 s, avg 5.7 s, ~15% > 10 s over the last 1000 requests)

**Constraints**: fail-open health tracking (never blocks or fails a request), single-instance (existing in-process drop lock), no new dependencies

**Scale/Scope**: ~89-member combos, ~163 tracked members, ~5000 combo traces/day

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Status |
|---|---|---|
| I. Provider-Agnostic Engine | Logic lives in `open-sse/services/combo.js`; no `src/app/` import added. Existing `src/lib/db/repos` imports in the engine stay as-is (pre-existing pattern). | PASS |
| II. Format Fidelity | No translator change. | N/A |
| III. Fail-Open | Every new health/bench/decay path wrapped like today's `persistFairness(...).catch(() => {})`; exclusion only reorders attempts, never rejects a request; all-benched still attempts members. | PASS |
| IV. Config-Driven | Thresholds are exported constants (`COMBO_DROP_FAILS`, `COMBO_BENCH_*`); per-combo override via `settings.comboStrategies[name]`; no hardcoded model lists. | PASS |
| V. Evidence-Verified | Targeted vitest (`tests/unit/combo-autodrop.test.js`, `combo-backup-bench.test.js`, new `combo-exclusion-upgrade.test.js`), `npx eslint` on changed files, live check on :20128. | PASS |

## Project Structure

### Documentation (this feature)

```text
specs/026-combo-exclusion-upgrade/
├── spec.md
├── plan.md              # this file
├── research.md          # Phase 0 findings
├── data-model.md        # Phase 1 member-health model
├── quickstart.md        # Phase 1 verification recipe
├── contracts/
│   └── combo-health-api.md
├── checklists/
│   └── requirements.md
└── tasks.md             # /speckit.tasks
```

### Source Code (repository root)

```text
open-sse/
├── services/combo.js            # health accounting, ordering, drop guards
└── config/errorConfig.js        # ERROR_KIND constants (read-only)

src/
├── lib/db/helpers/kvStore.js     # comboFairness persistence (read-only)
├── lib/jevLogs.js               # jevBreakerEvents audit (recordBreakerEvent)
├── app/api/combos/route.js       # GET returns { combos, health }
└── app/(dashboard)/dashboard/combos/page.js  # health badges / removed list

tests/unit/
├── combo-autodrop.test.js       # extend
├── combo-backup-bench.test.js   # extend
└── combo-exclusion-upgrade.test.js  # new
```

**Structure Decision**: Single project. All behavioral change is in the engine (`open-sse/services/combo.js`); the app side only consumes the already-existing health fields through `/api/combos` and the combo page.

## Complexity Tracking

No constitution violations.

## Phase 0: Research

See [research.md](./research.md). Key decisions: permanent classes remove immediately; bench is exponential per class capped at 1h; success decrements the counter by 1.

## Phase 1: Design

- Data model: [data-model.md](./data-model.md)
- API contract: [contracts/combo-health-api.md](./contracts/combo-health-api.md)
- Verification: [quickstart.md](./quickstart.md)

### Implementation outline

1. **Health accounting** (`markComboMember`)
   - Keep `failStreak` as the removal counter. On success: `failStreak = max(0, failStreak - 1)` instead of `0`.
   - Permanent failure (`kind === MODEL`, `deprecated`, or permanent credential class) increments it and removes immediately when `dropFails > 0` (threshold is an on/off switch; `0` disables).
   - Temporary failure (quota/transient/network/credential-not-permanent): never increments the removal counter; updates `benchFails` and `benchUntil = now + min(base * 2^(benchFails-1), 1h)`.
2. **Ordering** (`benchOrdered` / `fairnessOrdered`): unchanged interface; benched members last, least-recently-failed first among benched.
3. **Guards** (`doDrop`): never remove the last member; never remove a nested combo/alias; persist removal and audit event (already present).
4. **Observability**: `getComboHealthMap` already exposes `failStreak, removedAt, removedKind, kind, benchUntil, benchRemainingMs, deprecated`; keep shape, ensure reason/class filled for removed members.
5. **UI**: combo card badges already consume these fields; verify bench countdown and removed list render, no rebuild.
6. **Tests**: extend existing combo unit tests; add a matrix test over each failure class (drop vs bench vs neither).
