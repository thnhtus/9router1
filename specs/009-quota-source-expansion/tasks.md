# Tasks: Quota Source Expansion

**Input**: Design documents from `/specs/009-quota-source-expansion/`

**Prerequisites**: plan.md (required), spec.md (required), research.md, data-model.md, contracts/, quickstart.md

**Tests**: Required per project convention; explicit unit suites under `tests/unit/`:
- `quota-reason-category.test.js`
- `quota-admin-credential.test.js`
- `quota-admin-lane.test.js`
- `quota-expansion-handlers.test.js`
- `quota-coverage-summary.test.js`

**Organization**: Tasks are grouped by user story (US1 through US4) with setup, foundational, and polish phases.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: US1, US2, US3, US4

---

## Phase 1: Setup & Shared Infrastructure

**Purpose**: Prepare registry capability additions and shared constants for reason categories and admin credentials.

- [ ] T001 [P] [US1] Update `open-sse/providers/registry/deepinfra.js`: add `features.usage: true`, `features.usageApikey: true`, and `transport.usage: "https://api.deepinfra.com/v1/me"` (plus secondary payment usage endpoint metadata).
- [ ] T002 [P] [US1] Update `open-sse/providers/registry/siliconflow.js`: add `features.usage: true`, `features.usageApikey: true`, and `transport.usage: "https://api.siliconflow.cn/v1/user/info"`.
- [ ] T003 [P] [US2] Update registry metadata for admin-lane providers (`open-sse/providers/registry/openai.js`, `anthropic.js`, `xai.js`, `aihubmix.js`): declare `features.usageAdminKey: true` and appropriate `transport.usageAdmin` or fallback endpoints.
- [ ] T004 [P] [US2] Create `src/shared/constants/quotaAdmin.js`: define allowed credential fields (`quotaAdminKey`, `quotaAdminOrgId`, `quotaAdminTeamId`), required inputs per provider, and UI field configuration.

**Checkpoint**: Registry flags and admin constants in place.

---

## Phase 2: Foundational (Reason Categories & Validation)

**Purpose**: Implement reason category derivation, zero-safe normalization, and strict admin credential validation.

- [ ] T005 [US3] Implement `REASON_CATEGORY`, `UNAVAILABLE_REASON`, and `reasonCategoryFor()` in `open-sse/services/quotaSources.js` covering `resolved`, `auth_failed`, `endpoint_unreachable`, `admin_required`, `no_public_endpoint`, and `web_only`.
- [ ] T006 [US1] Update `open-sse/services/quota/normalize.js`: add `reasonCategory` support to `makeQuotaEnvelope` and ensure zero-safe balance reporting (`0` remaining or `0%` used is valid `supported: true`).
- [ ] T007 [US2] Create `src/shared/utils/quotaAdminCredential.js`: implement pure validation (allowlist check, non-empty string ≤ 512 chars, required `quotaAdminTeamId` for `xai`) and redaction / sanitization (`hasQuotaAdminKey`, `quotaAdminConfigured`).
- [ ] T008 [P] [US3] Write unit test suite `tests/unit/quota-reason-category.test.js`: verify correct category mapping for all six closed states.
- [ ] T009 [P] [US2] Write unit test suite `tests/unit/quota-admin-credential.test.js`: verify validation rules, sanitization, and secret redaction.

**Checkpoint**: Reason categories and credential validation logic tested and passing.

---

## Phase 3: User Story 1 — Documented Usage Handlers (Priority: P1) 🎯 MVP

**Goal**: Implement account-quota handlers for `deepinfra` and `siliconflow` and wire them into `USAGE_HANDLERS`.

- [ ] T010 [US1] Create `open-sse/services/usage/deepinfra.js`: implement fetch for `https://api.deepinfra.com/v1/me` and `https://api.deepinfra.com/payment/usage` with Bearer key and `x-deepinfra-source: model-embed`, mapping response into normalized usage envelope.
- [ ] T011 [US1] Create `open-sse/services/usage/siliconflow.js`: implement fetch for `https://api.siliconflow.cn/v1/user/info` with Bearer key, mapping `totalBalance`, `balance`, and `chargeBalance` into normalized usage envelope.
- [ ] T012 [US1] Register `deepinfra` and `siliconflow` in `USAGE_HANDLERS` inside `open-sse/services/usage.js`.
- [ ] T013 [US1] Write unit test suite `tests/unit/quota-expansion-handlers.test.js`: verify parsing of successful responses, zero balances, and failure handling for `deepinfra` and `siliconflow`.

**Checkpoint**: US1 implemented; live/unit checks pass for deepinfra and siliconflow.

---

## Phase 4: User Story 2 — Privileged-Credential Admin Lane (Priority: P1)

**Goal**: Implement the admin-key quota lane for providers (`openai`, `anthropic`, `xai`, `aihubmix`) and extend `PUT /api/providers/[id]` validation.

