# Implementation Plan: Multi-Backend Parallel Storage (Path A)

**Branch**: `054-multi-backend-storage-routing` | **Date**: 2026-12-30 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/054-multi-backend-storage-routing/spec.md)

## Summary

Triển khai **Hướng A**: giữ app chính ghi SQLite local + Supabase (theo `spec 049` / `052`) và dùng **incremental sync (`--since-hours`)** qua `scripts/run-d1-sync.sh` + macOS `launchd` (Wrangler OAuth sẵn có) để đồng bộ 7 bảng rollup nhẹ sang Cloudflare D1 (`proxy-db`) mỗi giờ mà không cần sửa 7 repo hay tạo `CLOUDFLARE_API_TOKEN`.

## Technical Context

- **Language**: JavaScript (ESM, Node.js 22+ `node:sqlite`), Bash, macOS `launchd` plist XML.
- **Target DB**: Cloudflare D1 `proxy-db` (`a3761df7-3f65-4bf3-b7f1-d713c5e05c3b`), local SQLite `$DATA_DIR/db/data.sqlite` (read-only).
- **Timestamp formats (verified)**:
  - `usageDaily.dateKey`: `YYYY-MM-DD`
  - `jevHourly` / `tokenSaverHourly` / `mcpCallHourly` / `promptInstructionHourly` / `skillPickHourly`: `YYYY-MM-DDTHH:mm:ss.000Z`
  - `comboTraces.startedAt`: epoch ms integer
- **Constraints**: Zero secrets in repo/plist, zero write khi 0 dòng mới, tự dọn file tạm bằng `trap`, giữ nguyên full sync khi không truyền `--since-hours`.

## Source Files

```text
specs/054-multi-backend-storage-routing/
├── spec.md                              # Revised spec (Path A)
├── plan.md                              # This file
└── tasks.md                             # Actionable checklist

scripts/
├── sync-d1-rollups.mjs                  # [MODIFY] Add --since-hours <N> incremental filter
├── run-d1-sync.sh                       # [NEW] Safe wrapper for launchd/cron (trap cleanup + empty skip)
└── com.9router.d1-sync.plist.example    # [NEW] Hourly macOS launchd LaunchAgent template
```

## Verification Plan

1. `node scripts/sync-d1-rollups.mjs --dry-run` (full baseline = `6,536` rows)
2. `node scripts/sync-d1-rollups.mjs --dry-run --since-hours 48` (incremental count << full)
3. `bash -n scripts/run-d1-sync.sh && ./scripts/run-d1-sync.sh --dry-run`
4. `plutil -lint scripts/com.9router.d1-sync.plist.example`
