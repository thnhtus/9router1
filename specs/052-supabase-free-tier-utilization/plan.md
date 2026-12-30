# Implementation Plan: Utilize Supabase Free Tier (Storage + Edge Functions)

**Branch**: `052-supabase-free-tier-utilization` | **Date**: 2026-12-30 | **Spec**: `specs/052-supabase-free-tier-utilization/spec.md`

## Summary

Tận dụng 2 quota miễn phí đang **0%** trên Supabase Free (`Storage Size: 1 GB`, `Edge Functions: 500,000 invocations`) bằng kiến trúc tối giản, **không thêm hạ tầng/SDK mới**:
1. **Supabase Storage REST client** (`src/lib/db/storage/supabaseStorage.js`) dùng `fetch` + `node:zlib` (theo đúng pattern `gzipSync`/`gunzipSync` có sẵn ở `src/lib/db/repos/responseCacheRepo.js`).
2. **Archive job** (`src/lib/db/storage/archiveWorker.js`) nén `.jsonl.gz` cho dữ liệu cũ của `requestDetails`, `modelAgentRuns`, `jevLogs`, upload vào private bucket `archives`, xác minh size/checksum rồi mới prune SQLite.
3. **Backup job** (`src/lib/db/storage/backupWorker.js`) nén `exportDb()` (redact secret hoặc mã hóa AES-256-GCM nếu có key), upload vào private bucket `backups`, giữ tối đa `7` bản.
4. **Edge Function `maintenance-cleanup`** (`supabase/functions/maintenance-cleanup/index.ts`) chạy định kỳ bằng secret header để dọn bảng Tier 1 (`agent_workflow_trigger_events`, `delegation_alerts`, `agent_workflow_runs`, `combo_traces`) + keep-alive tránh pause 7 ngày.
5. **Edge Function `alert-forwarder`** (tùy chọn P3) nhận webhook nội bộ cho `jev_breaker_events`/`delegation_alerts` nghiêm trọng.

---

## Quota Budget Plan (Supabase Free)

| Quota | Hạn mức | Hiện tại (2026-12-30) | Mục tiêu sau 052 |
|---|---:|---:|---:|
| **Database Size** | `500 MB` | `~72–94 MB` (14–19%) | **`< 100 MB`** (< 20%) |
| **Storage Size** | `1,024 MB` | `0 MB` | **`< 700 MB` soft / `850 MB` hard** (`archives` ≤ 600 MB, `backups` ≤ 100 MB) |
| **Egress** | `5 GB / mo` | `0.06 GB` (1%) | **`< 1 GB / mo`** (on-demand download only) |
| **Edge Functions** | `500,000 / mo` | `0` | **`< 5,000 / mo`** (~1% — cron 1–2 lần/ngày + alerts) |
| **Realtime** | `200 conn / 2M msg` | `0` | `0` (giữ tùy chọn tương lai) |
| **Log Ingestion / Query** | `1 GB / 100 GB` | `0.031 GB / 52.977 GB` | Không tăng thêm |

---

## Constitution Check

- **I. Provider-Agnostic Engine**: PASS — Không chạm `open-sse/` hay translators; code nằm trong `src/lib/db/storage/**`, `scripts/**`, `supabase/functions/**`, và `src/app/api/health/**`.
- **II. Format Fidelity**: PASS — Không đổi định dạng provider request/response.
- **III. Fail-Open, Degrade Gracefully**: PASS — Upload archive/backup/alert đều bất đồng bộ và fail-open; upload lỗi **tuyệt đối không** xóa dữ liệu SQLite local.
- **IV. Config-Driven**: PASS — Bật/tắt bằng env (`SUPABASE_ARCHIVE_ENABLED`, `SUPABASE_BACKUP_ENABLED`, `SUPABASE_BACKUP_ENC_KEY`, `STORAGE_ARCHIVE_SOFT_MB`, `STORAGE_ARCHIVE_HARD_MB`, `CRON_SECRET`).
- **V. Evidence-Verified Change**: PASS — Unit test với mocked `fetch` + temp SQLite, eslint, verify SHA-256 round-trip, và live smoke test trên port `20128`.

---

## Project Structure

```text
src/lib/db/storage/
├── supabaseStorage.js       # Minimal REST client for /storage/v1/object (upload/download/list/remove)
├── archiveWorker.js         # Export old Tier 2 rows -> .jsonl.gz -> verify -> prune local + FIFO quota guard
├── backupWorker.js          # exportDb() -> redact/AES-256-GCM -> .json.gz(.enc) -> keep latest N
└── archiveManifest.js       # Read/write local SQLite _meta / archive_manifest records for on-demand lookup

scripts/
└── archive-to-supabase-storage.mjs  # CLI dry-run / archive / list / restore / backup

supabase/functions/
├── maintenance-cleanup/
│   └── index.ts             # Scheduled Tier 1 retention cleanup + keep-alive (CRON_SECRET protected)
└── alert-forwarder/         # Optional P3 webhook forwarder
    └── index.ts

src/app/api/settings/storage-archive/
└── route.js                 # On-demand list/restore archive API (protected by dashboard auth)

tests/unit/
├── supabase-storage-client.test.js
├── supabase-archive-worker.test.js
└── supabase-backup-worker.test.js
```

---

## Implementation Phases

