# Implementation Plan: Quota Fallback Accuracy

**Branch**: `033-quota-fallback-accuracy` | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/033-quota-fallback-accuracy/spec.md`

## Summary

Fix the fallback quota tracker for providers without a readable account-quota source so the operator sees truthful forwarded usage: count only successful requests (exclude `FAILED*`/`PENDING`), omit unknown cost instead of `$0`, render each forwarded bucket once (no duplicate UI rows), keep UTC window boundaries but make them explicit, and restrict wall-derived quota status to genuine quota/allowance/rate-limit/credit messages (never `model not activated`/not found/auth).

## Technical Context

**Language/Version**: JavaScript (ESM) — Next.js 16 app + standalone `open-sse` engine; Node >= 22.5 runtime (SQLite fallback chain per constitution)

**Primary Dependencies**: existing DB adapter (`src/lib/db`), `open-sse/services/quota/*`, dashboard `ProviderLimits` components; no new dependency

**Storage**: SQLite `usageHistory` (+ `meta` JSON column), `providerConnections` (lastError/cooldown fields); no schema migration (additive JSON key `costKnown` in `meta`)

**Testing**: `cd tests && npx vitest run <path>`; `npx eslint <changed files>`; live verification on `127.0.0.1:20128`

**Target Platform**: local dashboard + LLM gateway (web service)

**Project Type**: web application (Next.js + engine package)

**Performance Goals**: quota tracker load for ~28 fallback providers makes 0 additional upstream requests; aggregate queries stay single indexed queries per window

**Constraints**: open-sse must not import from `src/app`; fail-open on DB errors; do not change response cells of account-quota providers; live check must reuse port 20128 (no new server)

**Scale/Scope**: 4 source areas (usage aggregate, quota fallback readings, wall classification, ProviderLimits UI) + targeted unit tests

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-agnostic engine**: `open-sse/services/quota/{fallback,wall}.js` stay pure (no `src/app`, no DB); aggregation reads stay in `src/lib/db/repos/usageRepo.js`, app glue in `src/sse/services/connectionQuotaStatus.js`. PASS.
- **II. Format fidelity**: no translator changes. N/A.
- **III. Fail-open**: aggregation/wall/reading changes keep try/catch degrade-to-no-data; quota UI must not break routing. PASS (tasked).
- **IV. Config-driven**: no provider-name hardcoding — classification by message content/status families, success predicate is a shared convention. PASS.
- **V. Evidence-verified**: tasks include vitest specs, eslint on changed files, and live verification on the running 20128 instance; report separates verified vs not. PASS.

## Project Structure

### Documentation (this feature)

```text
specs/033-quota-fallback-accuracy/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── checklists/requirements.md
└── contracts/
    ├── forwarded-usage.md
    └── wall-classification.md
```

### Source Code (repository root)

```text
open-sse/services/quota/
├── fallback.js          # usageReading/budgetReading: UTC label, costKnown/unknown handling
└── wall.js              # classifyWall: content-first quota classification, non-quota = no wall

src/lib/db/repos/
└── usageRepo.js         # readConnectionUsage: success-only COUNT/SUM + costKnown aggregate
                         # calculateCost: persist meta.costKnown

src/sse/services/
└── connectionQuotaStatus.js  # pass costKnown through readUsageWindows/windows to usageReading

src/app/(dashboard)/dashboard/usage/components/ProviderLimits/
├── index.js             # merge parsed quotas + fallback usedOnly buckets via helper (dedupe)
├── utils.js             # parseQuotaData: preserve bucket key; pure merge helper; label/UTC display
└── QuotaTable.js        # (if needed) used-only row neutral tone / unknown cost rendering

tests/unit/
├── quota-fallback-lanes.test.js (extend)
├── usage-connection-windows.test.js (new — success-only aggregate)
├── quota-wall-classification.test.js (new)
├── quota-fallback-cost-known.test.js (new)
└── quota-row-merge.test.js (new — dedupe helper)
```

**Structure Decision**: existing monorepo layout (Next.js `src/` + engine `open-sse/` + `tests/`), no new packages.

## Complexity Tracking

No constitution violations; no entries.

## Phase 0 — Research

See [research.md](./research.md). Decisions:
- D-001 success predicate = `status IS NULL OR (status NOT LIKE '%FAIL%' AND status NOT LIKE '%ERROR%' AND status NOT LIKE '%PENDING%')`.
- D-002 keep UTC boundaries, label window + boundary in labels/message.
- D-003 `meta.costKnown` flag; `readConnectionUsage` returns `costKnown`; unknown cost omitted.
- D-004 content-first wall classification, non-quota model errors return no wall.
- D-005 dedupe fallback buckets by bucket key via pure merge helper.

## Phase 1 — Design

See [data-model.md](./data-model.md), [contracts/forwarded-usage.md](./contracts/forwarded-usage.md), [contracts/wall-classification.md](./contracts/wall-classification.md), [quickstart.md](./quickstart.md).

## Phase 2 — Tasks (later, `/speckit.tasks`)

Not created by this command.

## Constitution Check (post-Phase 1)

Re-evaluated after data model/contracts: engine stays pure (wall/fallback pure functions, status config not hardcoded); DB changes additive (meta JSON); UI merge helper pure/testable; evidence tasks named in quickstart. PASS.
