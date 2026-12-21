# Tasks: Model Grouping for Routing Resilience

**Feature Branch**: `feature/037-model-grouping-resilience`
**Input**: Design documents from `specs/037-model-grouping-resilience/`
**Prerequisites**: plan.md ✅, spec.md ✅, research.md ✅, data-model.md ✅, contracts/ ✅, quickstart.md ✅

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Ensure test infrastructure and imports are ready

- [x] T001 [P] Add test runner import for `modelGroups` tests in `tests/unit/modelGroups.test.js` (create file with empty describe/test blocks and `@/src/lib/modelGroups.js` import)
- [x] T002 [P] Add test file for combo group fallback in `tests/unit/combo-group-fallback.test.js` (create file with placeholder tests and `@/open-sse/services/combo.js` import)

---

## Phase 2: Foundational - Core Utility `modelGroups.js` (Priority: P1)

**Goal**: Implement `src/lib/modelGroups.js` with all core functions. This is **blocking** for US1 and US3.

**Independent Test**: Run `node --test tests/unit/modelGroups.test.js` with the sample fingerprint/grouping assertions from plan.md.

### Implementation for Foundational

- [x] T003 [P] Implement `capabilitySignature(caps)` in `src/lib/modelGroups.js` — hard caps first (V, P, A, Vi), then soft (R, T, S, ImO, AuO), then thinking format; returns compact string like `VRT`
- [x] T004 [P] Implement `accuracyTier(entry, fullId, caps)` in `src/lib/modelGroups.js` — use `costTier()` from `llmStats.js`, fallback to `unknown` when catalog stale/missing
- [x] T005 [P] Implement `contextBucket(ctx)` in `src/lib/modelGroups.js` — fixed 4 buckets: `<128k`, `128k-200k`, `200k-800k`, `800k+`
- [x] T006 Implement `computeFingerprint(fullId, provider?)` in `src/lib/modelGroups.js` — calls T003/T004/T005 + `getCapabilitiesForModel()` + `matchCatalog()`; returns ModelFingerprint object with `groupKey = capSig::accTier::ctxBucket` (depends on T003, T004, T005)
- [x] T007 [P] Implement `buildAllGroups(servedModels[])` in `src/lib/modelGroups.js` — groups fingerprints by `groupKey`, returns `ModelGroup[]` (depends on T006)
- [x] T008 [P] Implement `similarityScore(a, b)` in `src/lib/modelGroups.js` — score: capSig match=100 base, accTier diff=-10, ctxBucket diff=-5; returns 0-100 (independent of T007)
- [x] T009 Implement `pickFallbackPeer(failedFp, groups[], exclude=Set)` in `src/lib/modelGroups.js` — same-group first, then similar-group (highest similarityScore), then any-available; returns `FallbackResult | null` (depends on T007, T008)
- [x] T010 Implement `filterByRole(groups[], role)` in `src/lib/modelGroups.js` — `planning`: reasoning=true + context>=128k; `execute`: tools=true + context>=64k; `tool-calling`: tools=true; returns filtered `ModelGroup[]` (depends on T007)
- [x] T011 Implement `resolveFallback(comboModels[], failedModel, trace?)` in `src/lib/modelGroups.js` — main combo entry point; wraps `pickFallbackPeer` + trace note; returns `string | null` (depends on T009, T010)
- [x] T012 Implement `filterPoolForRole(models[], role)` in `src/lib/modelGroups.js` — calls `buildAllGroups` + `filterByRole`, returns flat `string[]` of model IDs for smart routing (depends on T010)
- [x] T013 [P] Write tests for `modelGroups.js` in `tests/unit/modelGroups.test.js` — cover: fingerprint equivalence (US2 AC1/AC2), grouping (US2 AC1), role filter (US3 AC1/AC2), fallback peer selection (US1 AC1/AC2)

**Checkpoint**: `node --test tests/unit/modelGroups.test.js` passes; all 12 functions exported.

---

## Phase 3: User Story 1 - Combo Fallback (Priority: P1) 🎯 MVP

**Goal**: When a combo model fails (timeout/quota/error), `handleComboChat` injects the nearest equivalent peer from the same `groupKey` into the retry queue instead of blindly moving to the next model.

**Independent Test**: Simulate a timeout on model A in a 2-model combo where both share the same `groupKey`; request should complete using model B. Trace should show `groupKey` and `fallbackReason`.

### Tests for User Story 1

- [x] T014 [P] [US1] Write combo group-fallback integration test in `tests/unit/combo-group-fallback.test.js` — scenario: mock model timeout, assert second model in same groupKey is called, trace has `group-fallback` note with `from`/`to`/`reason` fields

