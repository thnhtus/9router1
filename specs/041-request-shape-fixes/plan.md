# Implementation Plan: Request-Shaping Fixes for Combo Failed Rate

**Branch**: `041-request-shape-fixes`  
**Date**: 2026-12-21  
**Spec**: `specs/041-request-shape-fixes/spec.md`

---

## Summary

Reduce request-scoped 400 failures (≈79% of failed attempts today) by normalizing request shape per model before dispatch: clamp `max_tokens` to the model cap, strip tools for models whose capability says `tools` = false, and skip/demote models whose prompt limit < estimated tokens. Member health/bench state is keyed by model (shared across nested combos), and every attempt of a request shares one traceId. All decisions are fail-open: unknown constraint → keep request unchanged, never penalize a model for a request-scoped 4xx.

## Technical Context

**Language/Version**: JavaScript (ESM), Node ≥22.5 (per constitution Platform & Data Constraints)

**Primary Dependencies**: none new — existing engine modules: `open-sse/services/combo.js`, `open-sse/services/accountFallback.js`, `open-sse/services/contextLimitPrecheck.js`, `open-sse/services/model.js`, `open-sse/providers/capabilities.js`

**Storage**: N/A for design (in-memory fairness map + persisted fairness KV for constraints and member health; usage rows in existing usageHistory/requestDetails stores)

**Testing**: vitest unit tests in `tests/unit/` (existing combo / contextLimitPrecheck tests); live instance on :20128 per constitution V

**Target Platform**: standalone Node server (Workers via Wrangler)

**Project Type**: routing-engine service (library)

**Performance Goals**: request-shape normalization overhead < 20ms p95 per request (SC-006)

**Constraints**: fail-open (constitution III); request-scoped 4xx MUST NOT touch member health (spec 023); constraint metadata config-sourced (constitution IV); unknown constraint → fail-open (spec Edge Cases)

**Scale/Scope**: combo membership ≤ ~20 models; per request O(N) for normalization checks

NEEDS CLARIFICATION:
- "request-scoped 4xx" — chưa định nghĩa chính xác.
- "estimated tokens" — chưa định nghĩa chính xác.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Compliance |
|-----------|------------|
| I. Provider-Agnostic Engine | ✅ All feature touchpoints are in `open-sse/services/*` and `tests/unit/`; no `src/app/` imports, no Next.js APIs, no dashboard state |
| II. Format Fidelity Through Translators | ✅ N/A (no translator change) |
| III. Fail-Open, Degrade Gracefully | ✅ Unknown constraint → fail-open (request unchanged); request-scoped 4xx không đụng member health; normalization is best-effort, never throws |
| IV. Config-Driven, Never Hardcoded | ✅ Constraint metadata comes from catalog/capabilities + learn-from-400 (`contextLimitPrecheck.js`); no hardcoded model caps |
| V. Evidence-Verified Change | ✅ Unit tests (vitest) required for every FR; live check against running instance (port 20128) |

*Post-design re-check (Phase 1): still ✅ — data-model/contracts/quickstart reference existing engine modules only (`open-sse/services/*`), no new dependencies, fail-open preserved (unknown constraint → request unchanged; request-scoped 4xx không đụng member health).*

## Project Structure

### Documentation (this feature)

```text
specs/041-request-shape-fixes/
├── plan.md              # This file (/speckit.plan command)
├── research.md          # Phase 0 output (/speckit.plan command)
├── data-model.md        # Phase 1 output (/speckit.plan command)
├── quickstart.md        # Phase 1 output (/speckit.plan command)
└── contracts/           # Phase 1 output (/speckit.plan command)
```

### Source Code (repository root)

```text
open-sse/services/combo.js              # handleComboChat ordering, attempt loop
open-sse/services/accountFallback.js   # checkFallbackError (request-scoped detection)
open-sse/services/contextLimitPrecheck.js # estimateRequestPromptTokens, getEffectivePromptLimit
open-sse/providers/capabilities.js     # model capability metadata (tools support)
tests/unit/                            # existing combo / contextLimitPrecheck tests
```

**Structure Decision**: Feature design artifacts live in `specs/041-request-shape-fixes/`; implementation touches existing engine modules under `open-sse/services/` (constitution I: engine stays independent of Next.js app).

## Complexity Tracking

> **Not applicable** — Constitution Check has no violations.
