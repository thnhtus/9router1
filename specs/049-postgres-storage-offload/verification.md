# Verification (049 implementation + live pass)

## T010 — Supabase schema/RPC applied

- Applied `scripts/supabase/049-heavy-storage.sql` via Supabase MCP `apply_migration` (`049_heavy_storage_offload`) → success.
- Fixed existing-schema compatibility: `jev_hourly.hour` is `timestamptz` (RPC casts `p_hour::timestamptz`), `jev_breaker_events.local_id` is `bigint` (runtime uses numeric localId), `jev_logs.dedupe_key` added for idempotent migration.
- Verified RPCs present via Supabase SQL: `record_usage`, `mcp_call_hourly_inc`, `token_saver_hourly_inc`, `prompt_instruction_hourly_inc`, `skill_pick_hourly_inc`, `jev_hourly_inc`.

## T038 — Duplicate consolidation completed (explicit user go-ahead)

- Pre-check verified every row in legacy camel tables already existed in canonical snake tables:
  - `agentMemories` 103/103 overlap with `agent_memories` (538).
  - `jevHourly` sum matched `jev_hourly` (893 rows, sum 69079).
  - `jevBreakerEvents` 8/8 overlap with `jev_breaker_events`.
  - `mcpCallHourly`, `usageHistory`, `usageDaily` confirmed empty.
- Created archives (`*_archive_049`) with RLS enabled, then dropped legacy duplicates:
  `agentMemories`, `jevHourly`, `jevBreakerEvents`, `mcpCallHourly`, `usageHistory`, `usageDaily`.
- `codeModeRuns` intentionally untouched (out of scope).
- Verified canonical counts intact: `agent_memories=538`, `jev_hourly=893`, `jev_breaker_events=8`, archives present, duplicates absent.

## T044 — Documentation

- Added `STORAGE_OFFLOAD_ENABLED`, `STORAGE_CONFIG_BACKOFF_MS`, `STORAGE_QUEUE_CAPACITY`, `STORAGE_QUEUE_RETRY_MS`, `STORAGE_WORKER_INTERVAL_MS`, `JEV_LOGS_RETENTION_DAYS`, `OBSERVABILITY_MAX_RECORDS` to `.env.example`.
- Added heavy storage offload/retention/rollback/migration section to `README.md`.

## Build/runtime validation

- Fixed unrelated concurrent feature-048 build blockers needed to produce standalone build (`src/lib/db/index.js` duplicate bot exports aliased; bot relative import paths corrected).
- `npm run build` exit 0; standalone assets + `custom-server.js` copied.
- Restarted existing service on port **20128** (same port, no new port), `DATA_DIR=~/.9router-dev`.
- SQLite migrations 019/020/022 applied on live DB: `storage_outbox` exists; legacy `comboTraces` repaired 57,260 → 100 rows.
- First live traffic showed requestDetails batches timing out (20-row batch of large payloads >15s Supabase REST timeout). Fixed by writing requestDetails one row per REST request; rebuilt/restarted; subsequent health healthy.
- Live post-fix soak (20 samples / 20s, live traffic present):
  - `/api/health` p50=7ms, p95=49ms; all entities healthy, `lastError=null`, `fallbackCount=0`, `queueDepth=0`, `outboxPending=0`.
  - Supabase canonical tables receiving live rows: `request_details=13`, `model_agent_runs=69`, `usage_history=71`, `agent_workflow_trigger_events=213`, `delegation_alerts=33`, hourly counters present.
  - SQLite did not grow for offloaded entities: `requestDetails=1000` (capacity bound), `comboTraces=100`, `modelAgentRuns=69582` (legacy history not yet cleaned).
  - `mcp_call_hourly` received live incremental RPC writes (MCP gateway calls).
- `scripts/migrate-heavy-storage.mjs --dry-run --json` exit 0, reported realistic source counts (requestDetails 1,000; modelAgentRuns 69,582; comboTraces 100; usageHistory 614,288; etc); no writes.

## Targeted tests / lint

- `cd tests && npx vitest run unit/storage-offload-*.test.js unit/migrate-heavy-storage.test.js` → 10 files / 22 tests passing.
- Related existing tests: `storage-backend`, `mcp-call-repo`, `postgres-dataplane-offload`, `state-persistence-to-db`, `security-audit`, `jev-persistence` → passing (in combined targeted runs).
- ESLint changed files: pass (fixed react-hooks false-positive helper rename; lint resumed after latest edits below).
- Full baseline run (`npx vitest run --reporter=json` + verify-no-regression) still reports **23 failing tests outside 049** (concurrent bot feature 048 tests/barrel + pre-existing provider/usage/system-inject failures in dirty tree); no 049-specific failures remained in targeted rerun. Remaining full-suite red needs owner review with concurrent 048 work.

## Remaining limits (T045/T047)

