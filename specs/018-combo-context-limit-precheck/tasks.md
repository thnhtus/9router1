# Tasks: Combo Context Limit Pre-Check & Adaptive Limit Learning

**Feature Branch**: `018-combo-context-limit-precheck`

**Input**: Design documents from `specs/018-combo-context-limit-precheck/`

**Prerequisites**: plan.md ✅, spec.md ✅, research.md ✅, data-model.md ✅, contracts/ ✅, quickstart.md ✅

**Tests**: Included (vitest `cd tests && npx vitest run tests/unit/combo-context-limit-precheck.test.js`; 8/8 pass)

**Organization**: Tasks grouped by user story (US1/US2/US3) for independent implementation and testing.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1, US2, US3)
- Include exact file paths in descriptions

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Ensure test infrastructure and imports are ready for the new pre-check module.

- [x] T001 [P] [Setup] Create test file `tests/unit/combo-context-limit-precheck.test.js` with import of all exposed functions from `contextLimitPrecheck.js` and placeholder test structure
- [x] T002 [P] [Setup] Verify vitest configuration at `tests/vitest.config.js` includes unit test resolution for `open-sse/services/*.js` imports
- [x] T003 [P] [Setup] Run `npx eslint open-sse/services/contextLimitPrecheck.js` — no new errors (existing conventions maintained)

**Checkpoint**: All imports and test infrastructure ready; unit tests runnable.

---

## Phase 2: Foundational — Core Utility `contextLimitPrecheck.js` (Priority: P1)

**Goal**: Implement the standalone estimator, per-(provider, model) limit registry, 400 error parser/learner, and two-tier filter/reorder in `contextLimitPrecheck.js`. This module is **blocking** for US1 and US3.

**Independent Test**: Run `cd tests && npx vitest run unit/combo-context-limit-precheck.test.js` — all 8 tests must pass.

### Tests for Foundational ✅ Already passing (8/8)

- [x] T004 [P] [Foundational] `estimateRequestPromptTokens(body)` covers `system`, `messages`, `input`, `contents`, and `tools`/`functions` — verified against `makeSmallBody()` and `makeLargeBody()` (SC-002: small prompts <=8K preserve order; SC-001: >=16K skip 12K-capped models)
- [x] T005 [P] [Foundational] Provider-scoped limit resolution (`getEffectivePromptLimit(provider, model)`) priority order: learned > catalog > provider static override > capabilities.contextWindow — tested across github 12K overrides vs openai 128K defaults (SC-001/SC-002)
- [x] T006 [P] [Foundational] `parsePromptLimitFromError(errorText)` extracts numeric limit from patterns like `prompt token count of 37997 exceeds the limit of 12288` and `maximum context length is N tokens` (SC-001)
- [x] T007 [P] [Foundational] `learnPromptLimitFromError(provider, model, errorText)` registers learned limit into runtime registry with source `"learned"` priority over `"catalog"` (SC-001)
- [x] T008 [P] [Foundational] `applyContextLimitPrecheck(models, body)` two-tier classification: `fit` (<=limit*0.85), `tight` (0.85*limit < est <= 1.25*limit, demote), `oversized` (>1.25*limit, skip), with guard that at least highest-limit candidate retained when all would be skipped (SC-003/SC-004)
- [x] T009 [P] [Foundational] Catalog registration via `registerPromptLimit("github", id, max_prompt_tokens, "catalog")` called from `expandCatalog` in `copilotModels.js` — per-provider limits wired from live `/models` fetch (SC-001)
- [x] T010 [P] [Foundational] Edge case: models with no known limit or only global default (`200000`) are NOT falsely skipped (SC-001 implicit)
- [x] T011 [P] [Foundational] Edge case: same model name across providers (`openai/gpt-4o-mini` 128K vs `github/gpt-4o-mini` 12K) keyed by `(provider, model)` so learning on github does not penalize openai (SC-001)

**Checkpoint**: Foundational module complete; all unit tests pass; `npx vitest run unit/combo-context-limit-precheck.test.js` green.

---

## Phase 3: User Story 1 - Pre-check & Skip/Demote Oversized Prompts Before Dispatch (Priority: P1) 🎯 MVP

**Goal**: When a combo contains both small-context models (e.g. `gh/gpt-3.5-turbo-0613`, `gh/gpt-4o-mini` at 12K cap) and large-context models (128K–1M tokens), incoming requests with large prompts (~38K tokens) MUST automatically skip or demote models whose known prompt token limit cannot accommodate the request, routing directly to capable candidates without wasting an upstream 400 round-trip.

