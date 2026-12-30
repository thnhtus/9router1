# Feature Specification: Separate Prune Quotas for `harness:*` vs Regular Proxy Rows in `requestDetails`

**Feature Branch**: `055-request-details-separate-prune`

**Created**: 2026-12-30

**Status**: Draft

**Input**: User request: "có cơ chế nào để tối ưu phần này không — dùng speckit để lên spec, plan, tasks cho phần tách này đi"

**Prerequisites**: Informed by live measurement on `/Users/thanhtu1/.9router-dev/db/data.sqlite` (`2.6 GB`).

## Bối cảnh (Số liệu đo thực tế)

Trong bảng `requestDetails` (`1,000` dòng, `~1.0–1.5 GB` JSON thô):

| Nhóm dòng | Số dòng | Trung bình / dòng | Tổng dung lượng | Mục đích |
|---|---:|---:|---:|---|
| `provider LIKE 'harness:%'` | `493` | **`3.4 KB`** | **`~1.6 MB` (`0.1%`)** | Memory / Harness session evaluation (`memoryEvalEnabled`) |
| Request thường (`non-harness`, kể cả `NULL`) | `507` | **`3,003.4 KB` (~`3.0 MB`)** | **`~1.5 GB` (`99.9%`)** | Debug log chi tiết trên Observability Dashboard |

