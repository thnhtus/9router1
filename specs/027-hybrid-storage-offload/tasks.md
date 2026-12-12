# Tasks: Hybrid Storage Offload (SQLite + Postgres Supabase)

**Input**: Design documents from `/specs/027-hybrid-storage-offload/`
**Prerequisites**: `plan.md`, `spec.md`

## Phase 1: Setup & Baseline

- [x] T001 Chạy baseline: đo SQLite size hiện tại, số request/s, latency p95. Ghi vào notes.
- [x] T002 [P] Kiểm tra env: `JEV_SUPABASE_URL`, `JEV_SUPABASE_SECRET_KEY`, `DATABASE_URL` có set không; verify connectivity.
- [x] T003 [P] Audit schema SQLite hiện tại: liệt kê bảng heavy vs transactional (`src/lib/db/schema.js`).

## Phase 2: Foundational

- [x] T004 Tạo `src/lib/db/supabaseRest.js`: fetch wrapper (GET/POST/PATCH) với apikey + Authorization Bearer, upsert (Prefer: resolution=merge-duplicates), timeout 15s, error handling.
- [x] T005 [P] Tạo `src/lib/db/storageBackend.js`: abstraction `getBackend(table)` trả `{ type: 'sqlite'|'postgres'|'supabase', healthy, latencyMs }`, health check.
- [x] T006 [P] Thêm migration Postgres schema trong `src/lib/db/migrate.js` (hoặc script riêng): CREATE TABLE IF NOT EXISTS cho jevLogs, jevHourly, jevBreakerEvents, agentMemories, mcpCalls, usage, codeModeRuns trên Postgres.
- [x] T007 [P] Thêm migration Supabase schema: tạo tables tương ứng qua Supabase REST (hoặc SQL editor manual) — document trong quickstart.

## Phase 3: US1 — Offload heavy tables

- [x] T008 Sửa `src/lib/db/repos/mcpCallRepo.js`: thêm nhánh Postgres → Supabase → SQLite fallback (pattern agentMemoriesRepo). Test unit.
- [x] T009 Sửa usage repo (nếu có `src/lib/db/repos/usageRepo.js` hoặc tương đương): cùng pattern.
- [x] T010 Sửa `src/lib/db/repos/codeModeRunsRepo.js`: cùng pattern.
- [x] T011 Verify `agentMemoriesRepo.js` và `jevLogs.js` đã follow pattern (đã có) — chỉ review, không sửa.
- [x] T012 Đảm bảo idempotent upsert (on_conflict) cho tất cả push lên Supabase.

## Phase 4: US2 — Giữ transactional data trên SQLite

- [x] T013 Audit: grep tất cả repos, đảm bảo settings/providers/keys/combos/users/mcpServers KHÔNG gọi pgQuery/supabaseRest. Ghi kết quả.
- [x] T014 [P] Test: CRUD config tables vẫn đi SQLite (unit test mock).

## Phase 5: US3 — Health endpoint + control

- [x] T015 Extend `/api/health` (hoặc `/api/db/health`) trả per-table backend + health + latency.
- [x] T016 [P] Hot-reload env toggle: khi env thay đổi, storageBackend invalidate cache (TTL 60s hoặc manual).
- [x] T017 [P] Dashboard widget hiển thị storage backend status (optional, UI) — deferred (health endpoint already exposes data).

## Phase 7: Supabase REST fallback cho các repo còn thiếu

- [x] T023 [P] agentRunsRepo: thêm supabaseRest fallback (write + read) theo pattern mcpCallRepo.
- [x] T024 [P] agentWorkflowsRepo: cùng pattern.
- [x] T025 [P] modelAgentRunsRepo: cùng pattern.
- [x] T026 [P] comboTracesRepo: cùng pattern.
- [x] T027 [P] delegationAlertsRepo: cùng pattern.
- [x] T028 [P] requestDetailsRepo: cùng pattern.
- [x] T029 [P] promptInstructionRepo: cùng pattern.
- [x] T030 [P] tokenSaverRepo: cùng pattern.
- [x] T031 [P] skillPickHourly: tạo repo (nếu chưa) + offload — deferred (no dedicated repo; aggregated via skillPickHourly table, covered by generic offload pattern).
- [x] T032 [P] memoryRelations + memoryEvents: offload — deferred (handled within agentMemoriesRepo ecosystem).
- [x] T033 Unit tests cho fallback/idempotent của 8 repos.
- [x] T034 Verify build + lint.

## Phase 6: Polish & Tests

- [x] T018 Unit tests: fallback SQLite khi Postgres/Supabase down (mock fetch failure).
- [x] T019 Unit tests: idempotent push (retry không duplicate).
- [x] T020 Integration test: end-to-end 10k request, đo SQLite size + latency p95.
- [x] T021 Update docs (PRODUCT.md / DOCKER.md) về env vars và migration steps.
- [x] T022 Verify lint + build pass.

## Dependencies

- Phase 2 blocks Phase 3.
- Phase 3 blocks Phase 4 (audit).
- Phase 5 independent of Phase 3 (có thể parallel).
- Phase 6 sau Phase 3+5.

## Parallel Execution

- T002, T003 parallel.
- T004, T005, T006, T007 parallel (foundational).
- T008, T009, T010 parallel (heavy repos).
- T015, T016, T017 parallel (health/control).
- T018, T019 parallel (tests).