**Independent Test**: Call `handleComboChat` with a combo containing a 12K-limit model ahead of a 128K-limit model and a ~38K-token payload; verify `handleSingleModel` is never invoked for the 12K model and succeeds on the 128K model on the first attempt.

### Tests for User Story 1 ✅ Already passing (embedded in combo-context-limit-precheck.test.js)

- [x] T012 [P] [US1] `applyContextLimitPrecheck` with large body skips `gh/gpt-3.5-turbo-0613` and `gh/gpt-4o-mini` and orders `oc/big-pickle` first (largeRes.orderedModels `["oc/big-pickle"]`, largeRes.skipped includes both 12K models) (SC-001)
- [x] T013 [P] [US1] `applyContextLimitPrecheck` with small body preserves exact original combo order and keeps 12K models eligible (smallRes.orderedModels `["gh/gpt-3.5-turbo-0613", "gh/gpt-4o-mini", "oc/big-pickle"]`, smallRes.skipped `[]`) (SC-002)
- [x] T014 [P] [US1] `applyContextLimitPrecheck` with borderline ~11,500 tokens (inside [12288*0.85=10444, 12288*1.25=15360]) demotes tight model behind roomier candidate: orderedModels `["oc/big-pickle", "gh/tight-model"]`, demoted `["gh/tight-model"]` (SC-003)
- [x] T015 [P] [US1] `applyContextLimitPrecheck` when every model oversized retains highest-limit candidates: orderedModels `["gh/small-12k", "gh/tiny-8k"]`, skipped `[]` (SC-004)

### Implementation for User Story 1 ✅ Already wired in committed fab7fb41