**Nguyên nhân gốc:** `writeBatch`, `writeBatchPg`, và `pruneRequestDetailsSupa` trong [requestDetailsRepo.js](file:///Users/thanhtu1/persona/9router1/src/lib/db/repos/requestDetailsRepo.js#L110-L168) đang **gộp chung cả 2 nhóm vào 1 giới hạn `maxRecords`**:
```sql
DELETE FROM requestDetails WHERE id IN (
  SELECT id FROM requestDetails ORDER BY timestamp ASC LIMIT ?
)
```
Hậu quả:
- Request thường nặng `3 MB/dòng` **đẩy mất** các dòng `harness:*` siêu nhẹ `3.4 KB/dòng` trước khi kịp evaluate.
- Không thể hạ `OBSERVABILITY_MAX_RECORDS` xuống `50–100` để thu nhỏ DB mà không làm mất lịch sử harness.

## Mục tiêu

Tách riêng **2 quota prune độc lập** ngay trong `requestDetails` (áp dụng đồng nhất cho SQLite, Postgres và Supabase):
- **`harness:*`** (`provider LIKE 'harness:%'`): mặc định **`1,000` dòng** (`~3.4 MB`), không bao giờ bị request thường đẩy ra.
- **Request thường** (`provider IS NULL OR provider NOT LIKE 'harness:%'`): điều khiển bởi `OBSERVABILITY_MAX_RECORDS` / `settings.observabilityMaxRecords` (mặc định giữ tương thích `200`, khuyến nghị người dùng đặt `50–100` → chỉ **`~150–300 MB`**).

Không cần migration đổi schema hay tách bảng mới, không phá vỡ API đang đọc `requestDetails` (`listHarnessSessions`, `getHarnessSessionDetail`, `getRequestDetails`, `getDistinctProviders`).

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Tách quota prune trên SQLite local (Priority: P1)

Người vận hành muốn hạ `OBSERVABILITY_MAX_RECORDS` xuống `50–100` để giảm mạnh dung lượng SQLite local (`requestDetails` từ `~1.5 GB` xuống `~150–300 MB`) mà các dòng `harness:*` phục vụ `memoryEvalEnabled` vẫn được giữ riêng tối đa `OBSERVABILITY_HARNESS_MAX_RECORDS` (mặc định `1000`).

**Why this priority**: SQLite local là backend mặc định đang chứa `2.6 GB` dữ liệu và 99.9% dung lượng đến từ request thường.

**Independent Test**: Tạo temp SQLite, chèn `50` dòng `harness:test` + `120` dòng thường với `maxRecords = 50`, `harnessMaxRecords = 100`; xác nhận còn đúng **`50` dòng `harness:test`** (không bị mất dòng nào) và đúng **`50` dòng thường mới nhất**.

**Acceptance Scenarios**:
1. **Given** `maxRecords = 50` và `harnessMaxRecords = 1000`, **When** chèn thêm 200 dòng request thường mới, **Then** chỉ các dòng request thường cũ bị xóa; **toàn bộ** dòng `harness:*` (nếu `<= 1000`) được giữ nguyên 100%.
2. **Given** `harnessMaxRecords = 10`, **When** có `25` dòng `harness:*`, **Then** chỉ xóa `15` dòng `harness:*` cũ nhất; các dòng request thường không bị ảnh hưởng.
3. **Given** dòng có `provider = NULL`, **When** prune chạy, **Then** dòng đó được xếp vào nhóm **request thường** (không lọt khỏi cả 2 điều kiện SQL do `NULL NOT LIKE ...` trả `UNKNOWN` trong SQL!).

---

### User Story 2 - Đồng nhất hành vi tách quota trên Postgres & Supabase (Priority: P2)

Người vận hành bật `STORAGE_OFFLOAD_HEAVY=true` muốn Postgres (`writeBatchPg`) và Supabase (`pruneRequestDetailsSupa`) áp dụng cùng quy tắc tách quota `harness:*` vs request thường.

**Why this priority**: Giữ tính nhất quán giữa 3 backend, tránh lỗi hồi quy khi bật offload.

**Independent Test**: Unit test với mock `pgQuery` và mock `supaGet`/`supaDelete` xác nhận tách đúng 2 tập ID theo `provider` và xóa đúng số lượng vượt ngưỡng từng nhóm.

**Acceptance Scenarios**:
1. **Given** `writeBatchPg` chạy khi có cả `harness:*` và non-harness, **When** cả hai vượt ngưỡng tương ứng, **Then** mỗi nhóm được đếm và xóa độc lập bằng điều kiện SQL chuẩn (`NULL`-safe).
2. **Given** `pruneRequestDetailsSupa` chạy, **When** lấy danh sách `(id, provider)` theo `timestamp.asc`, **Then** chia thành 2 mảng `harnessIds` và `regularIds` rồi chỉ xóa phần dư của từng mảng.

---

### User Story 3 - Cấu hình rõ ràng qua env & settings (Priority: P2)

Người vận hành muốn tùy chỉnh `OBSERVABILITY_HARNESS_MAX_RECORDS` (hoặc `settings.observabilityHarnessMaxRecords`) cùng tài liệu trong `.env.example`, và vẫn tương thích hoàn toàn khi không cấu hình (mặc định `1000`).

**Independent Test**: Kiểm chứng `getObservabilityConfig()` đọc đúng thứ tự `settings.observabilityHarnessMaxRecords || process.env.OBSERVABILITY_HARNESS_MAX_RECORDS || 1000` (clamp `>= 0`).

---

### Edge Cases

- **`provider IS NULL` trong SQL:** Phải viết `(provider IS NULL OR provider NOT LIKE 'harness:%')` — nếu chỉ viết `provider NOT LIKE 'harness:%'` thì dòng `NULL` sẽ **không bao giờ bị prune**!
- **Case sensitivity:** `harness:` được ghi chữ thường ở `src/app/api/v1/memory/ingest/route.js`; `LIKE 'harness:%'` khớp với pattern hiện có trong `listHarnessSessions` / `getHarnessSessionDetail`.
- **`harnessMaxRecords = 0` hoặc giá trị âm / NaN:** fallback về `DEFAULT_HARNESS_MAX_RECORDS = 1000` (không xóa sạch vô ý khi parse lỗi).
- **Không đổi schema:** Tái sử dụng hoàn toàn bảng `requestDetails` hiện có (không cần migration).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: `requestDetailsRepo.js` MUST thêm hằng `DEFAULT_HARNESS_MAX_RECORDS = 1000` và đọc `harnessMaxRecords` từ `settings.observabilityHarnessMaxRecords` → `process.env.OBSERVABILITY_HARNESS_MAX_RECORDS` → `DEFAULT_HARNESS_MAX_RECORDS` trong `getObservabilityConfig()`.
- **FR-002**: `writeBatch(db, items, config)` (SQLite) MUST prune riêng 2 nhóm: `provider LIKE 'harness:%'` (giữ `harnessMaxRecords`) và `(provider IS NULL OR provider NOT LIKE 'harness:%')` (giữ `maxRecords`).
- **FR-003**: `writeBatchPg(items, config)` (Postgres) MUST prune riêng 2 nhóm với cùng logic `NULL`-safe.
- **FR-004**: `pruneRequestDetailsSupa(maxRecords, harnessMaxRecords)` (Supabase) MUST tách theo `provider` và xóa riêng phần dư từng nhóm.
- **FR-005**: `.env.example` MUST ghi chú `OBSERVABILITY_HARNESS_MAX_RECORDS=1000` cạnh `OBSERVABILITY_MAX_RECORDS`.
- **FR-006**: KHÔNG thay đổi cấu trúc bảng hoặc API đọc hiện có (`listHarnessSessions`, `getHarnessSessionDetail`, `getRequestDetails`, `getDistinctProviders`).

## Success Criteria *(mandatory)*

- **SC-001**: Khi chèn 200 request thường với `maxRecords = 50`, `100%` dòng `harness:*` (trong ngưỡng `harnessMaxRecords`) vẫn được giữ nguyên.
- **SC-002**: Các dòng `provider IS NULL` vẫn được đếm và prune đúng trong nhóm request thường (không bị rò rỉ).
- **SC-003**: Unit tests cho cả SQLite, Postgres (mock), và Supabase (mock) pass 100%.

## Assumptions

- Sau khi triển khai, người vận hành có thể đặt `OBSERVABILITY_MAX_RECORDS=100` (hoặc `50`) trong `.env.local` và chạy cleanup + `VACUUM;` để giải phóng **~800 MB – 1.2 GB** trong `/Users/thanhtu1/.9router-dev/db/data.sqlite` mà vẫn giữ đủ `harness:*`.
- Không bao gồm nén gzip payload hoặc tách hẳn bảng `harnessTurns` trong phạm vi spec này.
