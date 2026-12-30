# Implementation Plan: Separate Prune Quotas for `harness:*` vs Regular Proxy Rows in `requestDetails`

**Branch**: `055-request-details-separate-prune` | **Date**: 2026-12-30 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/055-request-details-separate-prune/spec.md)

**Input**: Feature specification from `/specs/055-request-details-separate-prune/spec.md`

## Summary

Sửa duy nhất file [requestDetailsRepo.js](file:///Users/thanhtu1/persona/9router1/src/lib/db/repos/requestDetailsRepo.js) để tách 2 quota prune độc lập (`harness:*` giữ `DEFAULT_HARNESS_MAX_RECORDS = 1000`, request thường giữ `maxRecords` — kể cả `provider IS NULL`), áp dụng đồng nhất cho SQLite (`writeBatch`), Postgres (`writeBatchPg`), và Supabase (`pruneRequestDetailsSupa`).

## Technical Context

- **Language/Version**: JavaScript (ESM, Node.js 22+ / Next.js 16)
- **Primary File**: `src/lib/db/repos/requestDetailsRepo.js`
- **Storage**: SQLite (`requestDetails`), optional Postgres / Supabase (`"requestDetails"`)
- **Testing**: Vitest (`tests/unit/request-details-separate-prune.test.js`)
- **Constraints**:
  - Không đổi schema DB, không cần migration.
  - Phải `NULL`-safe: `(provider IS NULL OR provider NOT LIKE 'harness:%')`.
  - Không phá vỡ các hàm export hiện có.

## Project Structure

```text
specs/055-request-details-separate-prune/
├── spec.md                                     # Feature specification
├── plan.md                                     # This file
└── tasks.md                                    # Actionable checklist

src/lib/db/repos/
└── requestDetailsRepo.js                       # [MODIFY] Add DEFAULT_HARNESS_MAX_RECORDS + split prune in SQLite/PG/Supa

.env.example                                    # [MODIFY] Document OBSERVABILITY_HARNESS_MAX_RECORDS=1000

tests/unit/
└── request-details-separate-prune.test.js      # [NEW] Test SQLite/PG/Supa split prune + NULL provider + invalid env
```

## Design Details

1. **Helper `parsePositiveInt(val, fallback)`**:
   - Đảm bảo `maxRecords` và `harnessMaxRecords` luôn là số nguyên dương hợp lệ (nếu `0`/âm/`NaN` thì fallback về default).
2. **Helper `isHarnessProvider(provider)`**:
   - `typeof provider === "string" && provider.startsWith("harness:")` (dùng cho Supabase prune).
3. **SQLite (`writeBatch`)**:
   - Nhóm 1 (`harness:*`):
     - `SELECT COUNT(*) as c FROM requestDetails WHERE provider LIKE 'harness:%'`
     - Nếu `c > harnessMax`: xóa các dòng cũ nhất trong cùng điều kiện `WHERE provider LIKE 'harness:%'`.
   - Nhóm 2 (regular + `NULL`):
     - `SELECT COUNT(*) as c FROM requestDetails WHERE provider IS NULL OR provider NOT LIKE 'harness:%'`
     - Nếu `c > maxRecords`: xóa các dòng cũ nhất trong cùng điều kiện.
4. **Postgres (`writeBatchPg`)**:
   - Tương tự SQLite với placeholder `$1` và tên bảng `"requestDetails"`.
5. **Supabase (`pruneRequestDetailsSupa`)**:
   - Đọc `select=id,provider&order=timestamp.asc&limit=5000`, chia thành 2 mảng `harnessIds` và `regularIds`, cắt phần dư cũ nhất của từng mảng rồi xóa theo lô 100 ID.

## Complexity Tracking

Không có vi phạm Constitution nào. Thay đổi gói gọn trong 1 file repo + `.env.example` + 1 file unit test.