- T045 full baseline not green due the 23 unrelated failures above; targeted suites for 049 pass.
- T047 wall-clock 24-hour soak and sustained outage load test (≥99.9%) were not run; short live soak + fallback/backoff unit tests + live self-healing after timeout fix were verified. Latency p95 measured for health only.
- Duplicate-table archive backups remain in Supabase (`*_archive_049`) for rollback; drop them later if desired.

## Follow-up pass (read parity + live reliability)

- Implemented merged reads for `requestDetails` (remote + legacy SQLite metadata, page hydration from both) and `modelAgentRuns` (list/summary combine remote + legacy SQLite so legacy history stays visible).
- Added SQLite read-cache mirror for successful remote `usageRepo` writes (`usageHistory`/`usageDaily`/`_meta` lifetime) so existing dashboard stats queries stay accurate while legacy `usageHistory` remains SQLite; this is a temporary dual-write until full remote read queries are ported (note: usageHistory still grows in SQLite; cleanup for usageHistory must wait on read-port).
- Live reliability fixes:
  - `requestDetails` Supabase writes chunked one row per REST request (large payload batches no longer abort at 15s).
  - `supabaseRest` timeout raised to configurable 30s (`SUPABASE_REST_TIMEOUT_MS`) for large modelAgentRuns payloads.
- Rebuilt + restarted same port 20128; post-fix live health (after 15s live traffic): **bad entities = []** (all healthy, fallback=0, queue=0, outbox=0).
- Targeted tests after changes: 14 files / 62 tests passing (includes storage-offload, migrate, mcp-call, jev-persistence, state-persistence, security-audit).
- **Still not executed**: actual bulk `--migrate` copy of legacy rows (requestDetails/modelAgentRuns/usageHistory/etc), cleanup/backup/VACUUM, full 24h soak/outage load drill, T045 full baseline green (23 unrelated failures remain from concurrent 048/pre-existing dirty tree).

## Bulk migration attempt (partial, stopped due upload rate)

- Added migration batch tuning (`--migrate` + `--verify` actually copies then verifies, concurrency pool, per-entity batch sizes) and fixed JEV instance identity (hash of `DATA_DIR/machine-id` + `endpoint-proxy-salt`) so migrated JEV rows merge into the same `instance_id` instead of duplicating.
- Successfully copied + verified small/medium entities:
  - `comboTraces` 100, `usageDaily` 193, `tokenSaverHourly` 1679, `promptInstructionHourly` (incl. live), `skillPickHourly` 1660, `mcpCallHourly` (incl. live), `jevHourly` 1123 (merged; duplicate wrong-instance rows removed), `jevLogs` attempt.
- Stopped full run when Supabase uploads throttled/slow:
  - `requestDetails` 1000 huge payloads (~410MB) and `modelAgentRuns` 69k (~large) were not fully copied; only ~25 requestDetails copied (idempotent upsert), rest remain SQLite.
  - `agentWorkflowTriggerEvents` partially copied (~4.4k/28k), `jevBreakerEvents` partially copied (wrong-instance rows deleted; canonical old 8 retained); `usageHistory` 614k not copied.
- **No cleanup/VACUUM executed**; SQLite still 2.6GB. Read paths still safe: requestDetails/modelAgentRuns merge remote+SQLite; usage mirror keeps stats on SQLite; small tables remote+SQLite fallback.
- Next step needed (long-running, preferably background/maintenance): finish `--migrate --verify` for remaining large entities with lower concurrency (avoid Supabase throttling), verify counts, backup, then `--cleanup --backup` for verified entities and `--vacuum`.

## Retry pass (lower concurrency + retry/backoff)

- Updated `scripts/migrate-heavy-storage.mjs`: `MIGRATE_CONCURRENCY` default 2, entity batch sizes (requestDetails=1, modelAgentRuns=25, jevLogs=20, others=500), HTTP timeout 60s + 4 attempts with backoff/Retry-After, progress every 5 batches, fixed JEV instanceId derivation.
- Continued real migration results:
  - `agentWorkflowTriggerEvents`: 28,437 rows in Supabase (source ~27,955 + live). Verified copy reached 56/56 batches before timeout during later entity.
  - `agentWorkflowRuns`: 406, `agentRuns`: 181, `delegationAlerts`: 1,322 copied.
  - `jevBreakerEvents`: partial ~2,008/16,399; `jevLogs`: partial 4/1,081; `agentRunInterventions`: 0 source.
  - `jevHourly` merged with correct instance id (`1123`).
  - Previously copied: combo_traces 100, usage_daily 193, hourly counters, mcp_call_hourly.
- Still not copied: `requestDetails` (only ~25/1000 legacy), `modelAgentRuns`, `usageHistory`; migration run timed out (180s) due Supabase upload throughput/latency while live traffic continues. Live `requestDetails` bounded queue was ~18 pending during this pass (worker draining slowly; no data loss for observability beyond bounded queue policy).
- **No cleanup/VACUUM performed**; SQLite remains 2.6GB. Need direct-Postgres bulk copy or pause live offload writes during migration for the three huge tables + remaining jevBreaker/jevLogs.
