# Tasks: Cloudflare D1 Optimization & Optional Offload Backend

**Input**: Design documents from `/specs/053-cloudflare-d1-optimization/`

**Prerequisites**: [plan.md](file:///Users/thanhtu1/persona/9router1/specs/053-cloudflare-d1-optimization/plan.md), [spec.md](file:///Users/thanhtu1/persona/9router1/specs/053-cloudflare-d1-optimization/spec.md)

**Format**: `[ID] [P?] [Story] Description`

## Phase 1: Provisioning & Schema Foundation

**Purpose**: Chuẩn bị D1 database và migration SQL dùng chung cho US1 & US2.

- [x] T001 Create D1 database `proxy-db` on Cloudflare account `cfe28d4cd54f3fd22050f9d1c3b183a2` (via `wrangler d1 create proxy-db` or Cloudflare MCP) and update `database_id` in `cloud/wrangler.toml` (`a3761df7-3f65-4bf3-b7f1-d713c5e05c3b`).
- [x] T002 Create `cloud/migrations/0002_machine_providers_and_usage.sql` defining `machine_providers(machineId, connectionId, data, updatedAt)` with `PRIMARY KEY (machineId, connectionId)`, `idx_machine_providers_updatedAt`, and `usage_hourly(machineId, bucketHour, provider, model, requests, errors, promptTokens, completionTokens, updatedAt)` with composite primary key `(machineId, bucketHour, provider, model)` and `idx_usage_hourly_bucket`.

**Checkpoint**: Migration SQL sẵn sàng áp dụng lên D1 local/remote.

---

## Phase 2: User Story 1 - Atomic `machine_providers` on D1 (Priority: P1) 🎯 MVP

**Goal**: Tách provider connections khỏi JSON blob `machines.data` để cập nhật token/rate-limit atomic theo `(machineId, connectionId)`, hỗ trợ dual-read tương thích ngược và dọn orphan rows.

**Independent Test**: Unit test với mock D1 binding kiểm chứng cập nhật song song 2 provider khác nhau không mất dữ liệu, đọc được dữ liệu legacy trong `machines.data`, và cleanup xóa sạch cả `machine_providers`.

- [x] T003 [US1] Refactor `cloud/src/services/storage.js` to add `upsertMachineProviders`, `getMachineProvider`, and rewrite `updateMachineProvider(machineId, connectionId, updates, env)` to read/write only the target `(machineId, connectionId)` row instead of overwriting `machines.data`.
- [x] T004 [US1] Implement backward-compatible dual-read in `getMachineData()` (`cloud/src/services/storage.js`): merge rows from `machine_providers` with any legacy `providers` still stored inside `machines.data`.
- [x] T005 [US1] Update `cloud/src/handlers/sync.js` so `POST /sync/:machineId` writes metadata (`modelAliases`, `combos`, `apiKeys`) to `machines` and provider entries to `machine_providers`, and `DELETE /sync/:machineId` deletes from both tables.
- [x] T006 [US1] Update `cloud/src/handlers/chat.js` to use `updateMachineProvider()` (instead of full-blob `saveMachineData()`) when refreshing tokens or recording rate-limit state.
- [x] T007 [US1] Update `cloud/src/handlers/cleanup.js` to delete expired rows from both `machines` and `machine_providers` (avoid orphan rows).
- [x] T008 [P] [US1] Add unit tests in `tests/unit/cloud-storage-d1.test.js` covering atomic provider updates, concurrent updates without lost-update, dual-read legacy fallback, and orphan cleanup.

**Checkpoint**: US1 chạy độc lập và pass toàn bộ test.

---

## Phase 3: User Story 2 - Hourly Usage Rollup on D1 (Priority: P2)

**Goal**: Ghi thống kê usage tổng hợp theo giờ (`usage_hourly`) fail-open qua `ctx.waitUntil`, không ghi raw prompt/response.

**Independent Test**: Gửi nhiều request cùng `(machineId, bucketHour, provider, model)` và xác nhận D1 chỉ có 1 row được cộng dồn; khi D1 ném lỗi, response LLM vẫn thành công.

- [x] T009 [US2] Create `cloud/src/services/usage.js` with `recordUsageHourly(env, entry)` (atomic `ON CONFLICT ... DO UPDATE` increment, fail-open try/catch) and `getUsageHourly(env, machineId, { from, to })`.
- [x] T010 [US2] Hook `ctx?.waitUntil(recordUsageHourly(...))` in `cloud/src/handlers/chat.js` after request completion/error without blocking response streaming.
- [x] T011 [US2] Add `GET /sync/:machineId/usage` route in `cloud/src/index.js` and handler in `cloud/src/handlers/sync.js` returning compact hourly buckets.
- [x] T012 [US2] Extend `cloud/src/handlers/cleanup.js` to prune `usage_hourly` rows older than configured retention (default 30 days).
- [x] T013 [P] [US2] Add unit tests in `tests/unit/cloud-usage-hourly.test.js` covering upsert aggregation, fail-open error handling, and usage retention cleanup.

**Checkpoint**: US2 hoạt động độc lập, không ảnh hưởng latency/độ ổn định của proxy.

---

## Phase 4: User Story 3 - Bounded `requestCache` Eviction (Priority: P2)

**Goal**: Giới hạn kích thước `requestCache` trong `cloud/src/services/storage.js` và tự evict entry hết hạn/cũ nhất.

**Independent Test**: Nạp vượt `MAX_CACHE_ENTRIES` vào cache; kiểm tra kích thước `Map` luôn `<= MAX_CACHE_ENTRIES` và entry hết TTL bị xóa khi đọc.

- [x] T014 [US3] Add `MAX_CACHE_ENTRIES` (default `200`), expired-entry sweep, and FIFO/LRU eviction in `cloud/src/services/storage.js` (`getMachineData`, `saveMachineData`, `deleteMachineData`).
- [x] T015 [P] [US3] Extend `tests/unit/cloud-storage-d1.test.js` with cache TTL expiry and max-entry eviction assertions.

**Checkpoint**: Bộ nhớ cache isolate được kiểm soát an toàn.

---

## Phase 5: User Story 4 - Optional D1 Tier 1 Offload Backend for Main App (Priority: P3)

**Goal**: Cho phép app Next.js chính offload các entity nhẹ `TIER.POSTGRES_TIER1` sang Cloudflare D1 HTTP API theo ưu tiên `postgres > supabase > d1 > sqlite`, fail-open qua outbox/queue sẵn có.

**Independent Test**: Unit test với mock `fetch` kiểm chứng routing `resolveBackend()`, backoff khi HTTP 429/5xx, và giữ nguyên SQLite local cho transactional & `TIER.SQLITE_LOCAL` tables.

- [x] T016 [P] [US4] Create `src/lib/db/d1Rest.js` implementing `d1Enabled()`, `d1Query(sql, params)`, and `getD1Health()` using `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, and `CLOUDFLARE_API_TOKEN` with timeout handling.
- [x] T017 [US4] Create `src/lib/db/storage/d1Remote.js` mirroring `src/lib/db/storage/remote.js` with `markBackendSuccess` / `markBackendError` reporting for `"d1"`.
- [x] T018 [US4] Update `src/lib/db/storage/resolver.js` and `src/lib/db/storageBackend.js` to resolve `"d1"` after `"supabase"` for `TIER.POSTGRES_TIER1` only, and expose `d1` status in `health()`.
- [x] T019 [P] [US4] Document optional `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, and `CLOUDFLARE_API_TOKEN` vars in `.env.example`.
- [x] T020 [P] [US4] Add unit tests in `tests/unit/d1-offload-resolver.test.js` verifying priority order, transactional/heavy-local guard, backoff on 429/5xx, and fail-open fallback to SQLite.

**Checkpoint**: Toàn bộ spec 053 có thể triển khai từng phần độc lập theo độ ưu tiên P1 → P2 → P3.
