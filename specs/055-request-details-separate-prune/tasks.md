# Tasks: Separate Prune Quotas for `harness:*` vs Regular Proxy Rows in `requestDetails`

**Input**: [plan.md](file:///Users/thanhtu1/persona/9router1/specs/055-request-details-separate-prune/plan.md), [spec.md](file:///Users/thanhtu1/persona/9router1/specs/055-request-details-separate-prune/spec.md)

**Format**: `[ID] [P?] [Story] Description`

## Phase 1: Config & SQLite Split Prune (US1 & US3 - P1) 🎯 MVP

- [x] T001 [US3] Add `DEFAULT_HARNESS_MAX_RECORDS = 1000`, positive-int helper, and `harnessMaxRecords` field in `getObservabilityConfig()` (`src/lib/db/repos/requestDetailsRepo.js`).
- [x] T002 [US1] Update `writeBatch(db, items, config)` in `src/lib/db/repos/requestDetailsRepo.js` to prune `provider LIKE 'harness:%'` and `(provider IS NULL OR provider NOT LIKE 'harness:%')` separately.
- [x] T003 [P] [US3] Document `OBSERVABILITY_HARNESS_MAX_RECORDS=1000` in `.env.example`.

## Phase 2: Postgres & Supabase Parity (US2 - P2)

- [x] T004 [US2] Update `writeBatchPg(items, config)` in `src/lib/db/repos/requestDetailsRepo.js` to prune both groups separately with `NULL`-safe SQL.
- [x] T005 [US2] Update `pruneRequestDetailsSupa(maxRecords, harnessMaxRecords)` (and its caller in `writeBatchSupa`) in `src/lib/db/repos/requestDetailsRepo.js` to select `id,provider` via `supaGetAll` (scaled `maxRows`), partition into `harnessIds` vs `regularIds`, and prune excess from each independently. Also include `harnessMaxRecords` in `enqueueObservability()` retry payload.

## Phase 3: Verification

- [x] T006 [P] [US1] Create `tests/unit/request-details-separate-prune.test.js` testing:
  - SQLite: regular rows never evict `harness:*` rows; `harness:*` respects its own cap; `provider = NULL` is pruned as regular.
  - Postgres (mock `pgQuery`): separate count/delete queries for both groups.
  - Supabase (mock `supaGetAll`/`supaDelete`): independent partitioning, batch deletion, and `maxRows` scaling > 5000.
  - Config fallback when `OBSERVABILITY_HARNESS_MAX_RECORDS` is missing/invalid.
- [x] T007 Run `npx vitest run tests/unit/request-details-separate-prune.test.js` and verify 100% pass.

## Optional Operational Step (to reclaim existing disk space)

- [ ] T008 Set `OBSERVABILITY_MAX_RECORDS=100` (or `50`) in `.env.local`, prune excess non-harness rows, and run `VACUUM;` once when the app is stopped to shrink `/Users/thanhtu1/.9router-dev/db/data.sqlite` on disk.
