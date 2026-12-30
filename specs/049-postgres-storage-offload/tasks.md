# Tasks: Offload heavy SQLite data to Postgres/Supabase

**Input**: Design documents from `/specs/049-postgres-storage-offload/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/supabase-storage.md, contracts/storage-health.md, contracts/migration-cli.md, quickstart.md

**Tests**: Test tasks are included because spec FR-015 requires automated coverage plus evidence-verified live validation.

**Organization**: Tasks are grouped by user story (US1–US5) with shared setup/foundational and polish phases.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no incomplete-task dependency)
- **[Story]**: User story label for user-story phase tasks only (`[US1]`…`[US5]`)
- Every task includes an exact file path

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Capture current baseline and prepare optional direct-Postgres dependency/config.

- [X] T001 Record pre-change SQLite table row counts/page sizes (`~/.9router-dev/db/data.sqlite`) and `/api/health` storage snapshot from existing port 20128 into `specs/049-postgres-storage-offload/baseline.md` (do not print secrets; do not restart server).
- [X] T002 [P] Add `pg` to `optionalDependencies` in `package.json` and verify `src/lib/db/postgres.js` keeps `pg` lazy-loaded with a clear disabled/direct-mode error path when missing.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared storage resolver/mapping/fallback/outbox + canonical remote schema/RPCs required by all user stories.

**⚠️ CRITICAL**: No user-story implementation can start until this phase is complete.

- [X] T003 [P] Create entity registry with logical entities, canonical Supabase `snake_case` table names, SQLite/direct-PG legacy names, fallback class, and retention defaults in `src/lib/db/storage/entities.js` (per `data-model.md`).
- [X] T004 [P] Create row/column mapping helpers (camelCase ↔ snake_case, JSON parse/stringify, deterministic usage `dedupe_key`, retention config helpers) in `src/lib/db/storage/mapping.js`.
- [X] T005 [P] Create backend resolver with hybrid selection (`DATABASE_URL` direct Postgres → Supabase REST → SQLite), `STORAGE_OFFLOAD_ENABLED` rollback switch, per-entity status/telemetry registry (lastError/lastSuccess/fallbackCount) in `src/lib/db/storage/resolver.js`, including cached missing-table/RPC configuration errors with backoff so requests do not retry 404 per call.
- [X] T006 [P] Create bounded in-memory observability queue (configurable capacity, oldest-drop, background drain, depth/capacity metrics) in `src/lib/db/storage/observabilityQueue.js`.
- [X] T007 [P] Create durable SQLite outbox helpers (enqueue/coalesce absolute state or dedupe events, retry with backoff, pending count, idempotent flush) in `src/lib/db/storage/outbox.js`, plus a reusable background flush/drain worker in `src/lib/db/storage/worker.js` started from `src/instrumentation.js` for outbox + observability queue.
- [X] T008 [P] Add SQLite migration `src/lib/db/migrations/019-storage-offload.js` creating `storage_outbox` (schema/indices per data-model), register it in `src/lib/db/migrations/index.js`, and add table definition to `src/lib/db/schema.js`.
- [X] T009 [P] Create `scripts/supabase/049-heavy-storage.sql` with canonical `snake_case` tables/indexes, `jev_breaker_events.until` column, RPCs (`record_usage`, `mcp_call_hourly_inc`, `token_saver_hourly_inc`, `prompt_instruction_hourly_inc`, `skill_pick_hourly_inc`, `jev_hourly_inc`), and service-role-only execute grants per `contracts/supabase-storage.md` and `data-model.md`.
- [X] T010 Apply `scripts/supabase/049-heavy-storage.sql` to the existing Supabase project via Supabase MCP `apply_migration`/SQL editor (project ref `dglmebbqxgreyxbpzesk`) and verify tables + RPCs via `execute_sql`; do not print credentials (depends on T009).
- [X] T011 [P] Update `src/lib/db/postgres.js` direct-Postgres DDL for missing offload tables/columns (`agentWorkflowTriggerEvents`; `agentWorkflowRuns.triggerEventId/skipReason/attemptCount`; `usageHistory.dedupe_key` + unique index; required constraints/indexes) and add a transaction helper (`pgTransaction`) using `pg` pool client for atomic usage writes.
- [X] T012 [P] Add foundational unit tests in `tests/unit/storage-offload-resolver.test.js` and `tests/unit/storage-offload-fallback.test.js` covering registry/mapping/resolver/rollback switch, cached 404/config-error backoff, bounded queue drop-oldest/drain, and outbox retry/idempotency (depends T003–T007).

**Checkpoint**: Shared resolver/storage helpers, SQLite outbox migration, and Supabase canonical schema/RPCs are ready.

---

## Phase 3: User Story 1 - Offload observability/history tables (Priority: P1) 🎯 MVP

**Goal**: Route `requestDetails`, `modelAgentRuns`, and `comboTraces` to the configured Postgres target with working retention, bounded-memory fail-open fallback, and legacy read compatibility.

**Independent Test**: On a temp/isolated test DB and mocked Supabase REST, write/read request details, model agent runs, and combo traces; verify canonical `snake_case` payloads, remote retention, queue behavior on failure, and correct legacy combo-trace normalization.

### Tests for User Story 1

- [X] T013 [P] [US1] Add tests in `tests/unit/storage-offload-us1.test.js` for requestDetails/modelAgentRuns/comboTraces routing, bounded queue fallback, retention (`requestDetails` maxRecords, `comboTraces` ≤100, completed `modelAgentRuns` 30d while active preserved), and legacy combo timestamp/id normalization.
- [X] T014 [P] [US1] Add contract tests in `tests/unit/storage-offload-contracts-us1.test.js` asserting canonical Supabase table/column names (`request_details`, `model_agent_runs`, `combo_traces`) and retention/REST query payloads.

### Implementation for User Story 1

- [X] T015 [P] [US1] Refactor `src/lib/db/repos/requestDetailsRepo.js` to use resolver/mapping/canonical `request_details` via Supabase REST or direct `"requestDetails"` PG, add remote prune for configured `observabilityMaxRecords`, bounded-memory queue fallback (no SQLite growth when healthy remote), dual-read legacy SQLite during transition, and error/health telemetry.
- [X] T016 [P] [US1] Refactor `src/lib/db/repos/comboTracesRepo.js` to always generate/store explicit `id`, normalize `started_at` to epoch-ms bigint, prune latest 100 traces on SQLite/PG/Supabase paths, use bounded-memory queue fallback, map canonical `combo_traces`, and dual-read legacy SQLite.
- [X] T017 [P] [US1] Refactor `src/lib/db/repos/modelAgentRunsRepo.js` to make remote the primary write/read path when configured (not fire-and-forget SQLite primary), map canonical `model_agent_runs`, add finished-run 30-day retention preserving active runs, bounded-memory queue fallback with read-your-writes behavior for recently queued runs, and dual-read legacy SQLite.

**Checkpoint**: US1 MVP is independently functional and testable on mocked remote/temp DB.

---

## Phase 4: User Story 2 - Offload usage accounting and hourly counters (Priority: P1) 🎯

**Goal**: Store usage history/daily aggregates/lifetime counter and hourly stats in Postgres/Supabase with transactional/idempotent accounting, atomic counters, and durable SQLite outbox fallback.

**Independent Test**: With mocked remote/RPC and temp SQLite, write usage records and retry duplicates; verify single `usage_history` row, atomic `usage_daily`/lifetime increments, atomic hourly counter increments across retries, and durable outbox resync after simulated failure without double counting.

### Tests for User Story 2

- [X] T018 [P] [US2] Add tests in `tests/unit/storage-offload-usage-rpc.test.js` for `record_usage` dedupe/atomic behavior, hourly increment RPC payloads, direct-PG transaction path, durable outbox fallback/resync, and legacy SQLite dual-read merge.
- [X] T019 [P] [US2] Add contract tests in `tests/unit/storage-offload-contracts-us2.test.js` asserting canonical tables (`usage_history`, `usage_daily`, `app_meta`, hourly snake tables) and RPC parameter shapes.

### Implementation for User Story 2

- [X] T020 [US2] Refactor `src/lib/db/repos/usageRepo.js` to write usage via hybrid path: single transactional `record_usage` RPC over Supabase REST when no `DATABASE_URL`, or equivalent direct-PG transaction via `pgTransaction`; compute/preserve `dedupe_key`, update daily aggregate/lifetime atomically, add durable SQLite outbox fallback + background resync, reads merge remote + legacy SQLite during transition, and prune `usageHistory` older than 90 days while keeping `usageDaily`/aggregates; SQLite fallback lifetime uses `_meta` key `totalRequestsLifetime` (remote uses `app_meta`).
- [X] T021 [P] [US2] Refactor `src/lib/db/repos/tokenSaverRepo.js` to use canonical `token_saver_hourly` with atomic `token_saver_hourly_inc` RPC/direct-PG upsert and durable outbox fallback storing absolute bucket snapshots (never silently drop stats or double count).
- [X] T022 [P] [US2] Refactor `src/lib/db/repos/promptInstructionRepo.js` to use canonical `prompt_instruction_hourly` with atomic `prompt_instruction_hourly_inc` RPC/direct-PG upsert and durable outbox fallback storing absolute bucket snapshots.
- [X] T023 [P] [US2] Refactor `src/lib/skillPickStats.js` to use canonical `skill_pick_hourly` with atomic `skill_pick_hourly_inc` RPC/direct-PG upsert and durable outbox fallback storing absolute bucket snapshots.
- [X] T024 [P] [US2] Refactor `src/lib/db/repos/mcpCallRepo.js` to use canonical `mcp_call_hourly` with applied `mcp_call_hourly_inc` RPC/direct-PG upsert, durable outbox fallback storing absolute bucket snapshots, and remote+legacy read merge.
- [X] T025 [US2] Update `src/lib/jevLogs.js` aggregate paths (`jevHourly`, `jevBreakerEvents`) to write canonical `jev_hourly`/`jev_breaker_events` via resolver: atomic `jev_hourly_inc` RPC/direct-PG upsert for hourly increments, absolute breaker-event insert with `until` via ignore-duplicates, durable outbox fallback, and preserve existing `_meta` push cursor compatibility without double counting.

**Checkpoint**: US2 accounting and hourly stats are functional independently with exact/idempotent behavior.

---

## Phase 5: User Story 3 - Offload workflow/agent history and raw JEV logs (Priority: P2)

**Goal**: Move workflow/agent execution history and raw `jevLogs` off SQLite; keep workflow/automation definitions on SQLite; apply durable outbox or bounded queue fallback per policy.

**Independent Test**: With temp SQLite/mocked remote, write trigger events, workflow runs, agent runs/interventions, delegation alerts and raw JEV logs; verify canonical tables, definitions stay SQLite, retention (14d/30d), dual-read, and fallback behavior.

### Tests for User Story 3

- [X] T026 [P] [US3] Add tests in `tests/unit/storage-offload-us3.test.js` covering canonical routing/mapping for workflow/agent history and `jev_logs`, durable outbox fallback, bounded queue for raw JEV logs, retention 14d/30d, and definitions staying SQLite.
- [X] T027 [P] [US3] Add contract tests in `tests/unit/storage-offload-contracts-us3.test.js` asserting canonical `snake_case` history tables/columns and prune queries.

### Implementation for User Story 3

- [X] T028 [US3] Refactor `src/lib/db/repos/agentWorkflowEventsRepo.js` to add Supabase/direct-PG target path for canonical `agent_workflow_trigger_events`, resolver/mapping, durable SQLite outbox fallback, remote+fallback prune at 14 days, and dual-read legacy SQLite.
- [X] T029 [US3] Refactor `src/lib/db/repos/agentWorkflowsRepo.js` so workflow definitions stay SQLite-only (remove/disable definition Supabase reads/writes; verify `src/lib/db/repos/agentAutomationsRepo.js` stays SQLite-only untouched) while `agentWorkflowRuns` uses canonical `agent_workflow_runs` via resolver/outbox/dual-read and remote prune.
- [X] T030 [P] [US3] Refactor `src/lib/db/repos/agentRunsRepo.js` to canonical `agent_runs` via resolver/mapping with durable outbox fallback and dual-read.
- [X] T031 [P] [US3] Refactor `src/lib/db/repos/agentInterventionsRepo.js` to canonical `agent_run_interventions` with durable outbox fallback and dual-read.
- [X] T032 [P] [US3] Refactor `src/lib/db/repos/delegationAlertsRepo.js` to canonical `delegation_alerts` with consistent fallback/dual-read and remote-aware acknowledge/update/delete.
- [X] T033 [US3] Update `src/lib/jevLogs.js` raw log writes/reads (`jevLogs`) to canonical `jev_logs` remote path, bounded-memory queue fallback, 30-day retention, and dual-read legacy SQLite (preserve aggregate path from T025; do not run in parallel with T025).

**Checkpoint**: US3 history/raw-log data is off SQLite while workflow definitions remain SQLite.

---

## Phase 6: User Story 4 - Safe migration, legacy cleanup, reclaim space (Priority: P2)

**Goal**: Idempotently migrate existing SQLite history/data to canonical remote tables, verify parity, consolidate duplicate Supabase tables, and safely prune/`VACUUM` SQLite.

**Independent Test**: Run migration dry-run/copy/verify against a temp SQLite copy and mocked REST; rerun three times; verify resume checkpoints, deterministic normalization, duplicate-table consolidation behavior, cleanup safety guards, and expired kv pruning.

### Tests for User Story 4

- [X] T034 [P] [US4] Add tests in `tests/unit/migrate-heavy-storage.test.js` for dry-run/migrate/resume/idempotency, verification mismatch detection, cleanup requires backup+verified, legacy combo normalization/repair migration, usage dedupe preservation, hourly/JEV absolute merge, `jev_logs` id/sequence handling, lifetime counter `_meta`, and kv expired-signature prune.

### Implementation for User Story 4

- [X] T035 [US4] Implement core `scripts/migrate-heavy-storage.mjs` (ESM, loads `.env`/`.env.local` safely, reads SQLite live DB read-only, batch copy to canonical Supabase tables or direct PG when configured, checkpoints in `_meta`, `--dry-run/--migrate/--entity/--batch-size/--resume/--restart-entity/--cutover/--json`) with entity adapters and legacy normalizers per `contracts/migration-cli.md` (including `jevHourly`/`jevBreakerEvents` absolute merge, `lifetimeCounter` from `_meta`, direct-PG camelCase mapping, and controlled cutover/delta rescan).
- [X] T036 [US4] Extend `scripts/migrate-heavy-storage.mjs` with `--verify` parity checks (counts/keys/representative fields), `--cleanup --backup --verify` safety guards, expired `kv` thought-signature prune, and `--vacuum` maintenance-window-only workflow.
- [X] T037 [P] [US4] Create `scripts/supabase/049-consolidate-legacy.sql` to merge/archive/drop duplicate Supabase tables (`agentMemories`→`agent_memories`, `jevHourly`→`jev_hourly`, `jevBreakerEvents`→`jev_breaker_events`, `mcpCallHourly`→`mcp_call_hourly`) and archive/drop empty camel `usageHistory`/`usageDaily` after confirming empty, leaving out-of-scope `codeModeRuns` untouched; include verification/backup guards and parity queries.
- [X] T038 [US4] Execute `scripts/supabase/049-consolidate-legacy.sql` on Supabase via MCP only after verification/confirmation, verify row parity/archives, then archive/drop old duplicate tables including confirmed-empty camel usage tables (leave `codeModeRuns` untouched) (depends T010/T037; destructive step requires explicit confirmation).
- [X] T039 [US4] Add SQLite repair migration `src/lib/db/migrations/020-combo-trace-repair.js`, register in `src/lib/db/migrations/index.js`, and update `src/lib/db/schema.js` as needed to rebuild/normalize legacy `comboTraces` (`id`/`startedAt`) so retention is permanently fixed.

**Checkpoint**: Existing data is migrated/verified, duplicates consolidated, legacy data fixed, SQLite cleanup/vacuum workflow is ready and safe.

---

## Phase 7: User Story 5 - Honest storage health and rollback visibility (Priority: P3)

**Goal**: Report actual per-entity backend/fallback/queue/outbox/migration status via `/api/health` and support rollback switch.

**Independent Test**: Call mocked/unit health handler and live `GET /api/health` on port 20128; verify entity backend reflects resolver actual state, errors/fallback/queue/outbox/migration counters show correctly, and `STORAGE_OFFLOAD_ENABLED=false` reports SQLite.

### Tests for User Story 5

- [X] T040 [P] [US5] Add tests in `tests/unit/storage-offload-health.test.js` for actual per-entity health/migration/queue/outbox report, failure/fallback error reporting, backward-compatible `heavyTables`, and rollback switch behavior.

### Implementation for User Story 5

- [X] T041 [US5] Refactor `src/lib/db/storageBackend.js` to derive actual entity backends/status from resolver and expose sqlite file size, offload switch, entity telemetry, and backward-compatible `health()`/`heavyTables` helpers (retain aliases `usage`→`usageHistory`, `mcpCalls`→`mcpCallHourly`).
- [X] T042 [US5] Extend `src/app/api/health/route.js` response per `contracts/storage-health.md` with `storage.offload`, `storage.entities`, and actual `heavyTables` mapping while preserving existing fields; T043 adds `storage.migration` once migrationStatus helper exists.
- [X] T043 [US5] Add `src/lib/db/storage/migrationStatus.js` (read/write `_meta` migration summary), wire `scripts/migrate-heavy-storage.mjs` + `src/lib/db/storageBackend.js`/`src/app/api/health/route.js` to surface `storage.migration`, and update tests; depends on T035/T036/T042 and does not run in parallel with CLI file tasks.
- [X] T044 [P] [US5] Document `STORAGE_OFFLOAD_ENABLED`, retention defaults/overrides, migration/rollback steps in `README.md` and `.env.example` (never include real secrets).

**Checkpoint**: Operators can verify actual backend routing, fallback/migration state, and roll back safely.

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: Evidence-verified completion across tests, lint, live runtime, and documentation.

- [ ] T045 Run `cd tests && npx vitest run` on targeted suites `unit/storage-offload-*.test.js` and `unit/migrate-heavy-storage.test.js`, fix failures, then from repo root run `node tests/__baseline__/verify-no-regression.mjs`; record results in `specs/049-postgres-storage-offload/verification.md`.
- [X] T046 [P] Run `npx eslint` on all changed files under `src/lib/db/**`, `src/lib/jevLogs.js`, `src/lib/skillPickStats.js`, `src/app/api/health/route.js`, `scripts/**`, and `tests/unit/storage-offload-*.test.js`/`tests/unit/migrate-heavy-storage.test.js`; fix lint errors and run `git diff --check`.
- [ ] T047 Live verification on existing port 20128: build/restart existing standalone service only on the same port if needed, run `GET /api/health`, representative writes/reads per `specs/049-postgres-storage-offload/quickstart.md`, verify canonical Supabase rows and SQLite non-growth, confirm fallback/outage drill (≥99.9% chat success), measure representative request latency overhead against baseline p95 <50ms or record limitation, and run/review the 24-hour soak telemetry for SC-006/SC-007 (health truth, zero silent drops, exact hourly/lifetime counters); record evidence in `specs/049-postgres-storage-offload/verification.md` (no destructive cleanup without explicit confirmation).
- [X] T048 [P] Re-check contracts/plan/spec consistency (`specs/049-postgres-storage-offload/contracts/storage-health.md`, `specs/049-postgres-storage-offload/contracts/supabase-storage.md`, `specs/049-postgres-storage-offload/contracts/migration-cli.md`, `specs/049-postgres-storage-offload/quickstart.md`, `specs/049-postgres-storage-offload/plan.md`, `specs/049-postgres-storage-offload/spec.md`) against implementation; update docs only where behavior diverged and confirm constitution gates still pass.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: T001–T002 have no dependencies; T002 can run in parallel with T001.
- **Foundational (Phase 2)**: T003–T009/T011 can start after setup; T010 depends on T009; T012 depends on T003–T007. Blocks all user-story implementation.
- **US1 (Phase 3)**: depends on foundational T003–T012; tests T013/T014 before or alongside T015–T017; T015–T017 touch different repo files (parallel).
- **US2 (Phase 4)**: depends on foundational (including T003–T010/T011 RPC/transaction/outbox); T018/T019 tests before/alongside T020–T025; T021–T024 touch different files (parallel) and depend on their atomic RPCs in T009/T010; T020 depends on T009/T010/T011 (RPC + transaction helper); T025 depends on `jev_hourly_inc` in T009/T010 and touches `src/lib/jevLogs.js` (serialize with T033).
- **US3 (Phase 5)**: depends on foundational; T026/T027 tests before/alongside T028–T033; T030–T032 touch separate repo files (parallel); T033 serializes with T025 in `src/lib/jevLogs.js`.
- **US4 (Phase 6)**: T034 tests before/alongside implementation; T035 → T036 → T043 sequential on `scripts/migrate-heavy-storage.mjs`; T037 parallel with T035/T036; T038 depends T010 + T037 and operator confirmation; T039 parallel with T035–T037 (separate migration file).
- **US5 (Phase 7)**: T040 tests; T041 → T042 → T043 (health integration; T043 also depends T035/T036); T044 parallel docs.
- **Polish (Phase 8)**: T045–T048 after implementation phases; T046/T048 can run parallel with T045/T047 where files/dependencies permit.

### Parallel Opportunities

- Phase 1: T001 and T002.
- Phase 2: T003, T004, T005, T006, T007, T009, T011 in parallel (T008 touches migration/index/schema; T012 after T003–T007; T010 after T009).
- US1: T013/T014 tests parallel; T015/T016/T017 repo implementations parallel.
- US2: T018/T019 tests parallel; T021/T022/T023/T024 parallel; T020 after T009/T010/T011; T025 sequential with T033.
- US3: T026/T027 tests parallel; T028/T029/T030/T031/T032 parallel; T033 after T025.
- US4: T037/T039 parallel with T035/T036; T034 tests before/parallel.
- US5: T040 tests; T041/T042 sequential; T044 parallel.
- Polish: T046/T048 parallel with T045/T047 where no shared files.

### Within Each User Story

- Tests first (or alongside implementation where TDD order is not strictly enforceable), then models/mapping/repos, then verification.
- Repo files with no shared path can run in parallel; files sharing `src/lib/jevLogs.js` (T025/T033) and `scripts/migrate-heavy-storage.mjs` (T035/T036/T043) must be sequential.
- No story implementation begins until Phase 2 foundational tasks are complete.

---

## Parallel Example: User Story 1

```text
# Tests (parallel):
T013 tests/unit/storage-offload-us1.test.js
T014 tests/unit/storage-offload-contracts-us1.test.js

# Repo implementations (parallel, different files):
T015 src/lib/db/repos/requestDetailsRepo.js
T016 src/lib/db/repos/comboTracesRepo.js
T017 src/lib/db/repos/modelAgentRunsRepo.js
```

## Parallel Example: User Story 2

```text
# Independent hourly repo implementations:
T021 src/lib/db/repos/tokenSaverRepo.js
T022 src/lib/db/repos/promptInstructionRepo.js
T023 src/lib/skillPickStats.js
T024 src/lib/db/repos/mcpCallRepo.js

# After foundational RPC/transaction tasks:
T020 src/lib/db/repos/usageRepo.js
```

## Parallel Example: User Story 3

```text
T028 src/lib/db/repos/agentWorkflowEventsRepo.js
T029 src/lib/db/repos/agentWorkflowsRepo.js
T030 src/lib/db/repos/agentRunsRepo.js
T031 src/lib/db/repos/agentInterventionsRepo.js
T032 src/lib/db/repos/delegationAlertsRepo.js
# T033 src/lib/jevLogs.js must wait for T025
```

---

## Implementation Strategy

### MVP First (User Story 1)

1. Complete Phase 1 setup + Phase 2 foundation (resolver/mappers/fallback/outbox + canonical Supabase schema/RPCs).
2. Implement US1 (requestDetails/modelAgentRuns/comboTraces) with bounded memory fallback and retention; verify canonical tables and SQLite non-growth.
3. Stop/extract MVP evidence: offload of ~1.1GB/three biggest tables, no chat failures.

### Incremental Delivery

1. MVP US1 → test canonical Supabase writes/reads/retention.
2. US2 (usage/accounting/hourly RPC/outbox) → verify exact accounting/idempotency before enabling on live traffic.
3. US3 (workflow/agent/raw JEV history) → verify definitions stay SQLite and history offload works.
4. US4 (migration + legacy repair + consolidation + cleanup/vacuum) → run dry-run/verify on current SQLite, backup before destructive cleanup, confirm `<500MB` target.
5. US5 (honest health + rollback docs) → live `/api/health` verification and rollback drill.
6. Polish: full targeted tests, eslint, baseline regression, live port-20128 smoke, evidence in `verification.md`.

### Notes

- Maintain backward-compatible repo exports while routing through resolver/mapping.
- `STORAGE_OFFLOAD_ENABLED=false` is the rollback switch for new offloaded entities; never disable agent memories config as part of rollback.
- Do not run migration `--cleanup`/`--vacuum` or Supabase duplicate-table drops without backups, verification, and explicit operator confirmation.
- Do not start a second server/port; live verification uses the existing port 20128 instance (same startup path if restart needed).