- [ ] T014 [US2] Create `open-sse/services/usage/adminKey.js`: implement admin-key quota reads using `transport.usageAdmin ?? transport.usage` with provider-specific headers and optional org/team scope IDs.
- [ ] T015 [US2] Extend `src/app/api/providers/[id]/route.js`: integrate `validateQuotaAdminCredential` on `PUT` requests to safely store `quotaAdminKey`, `quotaAdminOrgId`, and `quotaAdminTeamId` in `providerSpecificData`.
- [ ] T016 [US2] Update `src/app/api/providers/client/route.js` and connection sanitizer: ensure admin credentials are never echoed back, emitting only `hasQuotaAdminKey` / `quotaAdminConfigured`.
- [ ] T017 [US2] Update `src/app/api/usage/[connectionId]/route.js`: invoke admin key reading when `features.usageAdminKey` is set and credential is present, or return `reasonCategory: "admin_required"` with zero upstream calls when missing.
- [ ] T018 [US2] Write unit test suite `tests/unit/quota-admin-lane.test.js`: test missing credential behavior, admin-key fetching, and secret leak prevention.

**Checkpoint**: Admin lane fully functional and tested.

---

## Phase 5: User Story 3 — Unsupported Labelling, Stale Serving, & Reason Categorization (Priority: P2)

**Goal**: Ensure exact unsupported categorization (`no_public_endpoint`, `web_only`), implement RAM snapshot caching for stale reads (`quotaSnapshotCache.js`), and populate `reasonCategory` across all usage routes.

- [ ] T019 [US3] Create `src/sse/services/quotaSnapshotCache.js`: implement in-memory RAM snapshot cache (15 min TTL, max 500 connections) for stale quota serving (`stale`, `staleSince`).
- [ ] T020 [US3] Update `src/app/api/usage/[connectionId]/route.js`: attach `reasonCategory`, fallback reading logic, and stale cache serving when live reads fail.
- [ ] T021 [US3] Update UI components (`src/app/(dashboard)/dashboard/usage/components/ProviderLimits/index.js`, `ProviderLimitCard.js`, `utils.js`): render `reasonCategory` badges, inline blocking reasons, and "Add admin key" action without re-parsing raw English messages.

**Checkpoint**: Reason categories, stale serving, and UI badges working correctly.

---

## Phase 6: User Story 4 — Operator Coverage Summary (Priority: P3)

**Goal**: Provide a read-only coverage summary endpoint and UI strip that reconciles exactly with row counts by construction.

- [ ] T022 [US4] Create `src/app/api/usage/coverage/route.js`: implement `GET /api/usage/coverage` returning totals grouped by `reasonCategory`, `byProvider` breakdown, and allowed categories list using the shared resolver.
- [ ] T023 [US4] Create `CoverageSummary` component (`src/app/(dashboard)/dashboard/usage/components/ProviderLimits/CoverageSummary.js`) and integrate it into the quota dashboard page.
- [ ] T024 [P] [US4] Write unit test suite `tests/unit/quota-coverage-summary.test.js`: assert that totals reconcile with connection rows by construction and JSON contract conforms to C3.

**Checkpoint**: Coverage summary API and UI operational.

---

## Phase 7: Polish, i18n, & Cross-Cutting Verification

**Goal**: Add any new UI text keys to i18n JSONs, verify tests via Vitest, run linter, and execute quickstart validation against `:20128`.

- [ ] T025 [P] Add any new UI string keys (e.g. admin key prompt, category labels) across `public/i18n/literals/*.json` (en, vi, ja, th at minimum).
- [ ] T026 Run targeted unit test suite: `cd tests && npx vitest run unit/quota-reason-category.test.js unit/quota-admin-credential.test.js unit/quota-admin-lane.test.js unit/quota-expansion-handlers.test.js unit/quota-coverage-summary.test.js unit/quota-fallback-lanes.test.js unit/quota-normalizer.test.js unit/quota-source-matrix.test.js` (expect all pass).
- [ ] T027 Run linter on changed files: `npx eslint open-sse/services/quotaSources.js open-sse/services/usage src/shared/utils/quotaAdminCredential.js src/app/api/usage src/app/api/providers 'src/app/(dashboard)/dashboard/usage/components/ProviderLimits'` (expect exit 0).
- [ ] T028 Execute quickstart.md scenarios S0–S8 against live `:20128` instance (reuse process; no new port).

**Checkpoint**: All verification gates passed successfully.

---

## Dependencies & Execution Order

### Phase Dependencies
- Phase 1 → Phase 2 → (Phase 3 & Phase 4) → Phase 5 → Phase 6 → Phase 7.
- Phase 3 (US1) and Phase 4 (US2) can run in parallel after Phase 2.

### Within Each User Story
- Test tasks (T008, T009, T013, T018, T024) should be written and verified alongside implementation.

### Parallel Opportunities
- Registry updates (T001, T002, T003) and constant definitions (T004) can run in parallel.
