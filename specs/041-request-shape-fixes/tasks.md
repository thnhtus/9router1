---

description: "Task list for Request-Shaping Fixes for Combo Failed Rate"

# Tasks: Request-Shaping Fixes for Combo Failed Rate

**Input**: Design documents from `/specs/041-request-shape-fixes/`
**Prerequisites**: plan.md ✅, spec.md ✅, research.md ✅, data-model.md ✅, contracts/ ✅, quickstart.md ✅

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1, US2, US3, US4)
- Include exact file paths in descriptions

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Verify design docs and prerequisites are in place

- [X] T001 [P] Verify design docs present in `specs/041-request-shape-fixes/` (plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md)

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core infrastructure that MUST be complete before ANY user story can be implemented

**Goal**: Shape constraint store keyed by (provider, model) plus the fail-open request shape normalizer, per data-model.md (`ModelShapeConstraint`, `UsageAttempt` storage contract).

**Independent Test**: With no constraints registered, `normalizeRequestForModel(body, model)` returns the body unchanged (fail-open).

### Implementation for Foundational

- [X] T002 Implement shape constraint store keyed by (provider, model): `registerShapeConstraint(provider, model, constraint)` and `getShapeConstraint(provider, model)` in `open-sse/services/requestShape.js` (ModelShapeConstraint: maxTokensCap, promptTokenLimit, toolsSupported, source)
- [X] T003 Implement `normalizeRequestForModel(body, model)` in `open-sse/services/requestShape.js` — fail-open: when any constraint is unknown, returns the original body with no skip/strip (Edge Cases rule)

---

## Phase 3: User Story 1 - Chuẩn hóa request shape trước khi dispatch qua combo (Priority: P1) 🎯 MVP

**Goal**: Requests are normalized per model before dispatch; models violating known constraints are skipped/demoted without attempts; fail-open when constraints unknown.

**Independent Test**: With mock capability table (model A max_tokensCap=1000 + request max_tokens=4000; model B toolsSupported=false + request with tools; model C promptTokenLimit=12288 + request ~38000 tokens), no attempt is created for violating models; B's attempt has tools stripped.

### Implementation for User Story 1

- [X] T004 [P] Implement max_tokens clamp in `normalizeRequestForModel` (clamp max_tokens to model maxTokensCap when body.max_tokens exceeds cap) (US1 AC1)
- [X] T005 [P] Implement tool strip in `normalizeRequestForModel` (strip tools/tool_choice when model toolsSupported=false) (US1 AC2)
- [X] T006 [P] Implement prompt limit skip in `normalizeRequestForModel` (skip model when estimated tokens > model promptTokenLimit; use `estimateRequestPromptTokens` + `getEffectivePromptLimit`) (US1 AC3)
- [X] T007 [US1] Wire `normalizeRequestForModel` into `handleComboChat` pre-dispatch loop in `open-sse/services/combo.js` — skip/demote models violating known constraints without recording attempts; wrap in try/catch (fail-open)

**Checkpoint**: Unit checks from `quickstart.md` (request shape) pass; no attempt for violating models.

---

## Phase 4: User Story 2 - Học prompt limit từ 400 cho mọi combo lồng (Priority: P2)

**Goal**: prompt limits learned from upstream 400 are stored per (provider, model) and applied in pre-checks for all combos.

**Independent Test**: Model with unknown limit receives a 400 "prompt token count of X exceeds the limit of Y"; after processing, `getShapeConstraint(provider, model).promptTokenLimit` = Y; next large request skips the model.

### Implementation for User Story 2

- [X] T008 [US2] Implement learn prompt limit from 400: parse with `parsePromptLimitFromError` (open-sse/services/contextLimitPrecheck.js) and store via the shape constraint store (open-sse/services/requestShape.js) for (provider, model) (US2 AC1)
- [X] T009 [US2] Apply learned prompt limit in `normalizeRequestForModel` skip logic in `open-sse/services/requestShape.js` (model with promptTokenLimit < estimated tokens is skipped) (US2 AC2)

---

## Phase 5: User Story 3 - Chia sẻ member health giữa combo lồng (Priority: P2)

**Goal**: Member health/bench state is keyed by model (not comboName), so nested combos (`auto = [worker, brain, council]`) share state.

**Independent Test**: Mark model M benched via combo "worker"; running combo "auto" ordering must demote M behind healthy models.

### Implementation for User Story 3

- [X] T010 [US3] Key MemberHealthState by model instead of comboName: update fairness/health accessors in `open-sse/services/combo.js` (`getComboMemberHealth`, `isMemberBenched`, `getComboBench`, `markComboMember`, `demoteFailedToBack`, `benchOrdered`, `fairnessOrdered`) so nested combos share state (US3 AC1–AC3)

---

## Phase 6: User Story 4 - Ghi traceId cho mọi attempt của một request (Priority: P2)

**Goal**: Every attempt of one request shares a single traceId in usageHistory/requestDetails.

**Independent Test**: Request with one 429 attempt then success: all UsageAttempt rows share the same traceId; dashboard shows request success with 1 failed attempt.

### Implementation for User Story 4

- [X] T011 [US4] Assign one traceId per request and propagate to all UsageAttempt rows in usageHistory/requestDetails (US4 AC1–AC3)

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: Contract/docs alignment and validation

- [X] T012 [P] Update `contracts/requestShape-precheck-api.md` if the signatures of touched helpers changed
- [X] T013 [P] Run quickstart.md validation scenarios (unit + live on :20128)

---

## Dependencies & Execution Order

### Phase Dependencies

```
Phase 1 (Setup)
    ↓
Phase 2 (Foundational)  ← BLOCKS all user stories
    ↓
Phase 3 (US1)  → Phase 4 (US2) can run in parallel (different concerns)
Phase 5 (US3)  → Phase 6 (US4) can run in parallel (different concerns)
Phase 7 (Polish)  ← depends on all desired stories being complete
```

### User Story Dependencies

- **User Story 1 (P1)**: can start after Phase 2; no dependencies on other stories
- **User Story 2 (P2)**: can start after Phase 2; uses constraint store from T002
- **User Story 3 (P2)**: can start after Phase 2; refactor of existing state access
- **User Story 4 (P2)**: can start after Phase 2; independent of other stories

### Within Each User Story

- Foundational utilities before wiring (T002/T003 before T007)
- Constraint store (T002) before T004–T006
- Learned limit (T008) before T009
- State keying refactor (T010) is independent of US1/US2 tasks

### Parallel Opportunities

- T001 (setup verify) — parallel with nothing else in Phase 1
- T004, T005, T006 — can run in parallel (different constraint types, no dependencies among them; all consume T002)
- T008 — can run in parallel with US1 tasks (different concern)
- T011 — can run in parallel with US1/US2/US3 tasks
- T012, T013 — after all desired stories

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1: Setup
2. Complete Phase 2: Foundational (CRITICAL - blocks all stories)
3. Complete Phase 3: User Story 1
4. **STOP and VALIDATE**: request shape scenarios pass
5. Deploy/demo if ready

### Incremental Delivery

1. Setup + Foundational → Foundation ready
2. Add User Story 1 → validate request shape normalization
3. Add User Story 2 → learned prompt limits apply
4. Add User Story 3 → nested combos share member health
5. Add User Story 4 → per-attempt traceId

---

## Notes

- Tests were not requested; verification via `quickstart.md` scenarios and existing unit tests.
- Each user story should be independently completable and testable.