### Implementation for User Story 1

- [x] T015 [US1] Import `resolveFallback` in `open-sse/services/combo.js` at top of file; add `resolveFallback` call in `handleComboChat` failover loop — after `markComboMember` failure block, before next iteration picks `rotatedModels[i+1]`; inject returned fallback model if different from next (splices at `i+1`)
- [x] T016 [US1] Add `trace.note("group-fallback", { from, to, reason, fromGroup, toGroup, score })` in `open-sse/services/combo.js` within the T015 injection block; wrap entire T015 block in `try/catch` (fail-open: if `resolveFallback` throws, fall through to original ordering)

**Checkpoint**: Existing 296 combo tests still pass; new `combo-group-fallback.test.js` passes; trace shows `group-fallback` entry on simulated failure.

---

## Phase 4: User Story 2 - Plan-Execute Phase Filtering (Priority: P1)

**Goal**: `handlePlanExecuteChat` filters planner/worker/synthesizer model pools by role so each phase only gets models with the right capabilities, reducing timeout/context failures.

**Independent Test**: Call `handlePlanExecuteChat` with model "auto"; verify planner phase only considers models with `reasoning=true` + context>=128k; verify worker phase only considers models with `tools=true` + context>=64k.

### Tests for User Story 2

- [x] T017 [P] [US2] Write plan-execute role-filter test in `tests/unit/combo-plan-execute-role.test.js` — assert planner pool excludes non-reasoning models, worker pool excludes non-tools models

### Implementation for User Story 2

- [x] T018 [US2] Import `filterPoolForRole` in `open-sse/services/combo.js`; in `handlePlanExecuteChat`, replace direct model lists for planner/worker/synthesizer with filtered results: `plannerModels = await filterPoolForRole(availableModels, "planning")`, `workerModels = await filterPoolForRole(availableModels, "execute")`, `synthesizerModels = await filterPoolForRole(availableModels, "planning")`; wrap in try/catch (fail-open: use original list on error)

**Checkpoint**: `tests/unit/combo-plan-execute-role.test.js` passes; plan-execute end-to-end still works with model "auto".

---

## Phase 5: User Story 3 - Smart Routing + Plan-Orchestrator (Priority: P2)

**Goal**: `augmentModelsWithSmartPool` and `raceSmartChoice` in `systemoneRouter.js` call `filterPoolForRole` when a role is specified; plan-orchestrator uses the same filtering for its planner/executor selection.

**Independent Test**: Call `augmentModelsWithSmartPool([modelA, modelB], { role: "planning" })`; assert only models with `reasoning=true` + context>=128k returned. Call `raceSmartChoice` with role and verify same behavior.

### Tests for User Story 3

- [x] T019 [P] [US3] Write smart routing role-filter test in `tests/unit/smartAutoPool-role.test.js` — assert `augmentModelsWithSmartPool` with `role: "planning"` excludes non-reasoning models; assert without `role` returns original behavior

### Implementation for User Story 3

- [x] T020 [US3] Modify `augmentModelsWithSmartPool(models, options)` in `open-sse/services/smartAutoPool.js` — if `options.role` is set, call `filterPoolForRole(models, options.role)`; wrap in try/catch; when role is absent, use original logic
- [x] T021 [US3] Modify `raceSmartChoice(body, models)` in `open-sse/services/systemoneRouter.js` — extract `role` from `body`; if present, call `filterPoolForRole(models, role)` before the race logic; wrap in try/catch
- [x] T022 [P] [US3] Add `trace.note("role-filter", { role, inputCount, outputCount, excluded })` in both `smartAutoPool.js` and `systemoneRouter.js` filter call sites for observability

**Checkpoint**: `tests/unit/smartAutoPool-role.test.js` passes; smart routing without role behaves exactly as before; with role, filters correctly.

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Settings config + final validation

- [x] T023 [P] Add settings DB key `modelGrouping` in settings handler with defaults: `{ enabled: true, fallbackStrategy: "same-group-then-similar", contextBuckets: [128000, 200000, 800000], capabilityWeights: { vision: 20, reasoning: 15, tools: 15, search: 5 }, maxGroupsPerCombo: 10 }` in `open-sse/services/settings.js` (or equivalent settings location)
- [x] T024 [P] Add unit test for settings integration in `tests/unit/modelGroups-settings.test.js` — verify `modelGrouping.enabled=false` disables fallback injection; verify custom `contextBuckets` array overrides defaults
- [x] T025 Run full test suite and lint: vitest run on 5 spec-037 test files → 35/35 passed; eslint clean on all 9 changed files; combo regression `combo-*.test.js` → 302 passed / 1 skipped (pre-existing)
- [x] T026 [P] Quickstart validation: server trên port 20128 OK (chat completion trả HTTP 200, trace hợp lệ); smoke-test computeFingerprint/buildAllGroups/resolveFallback/filterPoolForRole qua vitest alias — pass; perf 1000 fingerprint < 20ms

