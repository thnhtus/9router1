# Feature Specification: Utilize Supabase Free Tier (Storage + Edge Functions)

**Feature Branch**: `052-supabase-free-tier-utilization`

**Created**: 2026-12-30

**Status**: Draft

**Prerequisites**: Builds on `specs/049-postgres-storage-offload` (revised 2026-12-30), which brought Supabase DB from **631 MB → 72 MB** by keeping heavy payloads on local SQLite.

## Bối cảnh

Theo snapshot Supabase Free Plan ngày `2026-12-30`:

- **Database Size**: `0.094 / 0.5 GB (19%)` — đã an toàn sau spec 049.
- **Storage Size**: `0 / 1 GB (0%)` — **hoàn toàn chưa dùng**, tách riêng khỏi quota `0.5 GB` DB.
- **Edge Function Invocations**: `0 / 500,000 (0%)` — **hoàn toàn chưa dùng**.
- **Realtime**: `0 / 200 conn`, `0 / 2,000,000 msg` — chưa dùng (đánh giá tùy chọn).
- **Egress / Cached Egress**: `0.06 / 5 GB (1%)` / `0 / 5 GB`.
- **Log Query**: `52.977 / 100 GB (53%)` — **cao nhất**, không được tăng thêm.
- **Log Ingestion**: `0.031 / 1 GB (3%)` — không đẩy thêm raw log.
- **MAU / Third-Party Users**: `0 / 50,000` — không đổi (app self-hosted dùng auth nội bộ password/OIDC/SAML).

Trong codebase hiện tại:
- `src/lib/db/repos/responseCacheRepo.js` **đã có sẵn pattern `gzipSync`/`gunzipSync`** từ `node:zlib`.
- `requestDetails` (~1.29 GB JSON thô), `modelAgentRuns` (~488 MB), `jevLogs` (~18.6 MB) đang nằm trên local SQLite; khi nén gzip thường giảm **80–90%** (`1.29 GB → ~130–200 MB`).
- `src/app/api/settings/database/route.js` có `exportDb()` / `importDb()` nhưng chưa có offsite backup tự động.
- Bảng Tier 1 trên Supabase (`agent_workflow_trigger_events` đang 30.045 rows / ~50 MB, `delegation_alerts`, `combo_traces`) hiện chưa có scheduled cleanup chạy phía server.
- Project Supabase Free sẽ **bị pause sau 7 ngày không hoạt động**.

## Mục tiêu

Tận dụng có chọn lọc các quota miễn phí **đang ở mức 0%** và mang lại giá trị vận hành cao nhất — **`Storage Size (1 GB)`** và **`Edge Functions (500k)`** — mà **không** làm tăng `Database Size`, **không** vượt `Egress (5 GB)`, **không** làm tăng `Log Query`, và **giữ nguyên nguyên tắc local-first fail-open**.

---

## User Scenarios & Testing

### User Story 1 - Archive nén gzip payload nặng lên Supabase Storage `1 GB` (Priority: P1)

Người vận hành muốn archive các bản ghi cũ của `requestDetails`, `modelAgentRuns`, `jevLogs` (dưới dạng file `.jsonl.gz` nén gzip) lên Supabase Storage bucket riêng (không tốn quota `0.5 GB` DB), để có thể dọn local SQLite mà vẫn giữ được lịch sử tra cứu on-demand khi cần debug.

**Independent Test**: Tạo batch mẫu trên temp SQLite; chạy archive helper; xác nhận file `.jsonl.gz` được upload đúng path trên Supabase Storage (mocked hoặc live bucket), manifest ghi metadata kích thước gốc/sau nén, tải về giải nén khớp 100%, và khi upload lỗi thì local SQLite **không bị xóa**.

