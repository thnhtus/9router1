# Implementation Plan: Orchestration Auto-Role Assignment

**Branch**: `001-orchestration-auto-roles` | **Date**: 2026-12-04 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-orchestration-auto-roles/spec.md`

## Summary

Three existing pieces already contain everything this feature needs, so the work is wiring, not invention:

1. `src/lib/llmStats.js:180` `scoreRanks(entry, catalog)` already returns per-category percentile ranks
   ("top 3% reasoning") and `src/lib/llmStats.js:296` `pickByLevel(models, level, catalog, random, exclude)`
   already turns ranks + price tiers into a pick. Neither is used for role labels.
2. `src/lib/llmStats.js:246-247` `readRoles()/writeRoles()` store manual roles in the KV table
   (scope `llmStats`, key `roles`) — with no source tracking and no automatic path.
3. `open-sse/services/combo.js:1615` `handleOrchestrateChat` already fans out subtasks and already
   receives `profiles` (`{ model: "role: X; cost: tier; rank code top 3%; fit L3-L4: 91/100" }`), but
   assignment is decided by the planner's free-text guess plus a round-robin fallback
   (`open-sse/services/combo.js:1492` `parsePlan`), and the default planner is simply `workers[0]`
   (`open-sse/services/combo.js:1617`).

The plan therefore: derive labels deterministically from ranks (no LLM call), separate automatic from
manual labels, add a per-subtask `need` to the planner contract, resolve assignment with a pure
function over ranks + tiers, record the resolution for explainability, and expose the already-supported
`orchestrateTuning` in the combo UI.

## Technical Context

**Language/Version**: JavaScript (ESM), Next.js 16.4.6 / React 19.2.4, Node ≥ 22.5

**Primary Dependencies**: existing only — no new package. Reuses `@/lib/db/driver.js` KV adapter,
`@/lib/llmStats.js`, `open-sse/services/combo.js`, `open-sse/services/comboTrace.js`.

**Storage**: SQLite `kv` table via `src/lib/db/driver.js` (`getAdapter()`), scope `llmStats`.
Two new keys under that scope: `rolesAuto` (automatic labels) and `autoLabelOff` (suppressions).
Manual labels stay in the existing `roles` key. No schema migration required.

**Testing**: `cd tests && npx vitest run <path>` (baseline-aware; see
`tests/__baseline__/known-fails.txt`). Lint `npx eslint .`. Live check against the already-running
instance on port **20128** (do not start a second server).

**Target Platform**: local-first Node server + web dashboard (single-user operator tool).

**Project Type**: single project — Next.js app (`src/`) + framework-free engine (`open-sse/`).

**Performance Goals**: org label refresh is O(models × catalog) pure computation, well under 50 ms for
a 200-model catalog; assignment adds no upstream calls; orchestration latency unchanged when ranking
data is absent (FR-019).

**Constraints**: assignment must never throw (Constitution III, fail-open); `open-sse/` must not import
from `src/` (Constitution I) — hence the pure ranking helpers are injected into the orchestrate handler
as a dependency rather than imported; no new port; no new dependency.

**Scale/Scope**: ~10–60 models per install; 2–8 workers per combo; ≤ 6 subtasks per run (12 at L4).

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Verdict |
|---|---|---|
| I. Provider-Agnostic Engine | `open-sse/` must not import `src/` | **PASS with design constraint**: ranking logic lives in `src/lib/llmStats.js`; `open-sse/services/combo.js` receives an `assign`/`picks` function as a parameter from `src/sse/handlers/chat.js:242-263`, the same pattern already used for `handleSingleModel` and `profiles`. No `open-sse/ → src/` import is introduced. |
| II. Format Fidelity Through Translators | no translator touched | **PASS**: this feature changes no request/response format; the planner JSON contract is internal (planner prompt → plan object), not a wire format. |
| III. Fail-Open, Degrade Gracefully | no enhancement may fail a request | **PASS with requirement**: every new path (label derivation, assignment, label persistence) is wrapped so failure yields `null`/passthrough; `parsePlan` keeps its planner-pick → round-robin fallback (`open-sse/services/combo.js:1500`), which is retained as the last resort (FR-015). Tier/rank lookups are guarded. |
| IV. Config-Driven, Never Hardcoded | constants belong in config modules | **PASS with requirement**: the label vocabulary, the top-10% threshold, the max-label count and the capability→category map go in `src/lib/llmStats.js` as exported constants next to the existing `LEVEL_CATEGORIES` / `LEVEL_TIERS` / `FIT_SPREAD`, not inline in the handler. |
| V. Evidence-Verified Change | targeted vitest + lint + live check | **PASS with requirement**: new pure functions get unit tests under `tests/unit/`; `tests/unit/combo-orchestrate.test.js` must stay green (it asserts exact call order `["p/brain","p/w1","p/w2","p/w1","p/brain"]`); live check on port 20128. |

No violations requiring the Complexity Tracking table.

## Project Structure

### Documentation (this feature)

```text
specs/001-orchestration-auto-roles/
├── plan.md              # This file
├── spec.md              # Feature specification
├── research.md          # Phase 0 output
├── data-model.md        # Phase 1 output
├── quickstart.md        # Phase 1 output
├── contracts/           # Phase 1 output (internal contracts, not HTTP wire formats)
└── tasks.md             # Phase 2 output (/speckit.tasks — NOT created here)
```

### Source Code (repository root)

```text
src/lib/llmStats.js                       # + ROLE_VOCAB / ROLE_CATEGORIES / AUTO_TOP_PERCENT /
                                          #   MAX_AUTO_LABELS / deriveRoles() / readAutoRoles() /
                                          #   writeAutoRoles() / readAutoLabelOff() / effectiveRoles() /
                                          #   pickWorkerFor() / pickPlanner()   [pure + KV]
