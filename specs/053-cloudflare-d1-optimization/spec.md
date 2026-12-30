# Feature Specification: Cloudflare D1 Optimization & Optional Offload Backend

**Feature Branch**: `053-cloudflare-d1-optimization`

**Created**: 2026-12-30

**Status**: Draft

**Input**: User request: "scan codebase đi, xem có thể tối ưu được phần nào thông qua D1 không — dùng speckit lên spec cho phần này đi"

**Prerequisites**: Builds on `specs/049-postgres-storage-offload` (storage tiering + fail-open outbox/queue architecture) and complements `specs/052-supabase-free-tier-utilization` (keeping heavy raw payloads off remote SQL databases).

## Bối cảnh

Từ kết quả rà soát codebase `9router1`:

- **Cloud Worker (`cloud/`):**
  - `cloud/wrangler.toml` đã khai báo binding `DB` (Cloudflare D1, `database_name = "proxy-db"`) và `KV`.
  - `cloud/migrations/0001_init.sql` chỉ có **1 bảng** `machines(machineId, data, updatedAt)` lưu toàn bộ `providers`, `modelAliases`, `combos`, `apiKeys` trong một cột JSON duy nhất.
  - `updateMachineProvider()` trong `cloud/src/services/storage.js` phải **đọc toàn bộ JSON blob → parse → sửa 1 field → ghi đè cả blob**, gây tốn D1 read/write I/O và dễ phát sinh lost-update khi nhiều request refresh token/rate limit chạy song song.
  - `requestCache` trong `cloud/src/services/storage.js` là module-level `Map` (TTL 5s) chưa có eviction / size cap khi số lượng machine tăng.
  - `cloud/src/stubs/usageDb.js` đang là no-op hoàn toàn — request đi qua Worker không ghi lại bất kỳ số liệu usage tổng hợp nào.
- **App Next.js chính (`src/lib/db/`):**
  - Transactional tables (`settings`, `providers`, `keys`, `combos`, `users`, `mcpServers`, `providerNodes`, `tags`, `models`) chạy đồng bộ/latency thấp trên SQLite local (`getAdapterSync()`).
  - Heavy/offload entities đã được phân tầng rõ trong `src/lib/db/storage/entities.js`:
    - `TIER.POSTGRES_TIER1` (nhẹ, rollup/counter theo giờ/ngày): `usageDaily`, `lifetimeCounter`, `tokenSaverHourly`, `promptInstructionHourly`, `skillPickHourly`, `mcpCallHourly`, `jevHourly`, `jevBreakerEvents`, `comboTraces`, `delegationAlerts`, `agentWorkflowTriggerEvents`, `agentWorkflowRuns`, `agentRuns`, `agentRunInterventions`.
    - `TIER.SQLITE_LOCAL` (payload nặng, raw logs): `requestDetails`, `modelAgentRuns`, `jevLogs`, `usageHistory` (archive nén gzip qua `archiveWorker.js`).
  - `src/lib/db/storage/resolver.js` hiện ưu tiên `Postgres > Supabase REST > SQLite`, chưa hỗ trợ Cloudflare D1 làm backend offload tùy chọn.

## Mục tiêu

1. **Tối ưu ngay phần D1 đang chạy trong `cloud/`**: loại bỏ full-blob read-modify-write, giảm xung đột ghi song song, giới hạn bộ nhớ cache isolate, và thêm thống kê usage gộp theo giờ/ngày trên D1.
2. **Tùy chọn bổ sung D1 làm backend offload Tier 1** cho app chính (`src/lib/db/storage/`) qua HTTP REST API (hoặc Worker endpoint) theo cùng nguyên tắc local-first, fail-open qua `durable_sqlite_outbox` / `bounded_memory_queue`.
3. **Không** chuyển transactional tables local hoặc heavy raw logs sang D1.

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Tách `machine_providers` để cập nhật từng provider atomic trên D1 (Priority: P1)

Người vận hành Cloud Worker muốn mỗi provider connection của một machine được lưu thành 1 dòng riêng trên D1 thay vì nhồi chung vào blob `machines.data`, để khi refresh token hoặc cập nhật rate limit chỉ đọc/ghi đúng dòng cần thiết và không ghi đè mất cập nhật của provider khác.