**Acceptance Scenarios**:
1. **Given** `requestDetails` có các bản ghi cũ hơn ngưỡng archive (mặc định 7 ngày hoặc vượt `observabilityMaxRecords`), **When** archive job chạy, **Then** tạo file `.jsonl.gz`, upload lên bucket private `archives`, kiểm tra SHA-256/size thành công trước khi xóa local.
2. **Given** người vận hành cần xem lại payload đã archive, **When** gọi API/CLI đọc theo archive key, **Then** tải file on-demand, giải nén bằng `gunzipSync`, trả JSON gốc; không quét toàn bộ bucket.
3. **Given** upload thất bại (network/4xx/5xx/hết quota), **When** archive chạy, **Then** request chính không bị ảnh hưởng (fail-open), dữ liệu SQLite được giữ nguyên, và lỗi được ghi nhận rõ trong health/status.
4. **Given** dung lượng bucket `archives` vượt soft cap cấu hình (mặc định `700 MB` / hard cap `850 MB`), **When** job chạy, **Then** tự động xóa các file archive cũ nhất (FIFO) hoặc dừng upload và cảnh báo.

### User Story 2 - Backup cấu hình/DB định kỳ lên Supabase Storage (Priority: P1)

Người vận hành muốn bản export nhỏ gọn (nén gzip) từ `exportDb()` (chỉ cấu hình/transactional nhỏ, **không** kèm raw payload nặng, tùy chọn mã hóa trước khi upload) được lưu tự động lên Supabase Storage bucket `backups`, giữ N bản gần nhất (mặc định 7 bản).

**Independent Test**: Chạy backup CLI/job với temp DB; kiểm tra file `.json.gz` (hoặc `.enc` khi bật encryption key) nhỏ, tải về giải nén khớp `exportDb()`, giữ đúng tối đa N bản mới nhất.

**Acceptance Scenarios**:
1. **Given** `SUPABASE_BACKUP_ENABLED=true` (và tùy chọn `SUPABASE_BACKUP_ENC_KEY`), **When** backup chạy, **Then** file backup nén gzip (và mã hóa AES-256-GCM nếu có key) được lưu vào `backups/YYYY-MM-DD/*.gz(.enc)` và giữ tối đa `N` bản mới nhất.
2. **Given** chưa cấu hình `SUPABASE_BACKUP_ENC_KEY`, **When** backup chứa dữ liệu nhạy cảm (`providerConnections`, `apiKeys`, `settings`), **Then** hệ thống **mặc định bỏ qua các field secret** hoặc yêu cầu xác nhận rõ ràng trước khi upload plaintext.

### User Story 3 - Edge Function dọn retention Tier 1 & keep-alive (Priority: P2)

Người vận hành muốn một Supabase Edge Function chạy định kỳ (hoặc gọi qua cron/webhook có auth secret) để:
1. Dọn dữ liệu hết hạn trên các bảng Tier 1 (`agent_workflow_trigger_events` > 14 ngày, `delegation_alerts` > 14 ngày, `agent_workflow_runs` > 14 ngày / 500 rows, `combo_traces` > 100 rows).
2. Giữ project Free **không bị pause sau 7 ngày** ít hoạt động.
3. Ghi lại kết quả gọn nhẹ (số row đã xóa, `pg_database_size` hiện tại) để đối chiếu quota.

**Independent Test**: Deploy hoặc invoke Edge Function với secret header hợp lệ; kiểm tra từ chối 401 khi thiếu secret; xác nhận row quá hạn bị xóa đúng ngưỡng và DB size được báo về chính xác.

**Acceptance Scenarios**:
1. **Given** gọi Edge Function không có `x-cron-secret`, **When** invoke, **Then** trả `401 Unauthorized` và không xóa dữ liệu.
2. **Given** `agent_workflow_trigger_events` có row > 14 ngày, **When** Edge Function chạy, **Then** chỉ xóa row quá hạn, giữ nguyên row trong ngưỡng, trả JSON summary `{ deleted, dbSizeBytes }`.
3. **Given** project chạy ít traffic trong 7 ngày, **When** cron ping Edge Function 1 lần/ngày, **Then** project duy trì trạng thái active và chỉ dùng ~30–60 invocations/tháng (< 0.02% của 500,000).

### User Story 4 - Alert forwarder qua Edge Function (Priority: P3)

Người vận hành muốn tùy chọn forward cảnh báo quan trọng từ `jev_breaker_events` (`kind IN ('open','drop')`) và `delegation_alerts` (`severity = 'high'/'critical'`) sang webhook bên ngoài (Slack/Discord/Telegram/custom HTTP) thông qua Edge Function mà không chặn hot path local.

**Independent Test**: Gửi event mẫu tới Edge Function; xác nhận retry/timeout an toàn, dedupe theo event id, và không log secret webhook URL.

