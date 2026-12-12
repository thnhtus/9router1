# Feature Specification: Giảm tải SQLite bằng cách offload dữ liệu nặng sang Postgres Supabase (Hybrid Storage)

**Feature Branch**: `027-hybrid-storage-offload`

**Created**: 2026-12-12

**Status**: Draft

**Input**: User description: "lên plan chi tiết cho phần này đi — giảm tải SQLite bằng cách xài chung SQLite + Postgres Supabase"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Offload dữ liệu append-only nặng sang Supabase Postgres (Priority: P1)

Người vận hành 9router1 muốn giảm tải SQLite (file local) bằng cách chuyển các bảng dữ liệu lớn/append-only (logs, metrics, memories, telemetry) sang Supabase Postgres, trong khi SQLite vẫn giữ config/transactional data. Khi Supabase không khả dụng, hệ thống tự fallback về SQLite (fail-open) để không gián đoạn dịch vụ.

**Why this priority**: SQLite là nút thắt cổ chai khi traffic lớn (write contention, file lock, size growth). Offload bảng nặng là cách giảm tải hiệu quả nhất mà không thay đổi logic nghiệp vụ.

**Independent Test**: Bật `DATABASE_URL`/`JEV_SUPABASE_URL`, sinh tải lớn (N request), xác nhận SQLite size không tăng tương ứng với log/metrics, và dữ liệu xuất hiện trên Postgres/Supabase. Tắt Supabase → app vẫn chạy, dữ liệu về SQLite.

**Acceptance Scenarios**:

1. **Given** env `JEV_SUPABASE_URL` + secret key được set, **When** có N request được xử lý, **Then** `jevHourly`/`jevBreakerEvents` được push lên Supabase, và SQLite `jevLogs` không vượt `MAX_ROWS` (1000) do prune.
2. **Given** Supabase/Postgres không reachable, **When** request được xử lý, **Then** dữ liệu được ghi vào SQLite (fallback), không có lỗi trả về client, và log cảnh báo `[JEV] supabase push failed`.
3. **Given** heavy table (mcpCalls, usage) được offload, **When** query lịch sử qua API, **Then** kết quả trả về từ Postgres nếu khả dụng, fallback SQLite nếu không.

### User Story 2 - Giữ nguyên transactional data trên SQLite (Priority: P1)

Config, provider, keys, combos, users, mcpServers, settings phải luôn nằm trên SQLite (local, transactional, low-latency). Không offload các bảng này sang Postgres để tránh mất consistency và tăng latency.

**Why this priority**: Đây là ràng buộc an toàn — transactional data cần ACID và latency thấp; offload sẽ làm hỏng UX và tăng rủi ro.

**Independent Test**: Kiểm tra danh sách bảng offload không bao gồm settings/providers/keys/combos/users/mcpServers; các thao tác CRUD config vẫn đi qua SQLite.

**Acceptance Scenarios**:

1. **Given** một thao tác update provider/settings, **When** thực thi, **Then** write đi vào SQLite, không có network call tới Postgres/Supabase.
2. **Given** heavy table offload được bật, **When** kiểm tra schema SQLite, **Then** các bảng config vẫn tồn tại và hoạt động như trước.

### User Story 3 - Quan sát & kiểm soát offload (Priority: P2)

Người vận hành có thể xem trạng thái offload (bảng nào đang dùng Postgres/Supabase, bảng nào SQLite, health, latency) qua dashboard/health endpoint, và có thể bật/tắt từng bảng offload qua config/env mà không restart.

**Why this priority**: Cần visibility để debug và điều chỉnh; tránh "black box".

**Independent Test**: Gọi health endpoint → trả về per-table storage backend + health. Tắt env → bảng fallback SQLite ngay.

**Acceptance Scenarios**:

1. **Given** dashboard/health endpoint, **When** truy vấn, **Then** hiển thị backend (sqlite/postgres/supabase) + health + latency cho từng heavy table.
2. **Given** env offload bị tắt, **When** request được xử lý, **Then** toàn bộ write đi SQLite, không có network call.

### Edge Cases

- Supabase/Postgres tạm thời down giữa chừng write → fallback SQLite, không mất dữ liệu (best-effort).
- SQLite file bị lock (concurrent writes) → retry/backoff, không crash.
- Dữ liệu đã push lên Supabase nhưng local SQLite chưa prune → idempotent push (upsert on conflict), không duplicate.
- Schema mismatch giữa SQLite và Postgres → migration script phải chạy trước khi bật offload.
- Nhiều instance cùng push → dùng `instance_id` + upsert để tránh conflict.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Hệ thống PHẢI giữ SQLite làm primary store cho tất cả transactional data (settings, providers, keys, combos, users, mcpServers, providers nodes).
- **FR-002**: Hệ thống PHẢI offload các bảng heavy/append-only (jevLogs, jevHourly, jevBreakerEvents, agentMemories, mcpCalls, usage/requestLogs, codeModeRuns) sang Postgres (DATABASE_URL) nếu khả dụng, fallback Supabase REST (JEV_SUPABASE_URL) nếu không, fallback SQLite cuối cùng.
- **FR-003**: Mỗi heavy repo PHẢI tuân theo pattern `try postgres → try supabase → sqlite fallback`, fail-open (không throw ra client).
- **FR-004**: Hệ thống PHẢI cung cấp health/status endpoint hiển thị per-table backend + health + latency.
- **FR-005**: Hệ thống PHẢI hỗ trợ bật/tắt offload per-table qua env/config mà không cần restart (hot-reload env hoặc settings).
- **FR-006**: Migration script PHẢI tạo schema tương ứng trên Postgres/Supabase trước khi bật offload (idempotent, `CREATE TABLE IF NOT EXISTS`).
- **FR-007**: Push lên Supabase PHẢI idempotent (upsert on conflict) để tránh duplicate khi retry.
- **FR-008**: Dữ liệu raw (prompts/responses) KHÔNG ĐƯỢC push lên Supabase — chỉ aggregated counters/metadata (đã có trong jevLogs).
- **FR-009**: Hệ thống PHẢI log cảnh báo khi fallback xảy ra, nhưng không spam (rate-limit log).

### Key Entities

- **StorageBackend**: abstraction cho sqlite/postgres/supabase với health + latency.
- **HeavyTable**: bảng append-only được offload (jevLogs, agentMemories, mcpCalls, usage, codeModeRuns).
- **TransactionalTable**: bảng config giữ trên SQLite (settings, providers, keys, combos, users, mcpServers).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Sau khi bật offload, SQLite file size tăng < 20% so với baseline khi chạy 10k request (so với 100%+ nếu không offload).
- **SC-002**: Khi Supabase/Postgres down, 100% request vẫn thành công (fallback SQLite), không có lỗi client-facing.
- **SC-003**: Health endpoint trả về per-table backend status trong < 500ms.
- **SC-004**: Không có duplicate data trên Supabase sau 1000 retry (idempotent upsert).
- **SC-005**: Latency p95 của request không tăng > 5% so với baseline (offload là async/best-effort).

## Assumptions

- Supabase Postgres/REST endpoint khả dụng và có secret key hợp lệ (đã verify JEV_SUPABASE_URL hoạt động).
- SQLite vẫn là source of truth cho config/transactional data.
- Offload là best-effort, fail-open: không block request nếu storage backend fail.
- Schema trên Supabase đã được tạo (hoặc migration sẽ tạo).
- Chỉ offload bảng heavy/append-only; config tables giữ trên SQLite.
- Người vận hành có thể set env `DATABASE_URL` (Postgres) hoặc `JEV_SUPABASE_URL` (Supabase REST) hoặc cả hai (ưu tiên Postgres).