**Why this priority**: Đây là điểm nghẽn trực tiếp nhất trên code D1 đang chạy, giá trị cao và ít rủi ro nhất; có thể ship độc lập mà không chạm vào app Next.js chính.

**Independent Test**: Chạy migration mới trên D1 local/remote (`wrangler d1 execute`); sync payload mẫu gồm 2+ provider; gọi cập nhật song song 2 provider khác nhau của cùng `machineId`; xác nhận cả 2 thay đổi đều được giữ nguyên và không đọc/ghi lại các field `combos`/`apiKeys`/`modelAliases`.

**Acceptance Scenarios**:

1. **Given** bảng `machine_providers(machineId, connectionId, data, updatedAt)` đã được migrate, **When** `updateMachineProvider(machineId, connectionId, updates, env)` được gọi, **Then** Worker chỉ `SELECT`/`UPDATE` đúng 1 dòng theo `(machineId, connectionId)` mà không ghi đè `machines.data`.
2. **Given** 2 request song song cập nhật 2 `connectionId` khác nhau của cùng `machineId`, **When** cả 2 hoàn tất, **Then** không xảy ra lost-update.
3. **Given** machine cũ vẫn còn provider trong cột JSON `machines.data` (chưa migrate data), **When** `GET /sync/:machineId` hoặc `handleChat` đọc dữ liệu, **Then** hệ thống fallback đọc tương thích ngược từ `machines.data` (dual-read) cho đến khi `POST /sync/:machineId` ghi lại theo cấu trúc mới.
4. **Given** cron `handleCleanup` chạy định kỳ, **When** xóa machine cũ hơn retention days, **Then** các dòng tương ứng trong `machine_providers` cũng được dọn sạch (không để orphan rows).

---

### User Story 2 - Ghi usage rollup theo giờ/ngày trên D1 cho Cloud Worker (Priority: P2)

Người vận hành Cloud Worker muốn xem tổng số request/token/lỗi đi qua Worker theo giờ hoặc ngày (không lưu raw prompt/response hay 1 dòng mỗi request), để theo dõi lưu lượng edge mà vẫn tiết kiệm quota write/storage của D1.

**Why this priority**: Hiện `cloud/src/stubs/usageDb.js` đang là no-op nên không có bất kỳ metric usage nào ở phía edge.

**Independent Test**: Gửi batch request giả lập qua `handleChat` (hoặc gọi trực tiếp hàm ghi usage rollup trên Worker); xác nhận D1 upsert cộng dồn vào cùng 1 bucket `(machineId, bucketHour, provider, model)` thay vì tạo nhiều dòng trùng, và lỗi D1 không làm fail request LLM.

**Acceptance Scenarios**:

1. **Given** bảng `usage_hourly` (và/hoặc `usage_daily`) đã tồn tại trên D1, **When** một request đi qua Worker kết thúc, **Then** Worker dùng `ctx.waitUntil(...)` để `UPSERT` cộng dồn `requests`, `errors`, `promptTokens`, `completionTokens` vào bucket tương ứng.
2. **Given** có 100 request cùng `(machineId, bucketHour, provider, model)`, **When** kiểm tra D1, **Then** chỉ có **1 dòng** cho bucket đó.
3. **Given** D1 tạm thời lỗi hoặc quá quota khi ghi usage, **When** request LLM đang chạy, **Then** response vẫn trả bình thường cho client (fail-open, chỉ log cảnh báo).
4. **Given** endpoint đọc usage (hoặc `/sync/:machineId/usage`) được gọi với xác thực hợp lệ, **When** truy vấn khoảng ngày, **Then** trả dữ liệu rollup gọn nhẹ theo bucket.

---

### User Story 3 - Cache eviction an toàn trong Cloud Worker isolate (Priority: P2)

Người vận hành muốn `requestCache` trong `cloud/src/services/storage.js` không bị phình bộ nhớ không giới hạn khi một isolate phục vụ nhiều `machineId`, đồng thời vẫn giữ cache hit tốt trong TTL 5 giây.

**Why this priority**: Nhỏ gọn, giảm rủi ro memory pressure ở edge, dễ test độc lập.