---

## Ngoài phạm vi (Out of Scope)

- **Không** chuyển dashboard auth sang Supabase Auth (`MAU 50k`) — app self-hosted tiếp tục dùng auth password/OIDC/SAML nội bộ.
- **Không** đẩy raw `requestDetails`/`jevLogs` vào `Log Ingestion` (`1 GB`) — tránh làm `Log Query` (`53%`) chạm trần `100 GB`.
- **Không** thay thế local SSE (`usage/stream`, `model-agents/stream`) bằng Supabase Realtime — Realtime chỉ giữ là tùy chọn tương lai cho multi-device alert sync.
- **Không** xử lý `~/.9router-dev/db/memory.sqlite` (2.8 GB LangGraph checkpoints) trong spec này (tách spec riêng).

## Requirements

- **FR-001**: Module `supabaseStorage.js` MUST dùng Supabase Storage REST API (`/storage/v1/object/...`) với secret key sẵn có, không thêm SDK nặng hay hạ tầng mới.
- **FR-002**: Tất cả archive/backup MUST nén gzip (`node:zlib`) trước khi upload; mọi thao tác upload/download MUST fail-open và không chặn request chat/API.
- **FR-003**: Trước khi xóa dữ liệu local sau khi archive, hệ thống MUST xác minh upload thành công (HTTP 2xx + khớp byte size/SHA-256).
- **FR-004**: Bucket `archives` và `backups` MUST là **private**; URL không được public.
- **FR-005**: Hệ thống MUST có quota guard cấu hình được cho Storage (`STORAGE_ARCHIVE_SOFT_MB=700`, `STORAGE_ARCHIVE_HARD_MB=850`) và `backups` (giữ `N=7` bản gần nhất) để không vượt `1 GB`.
- **FR-006**: Backup tự động có chứa secret/credential MUST mã hóa AES-256-GCM (khi có `SUPABASE_BACKUP_ENC_KEY`) hoặc redact rõ các field nhạy cảm (`providerConnections` tokens/keys, `apiKeys.key`, `settings.password`, `settings.oidcClientSecret`, `settings.mitmSudoEncrypted`) và gắn cờ `redacted: true` (chặn `importDb()` tự động với file đã redact để tránh mất credential).
- **FR-007**: Dọn retention Tier 1 MUST chạy idempotent qua RPC `public.cleanup_tier1_retention(...)` (ưu tiên `pg_cron` gọi trực tiếp trong Postgres; Edge Function `maintenance-cleanup` dùng cho HTTP keep-alive/trigger có xác thực `CRON_SECRET` header) và không gọi Log Query API.
- **FR-008**: `/api/health` MUST mở rộng báo cáo ngắn gọn trạng thái archive/backup gần nhất (last run, bytes used, last error), không rò rỉ secret.
- **FR-009**: Mọi tính năng mới MUST có flag tắt nhanh (`SUPABASE_ARCHIVE_ENABLED=false`, `SUPABASE_BACKUP_ENABLED=false`, `ARCHIVE_AFTER_DAYS=7`, `ARCHIVE_MAX_FILE_MB=25`).

## Success Criteria

- **SC-001**: `requestDetails` / `modelAgentRuns` / `jevLogs` cũ khi archive nén gzip đạt tỷ lệ nén **≥ 75%** và nằm gọn trong bucket `archives` (`< 700 MB` soft cap) với **0 byte** phát sinh thêm trên Postgres `0.5 GB`.
- **SC-002**: Tải lại và giải nén bất kỳ archive nào khớp **100%** checksum SHA-256 và số dòng đã ghi nhận.
- **SC-003**: `backups` tự động chạy ổn định, giữ tối đa 7 bản mới nhất, khôi phục thử thành công trên temp DB.
- **SC-004**: Edge Function cleanup giữ **`Database Size` < 100 MB** (`< 20%` của 500 MB) và tổng invocations **< 5,000/tháng** (`< 1%` của 500,000).
- **SC-005**: `Egress` duy trì **< 1 GB/tháng** (`< 20%` của 5 GB) và **`Log Query` không tăng** so với baseline `52.977 GB`.
- **SC-006**: Khi Storage/Edge Function lỗi hoặc mất mạng, **100%** request chat/API chính vẫn thành công bình thường.
