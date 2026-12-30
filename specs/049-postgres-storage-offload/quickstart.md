# Quickstart Validation: Postgres/Supabase storage offload

**Feature**: `049-postgres-storage-offload`
**Runtime**: existing server on `http://127.0.0.1:20128` (do not start another server/port). Live DB currently resolves to `~/.9router-dev/db/data.sqlite` via `.env.local`/start command.

## Prerequisites

- `JEV_SUPABASE_URL` + `JEV_SUPABASE_SECRET_KEY` are present in `.env`/`.env.local` (do not print secrets). Optional direct Postgres: `DATABASE_URL` + installed optional `pg` package.
- Access to Supabase SQL editor or Supabase MCP (`9router-hub_supabase-mcp__apply_migration` / `execute_sql`). Current project ref is `dglmebbqxgreyxbpzesk`.
- Existing server running on port 20128; user/API auth for dashboard/API smoke tests.
- Backup SQLite before any cleanup/vacuum (free disk space ~3GB).

## 1. Apply schema + RPCs (Phase schema)

Apply `scripts/supabase/049-heavy-storage.sql` via Supabase SQL Editor or MCP `apply_migration`. It must create canonical `snake_case` tables, indexes, and RPCs:

- tables: `request_details`, `model_agent_runs`, `combo_traces`, `usage_history`, `usage_daily`, `app_meta`, `token_saver_hourly`, `prompt_instruction_hourly`, `skill_pick_hourly`, `mcp_call_hourly`, `agent_workflow_trigger_events`, `agent_workflow_runs`, `agent_runs`, `agent_run_interventions`, `delegation_alerts`, `jev_logs`
- RPCs: `record_usage`, `mcp_call_hourly_inc`, `token_saver_hourly_inc`, `prompt_instruction_hourly_inc`, `skill_pick_hourly_inc`

Verify via Supabase SQL:

```sql
select table_name from information_schema.tables
where table_schema = 'public'
  and table_name in ('request_details','model_agent_runs','combo_traces','usage_history','usage_daily','app_meta','jev_hourly','jev_breaker_events','agent_workflow_trigger_events','agent_workflow_runs','jev_logs');

select proname from pg_proc
where proname in ('record_usage','mcp_call_hourly_inc','token_saver_hourly_inc','prompt_instruction_hourly_inc','skill_pick_hourly_inc','jev_hourly_inc');
```

Expected: all listed tables and RPCs exist (including `app_meta`, `jev_logs`, `agent_workflow_*`); existing `agent_memories` and canonical `jev_hourly` (with `until` on `jev_breaker_events`) remain intact. Check service-role-only execute grants for RPCs.

## 2. Automated tests (unit/integration)

```bash
cd /Users/thanhtu1/persona/9router1/tests
npx vitest run unit/storage-offload-resolver.test.js unit/storage-offload-fallback.test.js \
  unit/storage-offload-us1.test.js unit/storage-offload-contracts-us1.test.js \
  unit/storage-offload-usage-rpc.test.js unit/storage-offload-contracts-us2.test.js \
  unit/storage-offload-us3.test.js unit/storage-offload-contracts-us3.test.js \
  unit/storage-offload-health.test.js unit/migrate-heavy-storage.test.js
cd /Users/thanhtu1/persona/9router1
npx eslint src/lib/db/storage src/lib/db/repos src/lib/db/storageBackend.js \
  src/lib/jevLogs.js src/app/api/health/route.js scripts/migrate-heavy-storage.mjs
node tests/__baseline__/verify-no-regression.mjs
```

Expected: targeted tests green; lint exit 0; no new baseline entries. (Full baseline may have known-fails unrelated to this feature.)

## 3. Migration dry-run + copy + verify

Always dry-run first, then copy without cleanup:

```bash
cd /Users/thanhtu1/persona/9router1
node scripts/migrate-heavy-storage.mjs --dry-run --json
node scripts/migrate-heavy-storage.mjs --migrate --verify --json
```

For a live cutover, use `--cutover` inside a short maintenance window/write-pause (or confirm new writes are already remote + delta re-scan) before `--verify`; keep dual-read until verified.

Expected:
- dry-run reports source row counts per entity and planned normalization (e.g., `comboTraces` reduced to latest 100 valid rows; 9,524 expired `kv` signatures marked for prune) and changes 0 rows.
- migrate reports copied/failed counts and `verified: true`; re-running returns copied=0/duplicate skipped (idempotent) and same total.
- Example count parity checks in Supabase SQL: `request_details` = source count (currently 1,000), `model_agent_runs` = source count, `combo_traces` = exactly the latest 100 valid normalized traces from source (or source count if fewer than 100), `usage_history` deduped count matches source unique dedupe keys, `usage_daily` matches source date keys, `app_meta.totalRequestsLifetime` matches SQLite `_meta` lifetime value, `jev_hourly`/`jev_breaker_events` match merged absolute row counts, `agent_workflow_trigger_events` matches source rows within 14-day retention.