**Independent Test**: Nạp vượt ngưỡng `MAX_CACHE_ENTRIES` vào cache trong unit test; xác nhận các entry hết hạn/cũ nhất bị evict và kích thước `Map` không vượt ngưỡng cấu hình.

**Acceptance Scenarios**:

1. **Given** cache có số entry đạt `MAX_CACHE_ENTRIES` (mặc định 200), **When** thêm một `machineId` mới, **Then** entry hết hạn được xóa trước; nếu vẫn đầy thì evict entry cũ nhất (FIFO/LRU).
2. **Given** một entry đã quá `CACHE_TTL_MS` (5000ms), **When** `getMachineData` đọc lại, **Then** xóa entry cũ khỏi map và truy vấn lại D1.

---

### User Story 4 - Tùy chọn backend Cloudflare D1 cho Tier 1 offload trên app Next.js chính (Priority: P3)

Người vận hành self-hosted muốn có thể cấu hình `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, và `CLOUDFLARE_API_TOKEN` để offload các bảng nhẹ `TIER.POSTGRES_TIER1` (như `usageDaily`, `tokenSaverHourly`, `jevHourly`, `mcpCallHourly`, `skillPickHourly`, `comboTraces`, `delegationAlerts`) sang D1 mà không cần vận hành Postgres hoặc Supabase.

**Why this priority**: Tận dụng tốt kiến trúc `storage/` sẵn có, nhưng chỉ nên làm sau khi phần `cloud/` (P1) ổn định vì cần D1 HTTP REST client và kiểm soát rate limit/latency.

**Independent Test**: Chạy unit test với mock `fetch` cho D1 REST API; kiểm tra `resolveBackend(entity)` trả `"d1"` khi đủ env (và không có Postgres/Supabase hoặc được cấu hình ưu tiên); xác nhận khi API trả lỗi HTTP/timeout thì resolver backoff và fallback về SQLite + `durable_sqlite_outbox` / `bounded_memory_queue`.

**Acceptance Scenarios**:

1. **Given** `D1` đã cấu hình env hợp lệ và `STORAGE_OFFLOAD_ENABLED` không tắt, **When** `resolveBackend(entity)` chạy cho entity `TIER.POSTGRES_TIER1`, **Then** trả `"d1"` theo thứ tự ưu tiên cấu hình (mặc định: `postgres > supabase > d1 > sqlite`).
2. **Given** entity thuộc `TIER.SQLITE_LOCAL` (`requestDetails`, `modelAgentRuns`, `jevLogs`, `usageHistory`) hoặc transactional tables (`settings`, `providers`, `keys`, `combos`, `users`, ...), **When** `resolveBackend(entity)` hoặc `backendFor(entity)` chạy, **Then** vẫn luôn trả `"sqlite"` (trừ khi user chủ động opt-in env cho heavy offload).
3. **Given** D1 HTTP API trả 429/5xx hoặc timeout, **When** ghi entity Tier 1, **Then** fail-open, đánh dấu backoff trong `resolver.js`, và giữ dữ liệu trong `storage_outbox` / queue để retry sau.

---

### Edge Cases

- **D1 write contention / rate limit:** Nhiều request đồng thời cập nhật cùng provider hoặc cùng bucket usage → dùng `ON CONFLICT ... DO UPDATE` nguyên tử thay vì read-modify-write toàn blob.
- **Backward compatibility khi deploy Worker trước khi client sync lại:** Schema mới phải tương thích dữ liệu cũ trong `machines.data` (dual-read, không phá vỡ `/sync/:machineId` hiện có).
- **Secrets & auth:** App Next.js gọi D1 REST API chỉ dùng env server-side (`CLOUDFLARE_API_TOKEN`), không bao giờ expose token ra client hoặc log.
- **Heavy payload guard:** Tuyệt đối không ghi `requestDetails`/`modelAgentRuns`/`jevLogs` raw payload vào D1 để tránh vượt quota dung lượng/rows read-write.
- **Cleanup orphan rows:** Xóa machine phải xóa cả dòng trong `machine_providers` (và áp dụng retention cho `usage_hourly`).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: `cloud/migrations/` MUST bổ sung migration tạo bảng `machine_providers(machineId, connectionId, data, updatedAt)` với composite primary key `(machineId, connectionId)` và index phục vụ cleanup theo `updatedAt`.
- **FR-002**: `cloud/src/services/storage.js` MUST cập nhật `updateMachineProvider()` chỉ đọc/ghi đúng dòng của `(machineId, connectionId)` thay vì ghi đè toàn bộ `machines.data`.
- **FR-003**: `cloud/src/services/storage.js` và `cloud/src/handlers/sync.js` MUST hỗ trợ dual-read tương thích ngược với dữ liệu provider cũ nằm trong `machines.data` trong giai đoạn chuyển tiếp.
- **FR-004**: `cloud/src/handlers/cleanup.js` MUST dọn cả `machine_providers` (và `usage_hourly` quá hạn retention) khi chạy cron cleanup.
- **FR-005**: `cloud/src/services/storage.js` MUST giới hạn kích thước tối đa của `requestCache` và tự loại bỏ entry hết hạn.
- **FR-006**: `cloud/` SHOULD cung cấp bảng `usage_hourly` và ghi cộng dồn bất đồng bộ qua `ctx.waitUntil` với cơ chế fail-open (lỗi D1 không ảnh hưởng LLM response).
- **FR-007**: App Next.js chính (`src/lib/db/storage/`) MAY bổ sung adapter `d1Rest.js` cho các entity `TIER.POSTGRES_TIER1` qua Cloudflare D1 HTTP API, tích hợp vào `resolver.js` và `storageBackend.js` health telemetry.
- **FR-008**: Hệ thống MUST giữ nguyên transactional tables (`settings`, `providers`, `keys`, `combos`, `users`, `mcpServers`, `providerNodes`, `tags`, `models`) và default `TIER.SQLITE_LOCAL` tables trên SQLite local.
- **FR-009**: Mọi thao tác ghi từ app chính tới D1 MUST có backoff khi gặp lỗi cấu hình/kết nối/rate-limit và fallback về `durable_sqlite_outbox` hoặc `bounded_memory_queue`.

### Key Entities *(include if feature involves data)*

- **`machine_providers` (D1):** Đại diện cho từng provider connection của một machine trên Cloud Worker. Khóa chính `(machineId, connectionId)`, gồm `data` (JSON của 1 provider), `updatedAt`.
- **`usage_hourly` (D1):** Bản ghi tổng hợp usage theo giờ trên Cloud Worker. Khóa chính `(machineId, bucketHour, provider, model)`, gồm `requests`, `errors`, `promptTokens`, `completionTokens`, `updatedAt`.
- **D1 Offload Client (`src/lib/db/d1Rest.js` — P3):** Adapter HTTP gọi `POST /accounts/{account_id}/d1/database/{database_id}/query` cho các entity `TIER.POSTGRES_TIER1`, trả telemetry sức khỏe tương thích `getResolverHealth()`.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 0 trường hợp lost-update khi 2+ request cập nhật song song các `connectionId` khác nhau của cùng `machineId`.
- **SC-002**: Kích thước dữ liệu ghi trung bình mỗi lần `updateMachineProvider()` giảm ít nhất 70% so với việc ghi đè toàn bộ blob `machines.data` (với machine có ≥ 4 providers).
- **SC-003**: `requestCache` trong Cloud Worker không bao giờ vượt quá `MAX_CACHE_ENTRIES` cấu hình.
- **SC-004**: 100% lỗi D1 trong quá trình ghi usage hoặc offload Tier 1 không làm fail request proxy chính (fail-open).
- **SC-005**: Không có raw payload nặng (`requestDetails`, `modelAgentRuns`, `jevLogs`) bị ghi mặc định vào D1.

## Assumptions

- Phần `cloud/` Worker sẽ tiếp tục dùng binding `env.DB` (Cloudflare D1) hiện có trong `cloud/wrangler.toml`.
- Người dùng đã có tài khoản Cloudflare và D1 database (hoặc tạo mới qua `wrangler d1 create`).
- Việc lưu trữ/archive các file `.jsonl.gz` nặng nằm ngoài phạm vi D1 (đã được xử lý bởi `specs/052-supabase-free-tier-utilization`, hoặc có thể mở rộng sang Cloudflare R2 ở spec riêng sau này).
- Các entity `TIER.SQLITE_LOCAL` không được bật offload sang D1 theo mặc định.