### Phase 1: Foundation & Storage Client (P1)
- Tạo 2 private bucket trên Supabase Storage: `archives` và `backups` (qua Dashboard hoặc SQL/REST migration).
- Implement `src/lib/db/storage/supabaseStorage.js` (upload, download, list, remove, HEAD metadata) **tái sử dụng `supabaseEnabled()`, `baseUrl()`, `headers()` từ `src/lib/db/supabaseRest.js`** (override `Content-Type: application/gzip` và nâng timeout upload lên `60–120s`).
- Implement SQLite migration **`src/lib/db/migrations/023-storage-archives.js`** (sau `022-combo-trace-repair-v2.js`) và `src/lib/db/storage/archiveManifest.js` để track `{ bucket, path, entity, rowCount, minTs, maxTs, rawBytes, gzBytes, sha256, encrypted, redacted, localPruned, createdAt }`.

### Phase 2: Gzip Archive Worker & On-Demand Restore (P1)
- Implement `src/lib/db/storage/archiveWorker.js`:
  - Hỗ trợ `requestDetails`, `modelAgentRuns` (chỉ run đã kết thúc), `jevLogs` với ngưỡng mặc định `ARCHIVE_AFTER_DAYS=7`.
  - Tạo file `.jsonl.gz` bằng `node:zlib` `gzipSync`, **chia batch ≤ `ARCHIVE_MAX_FILE_MB` (`25 MB`, dưới trần `50 MB`/file của Supabase Free)**, tính `sha256`.
  - Kiểm tra soft/hard quota trước khi upload (FIFO prune file cũ nhất nếu vượt `softMb`).
  - Upload → xác nhận HTTP 2xx + verify size/checksum → `DELETE` SQLite → cập nhật `local_pruned = 1` (chống archive trùng khi crash giữa chừng).
- Implement CLI `scripts/archive-to-supabase-storage.mjs` (`--dry-run`, `--entity`, `--archive`, `--list`, `--restore`, `--backup`).
- Thêm route `src/app/api/settings/storage-archive/route.js` (auth nội bộ) để list/tải on-demand.

### Phase 3: Encrypted/Redacted DB Backup Worker (P1)
- Implement `src/lib/db/storage/backupWorker.js` tái sử dụng `exportDb()` (đã loại bảng nặng và `mcpServers.secretsEncrypted`).
- Nếu có `SUPABASE_BACKUP_ENC_KEY`: mã hóa `AES-256-GCM` trước khi upload (`.json.gz.enc`).
- Nếu không có key: redact `providerConnections` tokens/keys, `apiKeys.key`, `settings.password`, `settings.oidcClientSecret`, `settings.mitmSudoEncrypted`; gắn cờ `redacted = 1` và **chặn `importDb()` tự động** với file đã redact.
- Giữ tối đa `SUPABASE_BACKUP_KEEP` (mặc định `7`) bản mới nhất.
- Wire lịch chạy nền nhẹ vào `src/lib/db/storage/worker.js` (chỉ khi `SUPABASE_ARCHIVE_ENABLED` / `SUPABASE_BACKUP_ENABLED` bật, interval 6h/24h, fail-open).

### Phase 4: Tier 1 Retention Cleanup (`pg_cron` + Edge Function Keep-Alive) (P2)
- Tạo RPC `public.cleanup_tier1_retention(...)` (SQL script `scripts/supabase/052-tier1-retention-rpc.sql`) dọn:
  - `agent_workflow_trigger_events` > `14d`
  - `delegation_alerts` > `14d`
  - `agent_workflow_runs` > `14d` hoặc vượt `500` rows mới nhất
  - `combo_traces` giữ `100` rows mới nhất
- **Lưu ý Supabase project hiện tại**: `pg_cron` (`1.6.4`) và `pg_net` (`0.20.4`) có sẵn nhưng chưa cài (`installed_version = null`).
  - **Option A (khuyến nghị):** cài `pg_cron` và lên lịch gọi trực tiếp `public.cleanup_tier1_retention(...)` mỗi ngày trong Postgres (0 cold start, không cần quản lý secret cho cleanup nội bộ).
  - **Option B:** tạo `supabase/functions/maintenance-cleanup/index.ts` bảo vệ bằng `x-cron-secret` để gọi HTTP bên ngoài hoặc làm keep-alive chống pause 7 ngày.

### Phase 5: Optional Alert Forwarder (P3)
- Tạo `supabase/functions/alert-forwarder/index.ts` nhận event nghiêm trọng từ `jev_breaker_events` (`open`, `drop`) và `delegation_alerts` (`high`, `critical`), forward sang webhook cấu hình trong Edge Function secrets.

### Phase 6: Health Visibility, Docs & Verification
- Mở rộng `/api/health` trả thêm `storage.archive` & `storage.backup` (enabled, lastRunAt, lastError, totalArchivedBytes, bucketSoftLimitMb).
- Chạy unit test, eslint, dry-run CLI, và live verification trên port `20128`.

---

## Rollback / Safety Notes
- Tắt nhanh mọi upload bằng `SUPABASE_ARCHIVE_ENABLED=false` và `SUPABASE_BACKUP_ENABLED=false`.
- Archive **không bao giờ** xóa local nếu upload chưa được verify.
- Không động vào `Log Ingestion` / `Log Query` hoặc dashboard auth nội bộ.