---

## Dependencies & Execution Order

### Phase Dependencies

```
Phase 1 (Setup)
    ↓
Phase 2 (Foundational - Core Utility)  ← BLOCKS everything below
    ↓
┌───┴──────────────────┐
│                     │
Phase 3 (US1)    Phase 4 (US2)    ← can run in parallel after Phase 2
│
Phase 5 (US3)                ← can run in parallel with Phase 4
│
Phase 6 (Polish)             ← after all stories
```

### Within Each User Story

- Tests written **before** implementation
- Each phase is independently testable before moving to next
- All integration points wrapped in `try/catch` (fail-open)

### Parallel Opportunities

- T001 + T002: two test file stubs in parallel
- T003 + T004 + T005: three independent helper functions in parallel
- T008 + T005 (independent of T007): parallel
- T013 (tests) in parallel with T006–T012 (implementation)
- T014 (US1 test) in parallel with T015/T016 implementation
- Phase 3 and Phase 4 can be worked on simultaneously
- T020 + T021 in parallel (different files)

---

## Phase 7: Settings UI (FR-011)

- [x] **T027**: GET `/api/model-groups` (read-only groups + settings) — `src/app/api/model-groups/route.js`, reuses `buildAllGroups` + `getGroupingSettings`
- [x] **T028**: Sidebar link `/dashboard/model-grouping` — `src/shared/components/Sidebar.js`
- [x] **T029**: `ModelGroupingSettings` — `src/components/model-grouping/ModelGroupingSettings.js`: toggle `enabled`, `fallbackStrategy`, `contextBuckets`, `capabilityWeights`, `maxGroupsPerCombo`, save via PATCH `/api/settings`, read-only groups table
- [x] **T030**: Dashboard page — `src/app/(dashboard)/dashboard/model-grouping/page.js` (+ not-found shell)

## Verification (Phase 7)

- `npx eslint src/components/model-grouping/ModelGroupingSettings.js "src/app/(dashboard)/dashboard/model-grouping/page.js" src/app/api/model-groups/route.js src/shared/components/Sidebar.js`
- `npx vitest run tests/unit/modelGroups.test.js tests/unit/modelGroups-settings.test.js`
- `curl -s localhost:<port>/api/model-groups` (with auth) returns groups + settings
- Browser QA: toggle enabled/fallbackStrategy + save persists in settings; read-only groups table renders with current catalog

## Implementation Strategy

### MVP First (Phase 2 + Phase 3)

1. Complete Phase 1: Setup (2 files)
2. Complete Phase 2: Foundational - all 12 functions in `modelGroups.js`
3. Complete Phase 3: US1 - combo fallback integration
4. **STOP and validate**: Run `tests/unit/modelGroups.test.js` + `tests/unit/combo-group-fallback.test.js` + existing 296 combo tests
5. Deploy to port 20128, run quickstart scenarios

### Incremental Delivery

1. Phase 2 + 3 → MVP live
2. + Phase 4 → Plan-execute role filtering
3. + Phase 5 → Smart routing + plan-orchestrator
4. + Phase 6 → Settings + full validation

### Rollback

- Each integration (T015, T018, T020, T021) is independent; revert any single task to restore original behavior
- `modelGrouping.enabled=false` in settings disables all grouping logic without code changes

---

## Task Summary

| Phase | User Story | Tasks |
|-------|-----------|-------|
| Phase 1: Setup | — | T001–T002 (2) |
| Phase 2: Foundational | — | T003–T013 (11) |
| Phase 3: US1 | Combo Fallback | T014–T016 (3) |
| Phase 4: US2 | Plan-Execute Filtering | T017–T018 (2) |
| Phase 5: US3 | Smart Routing | T019–T022 (4) |
| Phase 6: Polish | — | T023–T026 (4) |
| Phase 7: Settings UI | FR-011 | T027–T030 (4) |
| **Total** | | **30 tasks** |

---

*Generated from spec `specs/037-model-grouping-resilience/spec.md` and plan `specs/037-model-grouping-resilience/plan.md`*
