# Tasks: OpenCode Provider Model Refresh

**Input**: Design documents from `/specs/017-opencode-models-refresh/spec.md`

**Prerequisites**: spec.md (required), project conventions (Vitest, ESLint, live instance on port 20128).

**Tests**: Included (unit test `tests/unit/opencode-models-refresh.test.js` verifying catalog comparison, add/remove, and fail-open behavior).

**Organization**: Tasks are grouped by user story / requirement blocks to enable independent implementation and testing.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: US1 (Model List Alignment & Refresh), US2 (Non-Chat Explicit Routing), US3 (Quirk & Artifact Cleanup), US4 (Fail-Open Safety & Idempotency)

---

## Phase 1: Discovery & Analysis (Foundational Prerequisites)

**Purpose**: Inspect current registry and upstream catalog differences for `opencode`.

- [x] T001 [US1] Inspect current declared model list in `open-sse/providers/registry/opencode.js` against the live upstream catalog (`https://opencode.ai/zen/v1/models` or local proxy `http://localhost:20128/v1/models`) to establish the exact diff (valid, missing, stale).
- [x] T002 [US2] Audit all non-chat models in the live upstream catalog (such as systemone or responses format entries) to ensure their explicit target format (`targetFormat` or `kind`) is identified.

**Checkpoint**: Upstream diff and endpoint routing rules documented.

---

## Phase 2: Core Implementation (Model List & Endpoint Updates)

**Purpose**: Update the registry entry, capability definitions, and helper filters.

- [x] T003 [US1] Update `open-sse/providers/registry/opencode.js`: remove retired models (`flint-40b-free`, `seaglass-alpha-free`, and any rogue `opencode` entry), and add newly available free models (e.g. `flint-v1.1-free`) with human-readable display names.
- [x] T004 [US2] Ensure every non-chat model in `open-sse/providers/registry/opencode.js` declares an explicit endpoint format (e.g., `targetFormat: "openai-responses"` or `kind: "systemone"`).
- [x] T005 [US3] Clean up provider-level quirks and capability maps in `open-sse/providers/capabilities.js` and `open-sse/executors/opencode.js` that reference retired model IDs.
- [x] T006 [US1] Update suggested models filter for `opencode-free` in `src/app/api/providers/suggested-models/filters.js` to match the refreshed free catalog correctly.

**Checkpoint**: Registry and capabilities updated with zero stale models.

---

## Phase 3: Unit Testing

**Purpose**: Add unit tests for OpenCode model refresh, filtering, and fail-open behavior.

- [x] T007 [P] [US1] Create unit test file `tests/unit/opencode-models-refresh.test.js` to test catalog comparison, synchronization logic, and model inclusion/exclusion.
- [x] T008 [P] [US4] Add test cases in `tests/unit/opencode-models-refresh.test.js` verifying fail-open safety when upstream catalog fetch fails or returns an unusable payload (no partial writes).
- [x] T009 [P] [US4] Add test cases verifying idempotency: running the refresh / sync twice in a row produces zero diff (`added: 0`).

**Checkpoint**: Unit tests pass (`cd tests && npx vitest run opencode-models-refresh.test.js`).

---

## Phase 4: Live Verification & Quality Gate

**Purpose**: Verify against the running instance and enforce code quality checks.

- [x] T010 [US4] Verify the refreshed model list against the running instance model listing (`http://localhost:20128/v1/models` or provider endpoint) ensuring exact equality with zero diff.
- [x] T011 Run linter and formatting checks on changed files (`npx eslint <changed-files>`).
- [x] T012 Run full test suite regression check (`cd tests && npx vitest run`) and verify against baseline known-fails *(verified 2026-12-30: 1921 files, 6057 tests, 5936 passed; 19 pre-existing failures outside `known-fails.txt` in unrelated WIP suites, 0 failures in `opencode-models-refresh.test.js`; live `:20128/v1/models` returns exact 10 `oc/*` models)*.

**Checkpoint**: All acceptance criteria SC-001 through SC-005 satisfied.
