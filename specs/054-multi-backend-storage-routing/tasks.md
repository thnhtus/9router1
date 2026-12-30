# Tasks: Multi-Backend Parallel Storage (Path A)

**Input**: [plan.md](file:///Users/thanhtu1/persona/9router1/specs/054-multi-backend-storage-routing/plan.md), [spec.md](file:///Users/thanhtu1/persona/9router1/specs/054-multi-backend-storage-routing/spec.md)

## Phase 1: Incremental Sync (US1 - P1)

- [x] T001 [US1] Add `--since-hours <N>` argument parsing and per-table SQL `WHERE` filtering (`dateKey >= ?`, `hour >= ?`, `startedAt >= ?`) in `scripts/sync-d1-rollups.mjs`.
- [x] T002 [US1] Ensure `--dump-sql` produces an empty file (0 bytes) when 0 rows match while keeping full-sync behavior when `--since-hours` is omitted.
- [x] T003 [US1] Verify `node scripts/sync-d1-rollups.mjs --dry-run --since-hours 48` reduces row count vs full dry-run (`6,536` rows → `442` rows, -93.2%).

## Phase 2: macOS Automation (US2 - P1)

- [x] T004 [P] [US2] Create executable `scripts/run-d1-sync.sh` (`set -euo pipefail`, `trap` cleanup, skip `wrangler` when dump is empty, supports `--dry-run` and `D1_SYNC_SINCE_HOURS` default `48`).
- [x] T005 [P] [US2] Create `scripts/com.9router.d1-sync.plist.example` (`StartInterval = 3600`, logs to `/tmp/9router-d1-sync.log`, no secrets).
- [x] T006 [US2] Validate `bash -n scripts/run-d1-sync.sh`, `./scripts/run-d1-sync.sh --dry-run`, and `plutil -lint scripts/com.9router.d1-sync.plist.example`.

## Deferred (Path B — future spec if needed)

- Wire `d1Enabled()` into `remoteEnvConfigured()` across all 7 rollup repos.
- Add `backend === "d1"` branches calling `d1Remote.js` in all 7 rollup repos.
- Enable `D1_OFFLOAD_ENTITIES` / `STORAGE_BACKEND_<ENTITY>` pinning in `resolver.js`.