Check checkpoints in SQLite `_meta`: `heavyMigration:*`; verify summary status `verified`.

## 4. Live smoke on existing port 20128

```bash
curl -s http://127.0.0.1:20128/api/health | jq '.storage'
```

Expected:
- `storage.offload.enabled == true`; `storage.entities.<entity>.backend` equals actual remote backend (`supabase` or `postgres`) for offloaded groups; `storage.entities.<observability>.queueDepth == 0` at rest; `migration.status == "verified"`.
- Existing fields (`postgres`, `supabase`, `sqlite`, `heavyTables`) still present.

Generate representative traffic using existing dashboard/API auth (no new port): send normal chat/completion requests (or existing app actions) and trigger an agent run/workflow if available. Verify:

1. Rows for new requests appear in canonical Supabase tables (SQL count increases) and SQLite row counts for offloaded entities do **not** increase.
2. Dashboard pages/APIs read correct data: usage totals/cost, request traces/model runs, combo traces (≤100), workflow trigger events, JEV logs, MCP/token/prompt/skill hourly stats.
3. Repeat retry of the same usage request does not create duplicate `usage_history` row nor increase daily/lifetime counts twice.
4. Query `/api/health` after writes: `lastError == null`, `fallbackCount` unchanged/0.

## 5. Failure-mode drill (isolated, non-destructive)

Run unit/integration tests for fallback classes or simulate with a mocked/invalid REST endpoint in a test process; do not corrupt live credentials. Verify:
- Durable entities (`usageHistory`, `usageDaily`, lifetime counter, workflow/agent history, delegation alerts, hourly counters including JEV aggregates) write to SQLite plus `storage_outbox`, then resync on recovery without duplicates; `/api/health` reports `fallbackCount > 0` and `outboxPending` drains to 0. Usage retries keep identical `dedupe_key`; hourly fallback merges absolute bucket state, never raw deltas.
- Observability entities (`requestDetails`, `comboTraces`, `modelAgentRuns`, raw `jevLogs`) enqueue in bounded memory buffer, drop oldest when full, never grow SQLite; queue depth/capacity visible in health; chat requests still succeed. During the side-by-side 24-hour soak run (SC-006/SC-007), verify health backend truth, zero silent write drops, fallback-rate telemetry under simulated/isolated failure, and exact hourly/lifetime counter values after concurrent/retry traffic; record results in `verification.md`.

## 6. Duplicate consolidation and backup/cleanup (after verification + confirmation)

This step is destructive; require explicit verification and a backup.

1. Create timestamped backup: `cp ~/.9router-dev/db/data.sqlite ~/.9router-dev/db/data.sqlite.bak-<timestamp>` (or migration `--cleanup --backup`).
2. Run consolidation script/SQL `scripts/supabase/049-consolidate-legacy.sql` to merge/archive duplicate Supabase tables (`agentMemories`→`agent_memories`, `jevHourly`→`jev_hourly`, `jevBreakerEvents`→`jev_breaker_events`, `mcpCallHourly`→`mcp_call_hourly`), and archive/drop empty camel `usageHistory`/`usageDaily` if confirmed empty (canonical `usage_history`/`usage_daily`); leave `codeModeRuns` untouched as out of scope. Verify counts/checksums; archive/drop old camel tables only after confirmation.
3. In a maintenance window with server paused (no active SQLite locks), run:
   ```bash
   node scripts/migrate-heavy-storage.mjs --cleanup --backup --verify --json
   # then, still in maintenance window:
   node scripts/migrate-heavy-storage.mjs --vacuum --json
   ```
4. Verify SQLite file size reduced (<500MB target), row counts for removed entities are 0 (except retained `kv` / config), dashboard/API history still complete from remote, and backup exists.

## 7. Rollback

- New offloaded writes only: set `STORAGE_OFFLOAD_ENABLED=false` in runtime env and restart the existing service on port 20128 (same command/port); resolver routes new offloaded entities back to SQLite without touching agent memories Supabase config. Confirm `/api/health` entities report `sqlite`.
- If cleanup/vacuum already ran: stop server, restore timestamped SQLite backup (`cp data.sqlite.bak-<timestamp> data.sqlite`), set `STORAGE_OFFLOAD_ENABLED=false`, restart same port; data written only to remote after cleanup should be reconciled from canonical Supabase tables before re-enabling.
- Never delete/archive old Supabase tables until the rollback window is accepted.

## 8. Completion evidence

Record in final report:
- targeted vitest counts, eslint exit, baseline regression result
- migration dry-run/migrate/verify summary + row/checksum parity
- live `/api/health` before/after output (no secrets)
- SQLite `fileBytes` before/after cleanup/vacuum
- any fallback drill results and known limitations
