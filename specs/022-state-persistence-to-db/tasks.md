---
description: "Task list for Dual-Store Persistence (SQLite Control-Plane + Optional Postgres Data-Plane)"
---

# Tasks: Dual-Store Persistence (SQLite Control-Plane + Optional Postgres Data-Plane)

**Input**: Design documents from `specs/022-state-persistence-to-db/`
**Prerequisites**: [plan.md](file:///Users/thanhtu1/persona/9router1/specs/022-state-persistence-to-db/plan.md), [spec.md](file:///Users/thanhtu1/persona/9router1/specs/022-state-persistence-to-db/spec.md), [data-model.md](file:///Users/thanhtu1/persona/9router1/specs/022-state-persistence-to-db/data-model.md)

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: User story label (`US1`..`US6`)

---

## Phase 1: Foundational Schema & Migration (Blocking Prerequisites)

- [x] T001 Bump `SCHEMA_VERSION` to `14` and add `chatSessions` & `comboTraces` table definitions in `src/lib/db/schema.js`
- [x] T002 Create migration `src/lib/db/migrations/012-state-persistence-to-db.js` to create `chatSessions` and `comboTraces` tables/indexes
- [x] T003 Register migration `012-state-persistence-to-db.js` in `src/lib/db/migrations/index.js`

**Checkpoint**: SQLite schema v14 boots cleanly across `better-sqlite3`, `node:sqlite`, `bun:sqlite`, and `sql.js`.

---

## Phase 2: User Story 1 - Basic Chat Sessions & Drafts in SQLite (Priority: P1) 🎯 MVP

**Goal**: Move Basic Chat `sessions`, `activeSessionId`, `activeProviderId`, and `draft` from `localStorage` into `data.sqlite` with one-time auto-migration.
**Independent Test**: Create/edit/delete a chat session in `/dashboard/basic-chat`, open in another browser/incognito window, and verify full history loads from DB.

- [x] T004 [P] [US1] Implement `src/lib/db/repos/chatSessionsRepo.js` (`listChatSessions`, `getChatSession`, `upsertChatSession`, `bulkImportChatSessions`, `deleteChatSession`, `setActiveChatSession`)
- [x] T005 [P] [US1] Add authenticated API route `src/app/api/basic-chat/sessions/route.js` (`GET`, `POST`, `PUT`, `DELETE`, `export const dynamic = "force-dynamic"`)
- [x] T006 [US1] Update `src/app/(dashboard)/dashboard/basic-chat/BasicChatPageClient.js` to load/persist via `/api/basic-chat/sessions` and perform idempotent one-time import from `localStorage`
- [x] T007 [P] [US1] Add unit tests for `chatSessionsRepo` and `/api/basic-chat/sessions` in `tests/unit/state-persistence-to-db.test.js`

---

## Phase 3: User Story 2 - CLI Endpoint Presets in SQLite (Priority: P1)

**Goal**: Move CLI endpoint presets from `localStorage` into `kv(scope='cliEndpointPresets')` with one-time migration.
**Independent Test**: Save a custom endpoint preset in `/dashboard/cli-tools`, reload in another browser, and verify it persists.

- [x] T008 [P] [US2] Add authenticated API route `src/app/api/cli-tools/presets/route.js` (`GET`, `PUT`) backed by `kv` scope `cliEndpointPresets`
- [x] T009 [US2] Update `src/app/(dashboard)/dashboard/cli-tools/components/cliEndpointPresets.js` and `EndpointPresetControl.js` to sync with `/api/cli-tools/presets` and migrate existing `localStorage` presets once
- [x] T010 [P] [US2] Add unit tests for CLI endpoint presets API/migration in `tests/unit/state-persistence-to-db.test.js`

---

## Phase 4: User Story 3 - Antigravity Strike Blocks & Combo Traces (Priority: P2)

**Goal**: Persist active 15-minute `strikeBlocks` and last 100 `comboTraces` across server restarts (fail-open).
**Independent Test**: Seed an active strike block and a completed combo trace, re-hydrate module state, and verify both survive restart without failing requests on DB errors.

- [x] T011 [P] [US3] Update `src/sse/services/antigravityQuota.js` to persist `strikeBlocks` to `kv(scope='antigravityStrikeBlocks', key='blocks')` and hydrate non-expired blocks on first access
- [x] T012 [P] [US3] Implement `src/lib/db/repos/comboTracesRepo.js` (`appendComboTrace`, `listRecentComboTraces`, capped at 100 rows)
- [x] T013 [US3] Wire fail-open async persistence and startup hydration into `open-sse/services/comboTrace.js`
- [x] T014 [P] [US3] Add unit tests for `strikeBlocks` hydration/expiry and `comboTrace` fail-open persistence in `tests/unit/state-persistence-to-db.test.js`

---

## Phase 5: User Story 4 - Request Debug & Translator Logs in DB (Priority: P2)

**Goal**: Store `translator` debug snapshots and optional `ENABLE_REQUEST_LOGS` payloads in DB with retention pruning.
**Independent Test**: Call `POST /api/translator/save` and `GET /api/translator/load`; verify DB storage without writing `logs/translator/` files.

- [x] T015 [P] [US4] Update `src/app/api/translator/save/route.js` and `src/app/api/translator/load/route.js` to use `kv(scope='translatorLogs')` (with legacy `logs/translator/` read fallback)
- [x] T016 [P] [US4] Add fail-open DB sink + retention cap to `open-sse/utils/requestLogger.js` when `ENABLE_REQUEST_LOGS=true`
- [x] T017 [P] [US4] Add unit tests for translator DB load/save and `requestLogger` fail-open behavior in `tests/unit/state-persistence-to-db.test.js`

---

## Phase 6: User Story 5 - Model Catalog Override in DB (Priority: P3)

**Goal**: Store `model-catalog.json` override in `kv(scope='modelCatalog')` while keeping synchronous RAM lookup on the hot path.
**Independent Test**: Sync catalog, verify `getCatalogModalities` / `getCatalogLimits` return synced values synchronously from RAM cache backed by `kv`.

- [x] T018 [P] [US5] Update `src/lib/modelCatalog/sync.js` to write catalog override into `kv(scope='modelCatalog', key='override')` (keeping optional file mirror for backward compatibility if needed)
- [x] T019 [US5] Update `open-sse/providers/catalogOverride.js` to hydrate its synchronous in-memory cache from `kv('modelCatalog')` on boot/invalidation
- [x] T020 [P] [US5] Add unit tests for synchronous `catalogOverride` hydration in `tests/unit/state-persistence-to-db.test.js`

---

## Phase 7: User Story 6 - Optional Postgres Data-Plane, Vector & Telemetry Offload (Priority: P2)

**Goal**: When `DATABASE_URL` is set, offload high-write, large-blob, vector, and telemetry tables to Postgres (+ `pgvector`), while keeping `data.sqlite` as the fast local control-plane and zero-config default.
**Independent Test**: Run targeted tests with mocked/real Postgres adapter verifying `DATABASE_URL` routes data-plane writes away from SQLite and fails open on error; without `DATABASE_URL`, zero `pg` imports or connections occur.

- [x] T021 [US6] Create `src/lib/db/postgres.js` (lazy `pg` Pool gated by `DATABASE_URL`, idempotent Postgres DDL for data-plane tables, `pgvector` extension probe, fail-open health flag)
- [x] T022 [P] [US6] Implement `src/lib/cache/postgresResponseCacheStore.js` (with `pgvector` semantic similarity query when available) and wire into `src/lib/cache/selectResponseCacheStore.js`
- [x] T023 [P] [US6] Unify `src/lib/db/repos/agentMemoriesRepo.js` to use `src/lib/db/postgres.js` (`pgvector`) when `DATABASE_URL` is set (preserving `JEV_SUPABASE_URL` and SQLite fallback)
- [x] T024 [P] [US6] Add Postgres data-plane routing to `src/lib/db/repos/usageRepo.js` (`usageHistory`, `usageDaily`, `readKeyUsage`, `readConnectionUsage` paths)
- [x] T025 [P] [US6] Add Postgres `JSONB` routing to `src/lib/db/repos/requestDetailsRepo.js`
- [x] T026 [P] [US6] Add Postgres routing to hourly rollup & event repos (`jevLogs`, `tokenSaverRepo`, `skillPickStats`, `mcpCallRepo`, `promptInstructionRepo`, `pxpipe/events`, `delegationAlertsRepo`, `codeModeRunsRepo`, `comboTracesRepo`)
- [x] T027 [P] [US6] Add Postgres routing to agent execution repos (`agentRunsRepo.js`, `modelAgentRunsRepo.js`, `agentWorkflowsRepo.js` runs, `agentInterventionsRepo.js`)
- [x] T028 [P] [US6] Update `open-sse/services/memoryGraph.js` to use `@langchain/langgraph-checkpoint-postgres` (`PostgresSaver`) when `DATABASE_URL` is set, falling back to `SqliteSaver` (`memory.sqlite`)
- [x] T029 [P] [US6] Add unit tests for dual-store routing, `pg` lazy loading, and fail-open degradation in `tests/unit/postgres-dataplane-offload.test.js`

---

## Phase 8: Verification & Quality Gates (Constitution Principle V)

- [x] T030 Run `cd tests && npx vitest run unit/state-persistence-to-db.test.js unit/postgres-dataplane-offload.test.js`
- [x] T031 Run `node tests/__baseline__/verify-no-regression.mjs` to ensure zero regressions against known-fail baseline
- [x] T032 Run `npx eslint .` on all modified/created files
- [x] T033 Live smoke test against running instance on port `20128` (`/dashboard/basic-chat`, `/dashboard/cli-tools`, `/api/translator/load`, `/v1/chat/completions`) — Verified health `db: ok`, `/v1/models` 200, `/v1/chat/completions` 404 provider credential error (route live), `/api/cli-tools/presets` 401 unauthenticated; authenticated dashboard routes not testable without valid login credentials