src/app/api/llm-stats/route.js            # GET: expose auto/manual/effective + suppression + notRanked
                                          # POST: auto-label on {action:"sync"} + {action:"autolabel"}
                                          #       + {suppressAutoLabel:{id,bool}}
src/app/(dashboard)/dashboard/model-stats/page.js
                                          # label badges with source, per-model suppression toggle,
                                          # "not ranked yet — refresh" surface (FR-025)
src/sse/handlers/chat.js                  # pass the assignment callback into the orchestrate handler
                                          # (same injection point as profiles, chat.js:242-263)
open-sse/services/combo.js                # planner prompt asks for "need"; parsePlan resolves via
                                          # injected assign(); planner default via injected pickPlanner();
                                          # emit assignment records (FR-021)
open-sse/services/comboTrace.js           # carry per-subtask assignment detail for the dashboard
src/app/(dashboard)/dashboard/combos/page.js
                                          # orchestrateTuning editors (maxSubtasks / reviewRounds /
                                          # plannerTimeoutMs / workerTimeoutMs / maxTokens) + effective
                                          # planner display including "Auto — <reasoning pick>"

tests/unit/llm-stats-roles.test.js        # NEW: deriveRoles / effectiveRoles / pickWorkerFor / pickPlanner
tests/unit/combo-orchestrate.test.js      # existing, must stay green (call order assertions)
tests/unit/llm-stats-route.test.js        # NEW (if route logic is extracted): autolabel action + sync hook
```

**Structure Decision**: single project. Engine-side change is confined to `open-sse/services/combo.js`
(planner prompt + `parsePlan` + planner default) and stays dependency-free; all ranking knowledge is
injected from `src/`. Dashboard changes are additive to two existing pages
(`model-stats/page.js`, `combos/page.js`) — no new route or page is introduced.

## Phase 0 — Research

See [research.md](./research.md). Open questions resolved there:

1. Where does automatic labelling run, and is it a scheduler or a side effect of sync? → side effect of
   the existing `{action:"sync"}` plus an explicit `{action:"autolabel"}` action; no scheduler.
2. How is the label source separated without a schema migration? → second KV key `rolesAuto` under the
   existing `llmStats` scope; manual `roles` wins in the merge.
3. How does the closed vocabulary map onto the catalog's category names? → `ROLE_CATEGORIES` constant
   mirroring `LEVEL_CATEGORIES` (`src/lib/llmStats.js:193`).
4. How does assignment reach the engine without violating Constitution I? → injected callback, exactly
   as `profiles` and `handleSingleModel` already are.
5. Does `unknown` price tier get `cheap-fast`? → resolved in research.md (see FR-005 clarification).
6. How is explainability transported to the dashboard? → extend the in-memory combo trace
   (`open-sse/services/comboTrace.js`), which already carries per-attempt rows.

## Phase 1 — Design

- [data-model.md](./data-model.md) — Model Profile, Label, Label Suppression, Assignment Record,
  Combo Tuning; storage keys and shapes.
- [contracts/planner-plan.contract.md](./contracts/planner-plan.contract.md) — the planner JSON object
  (adds `need`), its closed vocabulary, and the lenient-parse guarantees.
- [contracts/assignment.contract.md](./contracts/assignment.contract.md) — `pickWorkerFor` /
  `pickPlanner` / `effectiveRoles` signatures, tier ceilings, tie-breaks, and the fallback ladder.
- [contracts/llm-stats-api.contract.md](./contracts/llm-stats-api.contract.md) — GET/POST shapes for
  `/api/llm-stats` including label sources and suppression.
- [quickstart.md](./quickstart.md) — four manual scenarios to verify the feature end to end on 20128.

### Constitution re-check (post-design)

All five gates still hold. Two design details were tightened by the gates: the assignment function is
injected (Principle I) rather than imported into `open-sse/`, and `parsePlan` keeps the round-robin
fallback as its terminal branch (Principle III). The label vocabulary and thresholds are exported
constants beside `LEVEL_TIERS` (Principle IV). No violations; Complexity Tracking stays empty.

## Complexity Tracking

No constitution violations. Nothing to justify.