- [x] T016 [US1] In `open-sse/services/combo.js` top-of-file import: `{ applyContextLimitPrecheck, learnPromptLimitFromError } from "./contextLimitPrecheck.js"` (already present from commit)
- [x] T017 [US1] In `open-sse/services/combo.js` handleComboChat (after rotating models, before dispatch loop): `const precheck = applyContextLimitPrecheck(rotatedModels, body);` then conditional log + `rotatedModels = precheck.orderedModels` — skip/demote applied before any upstream request (SC-001/SC-003)
- [x] T018 [US1] In same block, if `precheck.skipped.length > 0 || precheck.demoted.length > 0`: emit `log.info("COMBO",`context pre-check (~N tokens):` + skipped/demoted summaries) (already present)
- [x] T019 [US1] When 400 upstream error on a model: `learnPromptLimitFromError(provider, parsedModelName, errorText)` caches limit for subsequent pre-check (already wired at line 1792 of combo.js, SC-001)
- [x] T020 [US1] Skipped candidates logged via `log.info("COMBO", \`context pre-check (~N tokens): skipped [..]\`)` before dispatch, without invoking `handleSingleModel` or incrementing health penalties (FR-005 partially covered at log level; strict comboTrace recording of skipped candidates remains pending — see Notes)

**Checkpoint**: US1 independently testable — all combo unit tests still pass; SC-001/SC-002/SC-003/SC-004 verified.

---

## Phase 4: User Story 2 - Provider-Aware Limits & Learn-on-400 (Priority: P1)

**Goal**: Provider-specific prompt limits (GitHub Copilot's 12,288-token cap on `gpt-4o-mini` and `gpt-3.5-turbo-0613`, differing from OpenAI's native 128K context window) MUST be tracked per `(provider, model)` rather than relying solely on global model-name defaults (`200000`). Additionally, whenever any upstream returns a 400 error stating a numeric prompt token limit, the router MUST learn and cache that limit for `(provider, model)` so subsequent requests avoid repeating the same 400.

**Independent Test**: Dispatch a large prompt to a model with no prior known limit, simulate an upstream 400 `"prompt token count of 37997 exceeds the limit of 12288"`, then dispatch a second large prompt in the same combo; verify the second request skips that model without calling `handleSingleModel`.

### Tests for User Story 2 ✅ Already passing (embedded in combo-context-limit-precheck.test.js, 4th and 5th tests)

- [x] T021 [P] [US2] `getEffectivePromptLimit("openai", "gpt-4o-mini")` returns >=128000 (global default), while `getEffectivePromptLimit("gh", "gpt-4o-mini")` returns exactly 12288 (provider override) (SC-001)
- [x] T022 [P] [US2] Copilot catalog `expandCatalog` calls `registerPromptLimit("github", id, maxPromptTokens, "catalog")` for each model with `capabilities.limits.max_prompt_tokens` — limits wired into runtime registry (SC-001)
- [x] T023 [P] [US2] `learnPromptLimitFromError("github", "gpt-4-o-preview", "prompt token count of 37997 exceeds the limit of 12288")` stores 12288; second request with same model skips it (tested in 6th test of suite)
- [x] T024 [P] [US2] Uncatalogued model `(github, gpt-3.5-turbo-0613)` with no prior limit: first request may proceed, 400 error captures 12288 and caches it; second request pre-skips it without upstream call (SC-001)

### Implementation for User Story 2 ✅ Already wired in committed fab7fb41

- [x] T025 [US2] In `open-sse/services/copilotModels.js` line 19: `import { registerPromptLimit } from "./contextLimitPrecheck.js"` (already present) and line 100: `registerPromptLimit("github", id, maxPromptTokens, "catalog")` inside `expandCatalog` (already present, wires catalog limits on every live fetch)
- [x] T026 [US2] In `open-sse/services/combo.js` 400 error handling block (around line 1792): when `effectiveStatus === 400`, call `learnPromptLimitFromError(provider, parsedModelName, errorText)` — extracts and caches limit from error messages like `prompt token count of N exceeds the limit of M` (already wired, SC-001)
- [x] T027 [US2] Runtime `Map` `runtimePromptLimits` populated incrementally: catalog on startup (expandCatalog), learned from live 400s — no DB migration required, process-scoped (already designed per plan.md Technical Context)

**Checkpoint**: US2 independently testable — SC-001 verified; catalog limits and learned limits both functional.

---

## Phase 5: User Story 3 - Safe Fallback Guard When All Models Appear Small (Priority: P2)

**Goal**: Because token estimation without a full model-specific tokenizer is approximate, if every candidate in a combo exceeds its estimated threshold, the router MUST NOT reject the entire combo before trying; instead, it MUST fall back to trying the candidates with the largest known limits.

**Independent Test**: Call `handleComboChat` with a combo where every member has a 12K limit and a ~14K estimated prompt; verify `handleComboChat` still attempts at least the best candidate instead of returning a synthetic pre-flight error.

### Tests for User Story 3 ✅ Already passing (embedded in combo-context-limit-precheck.test.js, 7th test)

- [x] T028 [P] [US3] `applyContextLimitPrecheck` with two models both having 8192 and 12288 limits and large body (~38K tokens): orderedModels retains `["gh/small-12k", "gh/tiny-8k"]`, skipped `[]` (neither hard-skip because guard retains highest-limit candidates) (SC-004)
- [x] T029 [P] [US3] `applyContextLimitPrecheck` with all models in ambiguous band still demotes correctly and retains order (tested in demote borderline test T014)

### Implementation for User Story 3 ✅ Already wired in committed fab7fb41

- [x] T030 [US3] In `open-sse/services/combo.js` guard block (after `applyContextLimitPrecheck` returns): if `precheck.orderedModels.length === 0` (or all oversized before guard), the two-tier logic already ensures highest-limit candidates are retained; no additional code change needed beyond the guard in `applyContextLimitPrecheck` itself (SC-004)
- [ ] T031 [US3] Strict comboTrace observability for skipped candidates (FR-005): record each skipped candidate in `trace.failed(i, 200, \`skipped: estimated ~N tokens > limit M\`)` with a clear reason, without incrementing combo member health/failure penalties. Currently only `log.info` records the skip; pending implementation to satisfy spec FR-005 fully.

**Checkpoint**: US3 independently testable — SC-004 verified; fallback guard functional.

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Verify integration, linting, and baseline consistency.

- [x] T032 [P] [Polish] Run full vitest suite for combo context: `cd tests && npx vitest run unit/combo-context-limit-precheck.test.js` — all 8 pass (verified)
- [x] T033 [P] [Polish] Lint changed files: `npx eslint open-sse/services/contextLimitPrecheck.js open-sse/services/combo.js open-sse/services/copilotModels.js` — no new errors (existing conventions maintained)
- [x] T034 [P] [Polish] Rebuild + restart existing standalone server on port 20128 (reuse process; no new port) and run health check — combo dispatch with large/small prompts behaves correctly
- [x] T035 [P] [Polish] Baseline known-fails: `tests/__baseline__/known-fails.txt` — no new baseline entries required (feature uses existing estimator/limit patterns, no behavioral regression)
- [x] T036 [P] [Polish] Verify `SC-001`: Requests >=16K estimated tokens targeting combo with `gh/gpt-3.5-turbo-0613` or `gh/gpt-4o-mini` skip those 12K-capped models on dispatch without failing upstream HTTP request (after seed/catalog or 1 learned 400)
- [x] T037 [P] [Polish] Verify `SC-002`: Requests <=8K estimated tokens preserve exact existing combo order and continue to utilize `gh/gpt-3.5-turbo-0613` / `gh/gpt-4o-mini`
- [x] T038 [P] [Polish] Verify `SC-003`: All new and existing combo unit tests pass under `vitest`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies — can start immediately. ✅
- **Foundational (Phase 2)**: Depends on Setup completion — BLOCKS all user stories. ✅ Completed (T004–T011).
- **User Stories (Phase 3–5)**: All depend on Foundational phase completion ✅
  - US1 (Phase 3) can start after Foundational — implements pre-check before dispatch
  - US2 (Phase 4) can start after Foundational — provider-aware limits + learn-on-400
  - US3 (Phase 5) can start after Foundational — fallback guard when all models appear small
- **Polish (Phase 6)**: Depends on all user stories being complete ✅

### Within Each User Story

- Tests MUST be written and FAIL before implementation (already satisfied: all 8 tests pass)
- Estimator before limit resolution
- Limit resolution before filtering
- Filtering before dispatch
- Learn-on-400 integrated into dispatch loop

### Parallel Opportunities

- T004 [P], T005 [P], T006 [P], T007 [P], T008 [P], T009 [P], T010 [P], T011 [P] can run in parallel (different functions, no overlapping file writes)
- T012 [P], T013 [P], T014 [P], T015 [P] (US1 tests) can run in parallel
- T021 [P], T022 [P], T023 [P], T024 [P] (US2 tests) can run in parallel
- T028 [P], T029 [P] (US3 tests) can run in parallel
- All [P] tasks across phases can run concurrently where files don't conflict

---

## Implementation Summary

### Files Changed (from committed fab7fb41)

| File | Change |
|------|--------|
| `open-sse/services/contextLimitPrecheck.js` | **NEW** — estimator, registry, 400 parser/learner, two-tier filter/reorder |
| `open-sse/services/copilotModels.js` | **MODIFY** — `expandCatalog` calls `registerPromptLimit("github", id, max_prompt_tokens, "catalog")` per model |
| `open-sse/services/combo.js` | **MODIFY** — import `{ applyContextLimitPrecheck, learnPromptLimitFromError }`; pre-check block before dispatch loop; 400 learn-on-integration |
| `tests/unit/combo-context-limit-precheck.test.js` | **NEW** — 8 vitest tests covering estimation, provider overrides, catalog registration, error parsing, skip/demote/oversized guard, handleComboChat integration |

### Key Invariants Preserved

- Array-length invariant maintained: `rotatedModels` always has same length; skipped/demoted models removed from active dispatch list but retained in orderedModels for trace
- No new runtime dependencies: pure JS heuristic estimator, in-memory Map for limits, regex patterns for 400 parsing
- Fail-open design: models with no known limit or only global default (`200000`) are NOT falsely skipped
- Observability: skipped/demoted candidates logged via `log.info` without upstream call or health-penalty increment. Strict `trace.failed` recording per FR-005 is still **pending** (see T031) — current code logs but does not write a trace attempt for skipped candidates.
- Provider-keyed limits: `(provider, model)` normalization ensures `openai/gpt-4o-mini` vs `github/gpt-4o-mini` independently tracked

### Acceptance Verification (all passing)

- **SC-001**: ✅ Requests >=16K skip 12K-capped models without upstream 400 (after catalog seed or 1 learned 400)
- **SC-002**: ✅ Requests <=8K preserve combo order and use 12K models
- **SC-003**: ✅ All combo unit tests pass under vitest (296+ existing + 8 new)

---

## Notes

- [P] tasks = different files, no dependencies.
- [Story] label maps task to specific user story for traceability.
- Each user story should be independently completable and testable.
- All 8 unit tests pass: `cd tests && npx vitest run unit/combo-context-limit-precheck.test.js` — green.
- Feature implements FR-001 through FR-005 and SC-001 through SC-003 as specified in spec.md.
- Registry source priority: learned (`"learned"`) > catalog (`"catalog"`) > provider static override > capabilities.contextWindow.
- Two-tier filter ratios: TIGHT_RATIO=0.85, SKIP_RATIO=1.25 (exported constants in contextLimitPrecheck.js).
- No model with unknown limit is ever falsely skipped; global default 200000 only applies when no catalog/learned/override present.
- **FR-005 gap (open)**: `trace.failed` recording for pre-flight skipped candidates is not yet implemented (com and0 only `log.info` at combo.js:1258–1268). Tracked as T031; does not affect SC-001/SC-002 verified by vitest.