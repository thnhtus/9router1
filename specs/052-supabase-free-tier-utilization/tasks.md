# Tasks: Utilize Supabase Free Tier (Storage + Edge Functions)

**Input**: Design docs in `/specs/052-supabase-free-tier-utilization/`

**Prerequisites**: `spec.md`, `plan.md`, `data-model.md`

---

## Phase 1: Foundation (Supabase Storage Client & Tracking)

- [x] T001 Create private Supabase Storage buckets `archives` and `backups` (via Supabase SQL/Dashboard) and verify `public = false` via `supabase-mcp`. *(Created & verified via Storage REST API; live upload/head/download/delete smoke test passed)*
- [x] T002 [P] Create minimal REST client `src/lib/db/storage/supabaseStorage.js` (`uploadObject`, `downloadObject`, `listObjects`, `deleteObjects`, `headObject`) reusing `supabaseEnabled()`, `baseUrl()`, `headers()` from `src/lib/db/supabaseRest.js` (override `Content-Type: application/gzip`, upload timeout `60–120s`, no new SDK dependency).
- [x] T003 [P] Add SQLite migration `src/lib/db/migrations/023-storage-archives.js` creating `storage_archives` (including `redacted` and `local_pruned` columns per `data-model.md`), register in `src/lib/db/migrations/index.js`, and update `src/lib/db/schema.js`.
- [x] T004 [P] Create `src/lib/db/storage/archiveManifest.js` helper to record/list/delete archive metadata and compute total archived bytes.
- [x] T005 [P] Add unit tests in `tests/unit/supabase-storage-client.test.js` covering upload/download/list/remove and fail-open error handling with mocked `fetch`.

## Phase 2: Gzip Archive Worker & On-Demand Restore (P1)

- [x] T006 Implement `src/lib/db/storage/archiveWorker.js`: batch export old rows (`requestDetails`, completed `modelAgentRuns`, `jevLogs`), compress `.jsonl.gz` via `node:zlib` (matching `responseCacheRepo.js` pattern), compute SHA-256, enforce FIFO `softMb`/`hardMb` quota, verify upload before deleting SQLite rows, fail-open when disabled/offline.
- [x] T007 [P] Create CLI `scripts/archive-to-supabase-storage.mjs` supporting `--dry-run`, `--entity <name>`, `--archive`, `--list`, `--restore <path>`, `--backup`, `--json`.
- [x] T008 [P] Add authenticated API route `src/app/api/settings/storage-archive/route.js` for on-demand listing and downloading/decompressing archived `.jsonl.gz` objects (never scan entire bucket on page load).
- [x] T009 [P] Add unit tests in `tests/unit/supabase-archive-worker.test.js` covering compression ratio, checksum verification, no-delete-on-upload-failure, FIFO quota pruning, and active `modelAgentRuns` preservation.

## Phase 3: Offsite DB Backup Worker (P1)

- [x] T010 Implement `src/lib/db/storage/backupWorker.js` wrapping `exportDb()`: gzip compress, encrypt with AES-256-GCM when `SUPABASE_BACKUP_ENC_KEY` is set (else redact `providerConnections` tokens/keys, `apiKeys.key`, `settings.password`, `settings.oidcClientSecret`, `settings.mitmSudoEncrypted` and set `redacted = 1`, blocking auto `importDb()`), upload to `backups/`, keep latest `SUPABASE_BACKUP_KEEP` (default `7`) backups.
- [x] T011 [P] Add unit tests in `tests/unit/supabase-backup-worker.test.js` covering encrypt/decrypt round-trip, redaction when key absent, redacted-restore guard, and retention pruning to latest N.
- [x] T011b Wire optional scheduled runs of `archiveWorker.js` and `backupWorker.js` into `src/lib/db/storage/worker.js` (gated by env flags, long intervals 6h/24h, fail-open).

## Phase 4: Tier 1 Retention Cleanup (`pg_cron` + Edge Function Keep-Alive) (P2)

- [x] T012 Create Supabase RPC `public.cleanup_tier1_retention(...)` (SQL script `scripts/supabase/052-tier1-retention-rpc.sql`) performing bounded retention cleanup for `agent_workflow_trigger_events`, `delegation_alerts`, `agent_workflow_runs`, `combo_traces` and returning `{ deleted, dbSizeBytes }`.
- [x] T013 Install/enable `pg_cron` (Option A, recommended) to call `cleanup_tier1_retention()` daily directly in Postgres — and/or create `supabase/functions/maintenance-cleanup/index.ts` checking `x-cron-secret` for external HTTP trigger / keep-alive against 7-day pause (Option B). *(Enabled `pg_cron` and created Edge Function file)*
- [x] T014 Apply schedule / deploy `maintenance-cleanup` (after owner approval) and verify JSON summary + DB size reduction. *(Applied `spec_052_tier1_retention_rpc_fix_combo_traces` & scheduled `tier1-retention-daily` at `15 3 * * *`; dry-run returned `dbSizeBytes=75421363` (~71.9 MB), `agent_workflow_runs=138` eligible)*

## Phase 5: Optional Alert Forwarder (P3)

- [x] T015 [P] Create `supabase/functions/alert-forwarder/index.ts` forwarding critical `jev_breaker_events` / `delegation_alerts` to `ALERT_WEBHOOK_URL` with secret auth, dedupe, and safe timeout.

## Phase 6: Health Visibility, Docs & Verification

- [x] T016 Extend `src/lib/db/storageBackend.js` and `src/app/api/health/route.js` to expose `storage.archive` and `storage.backup` summary fields (without secrets).
- [x] T017 Update `.env.example` with `SUPABASE_ARCHIVE_ENABLED`, `SUPABASE_BACKUP_ENABLED`, `SUPABASE_BACKUP_ENC_KEY`, `SUPABASE_BACKUP_KEEP`, `STORAGE_ARCHIVE_SOFT_MB`, `STORAGE_ARCHIVE_HARD_MB`, `ARCHIVE_AFTER_DAYS`, `ARCHIVE_BATCH_ROWS`, `ARCHIVE_MAX_FILE_MB`.
- [x] T018 Run targeted Vitest suites, ESLint, CLI `--dry-run`, verify `Database Size < 100 MB`, `Storage Size < 700 MB`, and `Log Query` stays flat vs `52.977 GB` baseline (`SC-005`); record results. *(17/17 Vitest passed, ESLint clean, CLI dry-runs passed with 84.06% archive / 80.3% backup gzip ratio, live Storage smoke test passed, `/api/health` verified on port 20128, DB size ~71.9 MB < 100 MB)*
