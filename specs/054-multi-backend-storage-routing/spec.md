# Feature Specification: Multi-Backend Parallel Storage (SQLite + Supabase + Cloudflare D1 — Path A)

**Feature Branch**: `054-multi-backend-storage-routing`

**Created**: 2026-12-30 | **Revised**: 2026-12-30 (after `/speckit.analyze` → **Path A**)

**Status**: Approved (Path A)

**Input**: User request: "cập nhật lại spec/plan/tasks 054 và triển khai theo Hướng A"

**Prerequisites**:
- `specs/049-postgres-storage-offload` (storage tiering + outbox/queue fail-open)
- `specs/052-supabase-free-tier-utilization` (Supabase Storage `1 GB` archives/backups + Edge Function retention)
- `specs/053-cloudflare-d1-optimization` (`proxy-db`, `0003_tier1_rollup_tables.sql`, `scripts/sync-d1-rollups.mjs`)

## Bối cảnh & Kết quả phân tích

Khi đối chiếu bản nháp đầu với codebase thực tế, phát hiện 2 điểm chặn nếu bật app-level pinning (`D1_OFFLOAD_ENTITIES`) ngay lúc này:
1. Cả 7 repo/helper rollup (`hourlyCounter.js`, `comboTracesRepo.js`, `jevLogs.js`, `tokenSaverRepo.js`, `promptInstructionRepo.js`, `skillPickStats.js`, `mcpCallRepo.js`) chỉ check `resolveBackend(entity) !== "sqlite"` rồi gọi thẳng `pgQuery` / `supaUpsert` / `supaGet` — **chưa gọi `d1Remote.js`**.
2. Các hàm `remoteEnvConfigured()` chưa kiểm tra `d1Enabled()`.

Vì vậy **Hướng A** chọn kiến trúc **gọn, an toàn, không cần `CLOUDFLARE_API_TOKEN`, không chạm 7 repo, zero latency trên hot path**:

| Nhóm dữ liệu | Nơi lưu chính | Cơ chế đồng bộ |
|---|---|---|
| **Transactional / cấu hình nóng** (`settings`, `providers`, `keys`, `combos`, `users`, `mcpServers`, `models`) | **SQLite local** | Không offload |
| **Heavy raw payloads** (`requestDetails`, `modelAgentRuns`, `jevLogs`, `usageHistory`) | **SQLite local + Supabase Storage (`.jsonl.gz`)** | `spec 052` archiveWorker |
| **Workflow / alerts / backup** (`agentWorkflowTriggerEvents`, `delegationAlerts`, `backups`) | **Supabase Postgres + Storage** | `spec 049` / `spec 052` |
| **Rollup / metrics nhẹ (7 bảng)** (`usageDaily`, `jevHourly`, `tokenSaverHourly`, `mcpCallHourly`, `promptInstructionHourly`, `skillPickHourly`, `comboTraces`) | **SQLite local → Cloudflare D1 (`proxy-db`)** | **Incremental sync mỗi giờ** qua `launchd` + Wrangler OAuth |
| **Edge state** (`machines`, `machine_providers`, `usage_hourly`) | **Cloudflare D1 (`proxy-db`)** | `cloud/` Worker (`env.DB`) |

---

## User Scenarios & Testing

### User Story 1 - Incremental sync `--since-hours` tiết kiệm quota D1 Free (Priority: P1)

Người vận hành muốn `scripts/sync-d1-rollups.mjs` chỉ đọc và đồng bộ các bucket giờ/ngày thay đổi trong cửa sổ gần đây (mặc định `48h`), để chạy tự động mỗi giờ trên macOS mà chỉ tốn rất ít quota `100,000 rows written/day` của D1 Free.

**Independent Test**: So sánh `node scripts/sync-d1-rollups.mjs --dry-run` (full) với `--dry-run --since-hours 48` trên `/Users/thanhtu1/.9router-dev/db/data.sqlite`; xác nhận số dòng lọc giảm mạnh và vẫn giữ tương thích ngược full sync khi bỏ cờ.

**Acceptance Scenarios**:
1. **Given** `--since-hours 48`, **When** script truy vấn SQLite local, **Then** lọc:
   - `usageDaily`: `dateKey >= cutoffDate` (`YYYY-MM-DD`)
   - 5 bảng `*Hourly`: `hour >= cutoffIso` (`YYYY-MM-DDTHH:mm:ss.000Z`)
   - `comboTraces`: `startedAt >= cutoffMs` (epoch ms)
2. **Given** có dòng `usageDaily.data` > 60 KB, **When** dump SQL, **Then** tự động tách chunk `UPDATE ... SET data = data || ...` dưới trần 100 KB của D1.
3. **Given** 0 dòng thay đổi trong cửa sổ `--since-hours`, **When** dùng `--dump-sql`, **Then** xuất file rỗng (0 bytes) và in rõ `0 rows`.

### User Story 2 - Wrapper script an toàn & macOS `launchd` template (Priority: P1)

Người vận hành muốn `scripts/run-d1-sync.sh` và file mẫu `scripts/com.9router.d1-sync.plist.example` để tự động đồng bộ incremental mỗi giờ bằng Wrangler OAuth đã đăng nhập.

**Independent Test**: `bash -n scripts/run-d1-sync.sh`, `scripts/run-d1-sync.sh --dry-run`, và `plutil -lint scripts/com.9router.d1-sync.plist.example`.

**Acceptance Scenarios**:
1. **Given** dump file rỗng (0 dòng mới), **When** `run-d1-sync.sh` chạy, **Then** thoát 0 và **không gọi `wrangler d1 execute`**.
2. **Given** script kết thúc thành công hay lỗi, **When** thoát, **Then** `trap` luôn xóa file SQL tạm trong `/tmp`.
3. **Given** file mẫu `scripts/com.9router.d1-sync.plist.example`, **When** kiểm tra bằng `plutil -lint`, **Then** trả `OK` và không chứa secret nào.

---

## Success Criteria

- **SC-001**: `--dry-run --since-hours 48` giảm ít nhất **80%** số dòng so với full sync (`6,536` rows).
- **SC-002**: `scripts/run-d1-sync.sh --dry-run` chạy sạch, exit 0, không để sót file tạm.
- **SC-003**: `scripts/com.9router.d1-sync.plist.example` pass `plutil -lint`.
- **SC-004**: Không sửa đổi 7 repo app chính — tránh rủi ro route nhầm sang Supabase.

## Deferred (Hướng B — spec sau nếu cần)

Nếu về sau muốn app chính ghi trực tiếp real-time lên D1 REST API (không cần `launchd` + Wrangler):
- Thêm `d1Enabled()` vào `remoteEnvConfigured()` ở các repo.
- Bổ sung nhánh `backend === "d1"` gọi `d1Remote.js` ở cả 7 repo/helper rollup.
- Sau đó mới bật `D1_OFFLOAD_ENTITIES` / `STORAGE_BACKEND_<ENTITY>` trong `resolver.js`.
