# Tasks: Provider Cache-Aware Routing & Usage Surfacing

**Input**: Design documents from `/specs/031-provider-cache-aware-routing/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/cache-capability.md, quickstart.md

**Tests**: Required (Constitution V, evidence-verified change). Test tasks are part of each phase.

**Organization**: Grouped by user story so each story is independently deliverable.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency)
- **[Story]**: US1 capability visibility · US2 request-side marking · US3 usage/cost · US4 policy overrides
- Every task names the exact file path.

---

## Phase 1: Setup

- [x] T001 Create the capability module skeleton: add `cache` block support (empty) to `open-sse/providers/registry/index.js` consumer shape in `open-sse/providers/capabilities.js` (no behaviour yet).
- [x] T002 [P] Add test file stubs `tests/unit/cache-capability.test.js`, `tests/unit/cache-anchor-policy.test.js`, `tests/unit/cache-usage-generic.test.js` importing the not-yet-existing exports (red first).
- [x] T003 [P] Add i18n literal keys for the four cache badges in `public/i18n/literals/en.json` (and the other locale files) per `010-i18n-full-implementation`.

---

## Phase 2: Foundational (blocking prerequisites)

**⚠️ CRITICAL**: capability data + accessor must exist before any story.

- [x] T004 Implement `getCacheCapability(provider, model)` in `open-sse/providers/capabilities.js` with the unknown default record and model-level override layering (contract §1).
- [x] T005 [P] Document the `cache` block in `open-sse/providers/registry/README` or the registry generator comment (wherever registry entries are documented) with the schema from `data-model.md` §1.
- [x] T006 Add the `cache` block to the providers whose behaviour is already verified in code: `open-sse/providers/registry/anthropic.js` + `claude.js` (anthropic-ephemeral, limit 4, auto), `openai.js` + `codex.js` (cache-key, auto), `gemini.js` (cache-key, auto), `openrouter.js` (anthropic-ephemeral for Claude/Gemini, auto), `alicode.js` + `alicode-intl.js` + `alims-intl.js` + `alitp-intl.js` (anthropic-ephemeral, passthrough), `commandcode.js` (unknown, but usage fields recorded).
- [x] T007 [P] Fill the remaining matrix rows in `specs/031-provider-cache-aware-routing/research.md` §2 from public provider docs with a source link per row; anything unverified stays `unknown`.
- [x] T008 Verify `getCacheCapability` returns the unknown record for an arbitrary non-registry provider and for a malformed `cache` block (test in `tests/unit/cache-capability.test.js`).

**Checkpoint**: capability lookup works and is tested; stories can start.

---

## Phase 3: User Story 2 - Reused context is actually reused (Priority: P1) 🎯 MVP

**Goal**: One policy dispatch for marker anchoring/stripping, provider-agnostic.
**Independent Test**: `tests/unit/cache-anchor-policy.test.js` plus manual request inspection from `quickstart.md` §2.

### Tests for US2

- [x] T009 [P] [US2] In `tests/unit/cache-anchor-policy.test.js`: `support: "no"` strips markers; `unknown` passes client markers and adds none; `yes/auto/anthropic-ephemeral` anchors to the limit; client 4 markers → gateway adds none; `yes/auto/cache-key` sets `prompt_cache_key` from session seed and leaves an existing one.

### Implementation for US2

- [x] T010 [US2] Create `open-sse/translator/concerns/cacheAnchor.js` with `applyPromptCachePolicy(body, ctx)` dispatching per contract §3, delegating to `anchorClaudeCache` and `anchorOpenRouterCache` (never duplicating their logic), fail-open on error.
- [x] T011 [US2] Extend marker counting so quota is counted in the final format: export `countOpenAIMarkers` from `open-sse/translator/formats/openai.js` (or a shared counter) and reuse it in `cacheAnchor.js`.
- [x] T012 [US2] Replace the hardcoded branch in `open-sse/handlers/chatCore.js:487-500` with a single `applyPromptCachePolicy` call using the resolved policy.
- [x] T013 [P] [US2] Add a generic strip path for providers that reject markers but do not go through `filterToOpenAIFormat` (e.g. `open-sse/executors/kimchi.js` already strips manually — move that decision to capability `support: "no"`).
- [x] T014 [US2] Add one translator request fixture per marker style under `tests/translator/` and register it in the fixture runner.

**Checkpoint**: markers correct per provider; US2 independently testable.

---

## Phase 4: User Story 3 - Cached usage recorded, priced, displayed (Priority: P2)

**Goal**: One canonical usage form from every provider's payload.

### Tests for US3

- [x] T015 [P] [US3] In `tests/unit/cache-usage-generic.test.js`: factory reads the first present field; `inputInclusive: true` vs `false` math; clamp when `cached > prompt`; no fields → no cache details.

### Implementation for US3

- [x] T016 [US3] Add `createCacheUsageExtractor(usageRecord)` to `open-sse/translator/concerns/usage.js` and wire `USAGE_EXTRACTORS.commandcode` (and other documented providers) through it; keep bespoke `claude`/`gemini` math untouched.
- [x] T017 [US3] Fix cache-exclusive conversion + clamp in `canonicalizeUsage` / `saveUsageStats` in `open-sse/handlers/chatCore/requestDetail.js`.
- [x] T018 [P] [US3] Add missing `cached` rates in `open-sse/providers/pricing.js` for models that report cache tokens (data task; each addition sourced from the provider price page).
- [x] T019 [P] [US3] Verify `formatDoneLine`, `RequestDetailsTab.js` and `CacheTab.js` show read vs creation separately and do not mix an upstream prompt-cache hit with a 9Router response-cache hit (FR-013).
- [x] T020 [US3] Add a test in `tests/unit/cached-token-usage.test.js` proving cost for a cached request is lower by exactly the cached portion × price difference.

**Checkpoint**: numbers consistent end-to-end.

---

## Phase 5: User Story 1 - See which models cache (Priority: P1, UI slice)

**Goal**: Capability visible before sending.
**Independent Test**: `quickstart.md` §1.

- [x] T021 [P] [US1] Add `promptCache: { support, mode }` to the model payload in `src/app/api/v1/models/info/route.js`.
- [x] T022 [US1] Render the badge in `ModelRow` in `src/app/(dashboard)/dashboard/providers/components/ModelsCard.js` using the i18n keys from T003.
- [x] T023 [P] [US1] Add a unit test for the payload mapping (existing models-info test file if present, else `tests/unit/models-info-prompt-cache.test.js`).

---

## Phase 6: User Story 4 - Per-provider policy override (Priority: P3)

**Goal**: Operator kill switch per provider.

- [x] T024 [US4] Add `promptCacheProviderOverrides` + `resolvePromptCachePolicy` to `open-sse/config/responseCacheConfig.js` (contract §2), default `{}`.
- [x] T025 [P] [US4] Accept/return the field in `src/app/api/response-cache/route.js` (contract §5).
- [x] T026 [US4] Add the per-provider toggle UI to `src/app/(dashboard)/dashboard/usage/components/ResponseCacheCard.js`.
- [x] T027 [P] [US4] Test precedence (override > global > default) in `tests/unit/response-cache.test.js` and a test that the global toggle still works unchanged.

---

## Phase 7: Polish & Verification

- [x] T028 Re-run and review golden snapshots: `tests/translator/__snapshots__/*` and `tests/__baseline__/*` (review every diff, never blind-update).
- [x] T029 Run `npx vitest run` for the full suite; fix regressions.
- [x] T030 [P] Run `npx tsc --noEmit` and `npx eslint open-sse src/app/api src/app/(dashboard)/dashboard/providers`.
- [x] T031 [P] Walk `quickstart.md` §1–§4 with real credentials; record provider/model/turn-2 cache hit in the spec's daily notes.
- [x] T032 Update `CHANGELOG.md` with one entry for the feature.

## Dependencies

- T004 blocks T009–T012, T016, T021, T024.
- T010–T012 block T014.
- T016 blocks T020.
- T003 blocks T022.
- T024 blocks T025–T027.

## Parallel execution examples

- Parallel: T002, T003, T005, T007.
- Parallel within US3: T018, T019.
- Parallel within US4: T025, T027 after T024.

## MVP scope

US2 + Foundational (T001–T014) already saves money on every caching provider and is shippable alone; US3 then makes it measurable, US1 makes it visible, US4 adds the kill switch.
