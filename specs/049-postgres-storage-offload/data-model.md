# Data Model: Postgres/Supabase storage offload

**Feature**: `049-postgres-storage-offload`
**Date**: 2026-12-29

## Conventions

- Supabase canonical physical tables and columns use `snake_case` (e.g., `request_details`, `prompt_tokens`). Existing direct-Postgres/SQLite legacy tables keep their quoted camelCase names; the storage mapping layer maps logical entity rows <-> backend physical rows. Direct-Postgres `usageHistory` gains a `dedupe_key` column/unique index via the DDL task; SQLite `_meta` stores lifetime counter and migration checkpoints while Supabase uses `app_meta`.
- All timestamps are stored as ISO-8601 text in SQLite legacy and `timestamptz` in canonical Supabase where existing code uses ISO comparisons; numeric epoch fields (`started_at`/`ended_at` on combo traces) are `bigint`.
- JSON fields use `jsonb` on Supabase; row mappers parse/stringify as existing helpers do.
- IDs remain stable from source where available (`id` text); append-only tables with `bigserial` use deterministic `dedupe_key` to make retries/migration idempotent.
- Entity mapping (logical → Supabase canonical; SQLite/direct-PG legacy mapping in `src/lib/db/storage/mapping.js`):

| Logical entity | SQLite / direct-PG legacy | Supabase canonical | Fallback class |
|---|---|---|---|
| `requestDetails` | `requestDetails` | `request_details` | `bounded_memory_queue` |
| `modelAgentRuns` | `modelAgentRuns` | `model_agent_runs` | `bounded_memory_queue` |
| `comboTraces` | `comboTraces` | `combo_traces` | `bounded_memory_queue` |
| `usageHistory` | `usageHistory` | `usage_history` | `durable_sqlite_outbox` |
| `usageDaily` | `usageDaily` | `usage_daily` | `durable_sqlite_outbox` |
| `lifetimeCounter` | SQLite `_meta` key `totalRequestsLifetime`; direct-PG `appMeta` | `app_meta` | `durable_sqlite_outbox` |
| `tokenSaverHourly` | `tokenSaverHourly` | `token_saver_hourly` | `durable_sqlite_outbox` |
| `promptInstructionHourly` | `promptInstructionHourly` | `prompt_instruction_hourly` | `durable_sqlite_outbox` |
| `skillPickHourly` | `skillPickHourly` | `skill_pick_hourly` | `durable_sqlite_outbox` |
| `mcpCallHourly` | `mcpCallHourly` | `mcp_call_hourly` | `durable_sqlite_outbox` |
| `jevHourly` | `jevHourly` | `jev_hourly` (existing; canonicalize camel duplicate) | `durable_sqlite_outbox` |
| `jevBreakerEvents` | `jevBreakerEvents` | `jev_breaker_events` (existing; canonicalize camel duplicate) | `durable_sqlite_outbox` |
| `agentWorkflowTriggerEvents` | `agentWorkflowTriggerEvents` | `agent_workflow_trigger_events` | `durable_sqlite_outbox` |
| `agentWorkflowRuns` | `agentWorkflowRuns` | `agent_workflow_runs` | `durable_sqlite_outbox` |
| `agentRuns` | `agentRuns` | `agent_runs` | `durable_sqlite_outbox` |
| `agentRunInterventions` | `agentRunInterventions` | `agent_run_interventions` | `durable_sqlite_outbox` |
| `delegationAlerts` | `delegationAlerts` | `delegation_alerts` | `durable_sqlite_outbox` |
| `jevLogs` | `jevLogs` | `jev_logs` | `bounded_memory_queue` |
| `geminiThoughtSignatures` | `kv` scope `gemini_thought_signatures` | — (SQLite only) | local TTL cache; prune expired |

Workflow/automation definitions (`agentWorkflows`, `agentAutomations`) stay SQLite and are not part of the offload entity registry.

---

## Canonical Supabase Tables

### `request_details`
- Primary key: `id text`
- Columns: `timestamp timestamptz not null`, `provider text`, `model text`, `connection_id text`, `status text`, `data jsonb not null`, `created_at timestamptz default now()` (optional).
- Indexes: `(timestamp desc)`, `(provider)`, `(model)`, `(connection_id)`.
- Validation: `data` already redacted/truncated by repo; payload max per existing `observabilityMaxJsonSize` config; `id` required for upsert dedupe.
- Retention: newest `observabilityMaxRecords` (existing setting/default), prune in same write/periodic maintenance.

### `model_agent_runs`
- Primary key: `id text`
- Columns: `model text not null`, `prompt text`, `status text not null`, `output text`, `tokens_total integer default 0`, `requests jsonb default '[]'`, `error text`, `source text default 'agent'`, `route_model text`, `endpoint text`, `delegation_status text`, `delegation_summary jsonb`, `risk_meta jsonb`, `started_at timestamptz`, `ended_at timestamptz`, `created_at timestamptz not null`, `updated_at timestamptz not null`.
- Indexes: `(created_at desc)`, `(model, status)`.
- State values: `queued`, `running`, `succeeded`, `failed`, `interrupted`, etc.; retention never deletes `queued`/`running`.
- Retention: completed (`status` not active) older than 30 days (configurable).

### `combo_traces`
- Primary key: `id text` (runtime-generated UUID; migration synthesizes deterministic IDs from legacy row identity/content so reruns upsert the same row).
- Columns: `combo text not null`, `strategy text not null`, `status text not null`, `cost double precision default 0`, `attempts jsonb not null default '[]'`, `started_at bigint not null`, `ended_at bigint`, `level text`, `level_source text`.
- Index: `(started_at desc)`.
- Validation/normalization: `started_at` normalized to epoch ms integer (accept legacy epoch string `"1796...0.0"` and ISO date); never insert null id; retention deletes all but latest 100 ordered by `started_at desc, id desc`.
- Legacy migration: normalize all parseable timestamps, select the latest 100 rows by normalized `started_at` (destination retention), synthesize deterministic IDs, skip unparseable rows and report skipped/failed counts. Legacy NULL `id` values are not preserved; destination never inserts NULL id.

### `usage_history`
- Primary key: `id bigserial`
- Columns: `dedupe_key text not null unique`, `timestamp timestamptz not null`, `provider text`, `model text`, `connection_id text`, `api_key text`, `endpoint text`, `prompt_tokens integer default 0`, `completion_tokens integer default 0`, `cost double precision default 0`, `status text`, `tokens jsonb`, `meta jsonb`, `combo text`, `trace_id text`.
- Indexes: `(timestamp desc)`, `(api_key, timestamp desc)`, `(provider)`, `(model)`, `(connection_id)`, `(combo)`.
- `dedupe_key`: deterministic hash of `timestamp|provider|model|connection|api_key|prompt_tokens|completion_tokens` matching existing duplicate check semantics; retry inserts same key → no duplicate/count. (If timestamp slightly differs on retry, existing dedupe behavior also requires same timestamp; preserve repo rule.)
- Access: insert/read via `record_usage` RPC or direct-PG transaction; reads aggregate server-side; migration does not preserve legacy integer `id`, instead computes deterministic `dedupe_key` from legacy fields and upserts on that unique key so reruns no-op.
- Retention: 90 days (configurable) pruned on maintenance/periodic job; aggregates remain in `usage_daily`.

### `usage_daily`
- Primary key: `date_key text`
- Columns: `data jsonb not null` (same aggregate shape as existing `aggregateEntryToDay`: requests/promptTokens/completionTokens/cost/byProvider/byModel/byCombo/byAccount/byApiKey/byEndpoint).
- Updated atomically by `record_usage` RPC (or direct-PG transaction helper) to avoid read-modify-write races.
- Retention: long-term (no auto-delete by default).

### `app_meta` (lifetime counter)
- Primary key: `key text`
- Columns: `value text not null`
- Key used: `totalRequestsLifetime`; updated atomically in the same `record_usage` transaction/RPC. SQLite legacy source is `_meta` key `totalRequestsLifetime`; direct-Postgres legacy table is `"appMeta"`.

### Hourly counters

All are composite-PK counters; all support atomic increment RPCs (runtime) and absolute merge/upsert during migration (migration must not call increment RPCs or counts would double).

- `token_saver_hourly`: PK `(hour, level)`, columns `total`, `lossy_applied`, `lossy_blocked`, `lossy_off`, `rtk_hits`, `headroom_saved`, `caveman`, `pxpipe`, `custom`, `ponytail` (numeric defaults 0). RPC `token_saver_hourly_inc(p_hour, p_level, p_deltas jsonb)`.
- `prompt_instruction_hourly`: PK `(hour, instruction_id)`, column `total`. RPC `prompt_instruction_hourly_inc(p_hour, p_instruction_id, p_count default 1)`.
- `skill_pick_hourly`: PK `(hour, source, skill)`, columns `picks`, `requests`, `with_skill`. RPC `skill_pick_hourly_inc(...)`.
- `mcp_call_hourly`: PK `(hour, server, tool, source)`, column `calls`. RPC `mcp_call_hourly_inc(p_hour, p_server, p_tool, p_source, p_calls)` (script `scripts/supabase/mcp-call-hourly.sql` must be applied; currently missing on project).
- `jev_hourly` / `jev_breaker_events`: existing canonical aggregates (snake_case) from `src/lib/jevLogs.js`; consolidate duplicate camelCase tables into canonical.
  - `jev_hourly`: PK `(instance_id, hour, combo_name)`, columns `total integer default 0`, `failed integer default 0`, `skipped integer default 0`, `latency_sum integer default 0`, `latency_n integer default 0`, `updated_at timestamptz default now()`. Runtime increments call atomic RPC `jev_hourly_inc(p_instance_id,p_hour,p_combo_name,p_total,p_failed,p_skipped,p_latency_sum,p_latency_n)`; migration merges absolute rows keyed by PK (no increment).
  - `jev_breaker_events`: PK `(instance_id, local_id)`, columns `at text not null`, `kind text not null`, `fail_streak integer default 0`, `reason text`, `until text` (additive column). Runtime inserts absolute event rows with `resolution=ignore-duplicates`; migration merges absolute rows. Legacy SQLite source has no `instance_id`; migration/runtime derives it via `getConsistentMachineId()` (same value as existing push). Existing `_meta` push cursors (`jevPushedHour`, `jevPushedEventId`) remain for legacy/fallback compatibility but must not double-write/count when remote is primary.

### Workflow / agent execution history

- `agent_workflow_trigger_events`: PK `id text`; `workflow_id text`, `workflow_name text`, `trigger_type text not null`, `outcome text not null`, `reason text not null`, `run_id text`, `input_summary text`, `meta jsonb not null default '{}'`, `created_at timestamptz not null`. Indexes: `(created_at desc)`, `(workflow_id, created_at desc)`, `(trigger_type, created_at desc)`, `(outcome, created_at desc)`. Retention 14 days.
- `agent_workflow_runs`: PK `id text`; `workflow_id`, `workflow_name`, `trigger_type`, `trigger_event_id`, `status`, `skip_reason`, `current_step_index integer`, `attempt_count integer`, `input_json jsonb`, `step_results_json jsonb not null default '[]'`, `error`, `started_at`, `ended_at`, `created_at timestamptz not null`. Indexes: `(workflow_id, created_at desc)`, `(status)`, `(created_at desc)`, `(trigger_type, created_at desc)`. Definitions `agent_workflows` remain SQLite; retention preserves existing workflow run prune behavior (`runRetentionDays=14`, `runRetentionMax=500` defaults) on remote too; `agent_runs`/interventions/delegation alerts preserve existing delete/prune semantics where defined.
- `agent_runs`: PK `id text`; columns per `schema.js` mapped: `provider`, `status`, `prompt`, `cwd`, `pid`, `exit_code`, `error`, `log_tail`, `started_at`, `ended_at`, `delegation_contract`, `delegation_level`, `workspace_baseline`, `diff_summary`, `session_ref`, `parent_run_id`, `created_at`, `updated_at`. Indexes `(status)`, `(created_at desc)`.
- `agent_run_interventions`: PK `id text`; `run_id`, `trigger_type`, `degraded integer`, `reason`, `state_report`, `affected_paths jsonb`, `session_ref`, `created_at`. Index `(run_id, created_at desc)`.
- `delegation_alerts`: PK `id text`; `session_key`, `rig`, `seat`, `alert_type`, `severity`, `signature`, `consecutive_count`, `affected_targets jsonb`, `profile_slug`, `tool_name`, `summary`, `acknowledged integer`, `model_agent_run_id`, `created_at`. Indexes per existing schema (`created_at desc`, `acknowledged, created_at desc`, `model_agent_run_id, created_at desc`).
- `jev_logs`: PK `id bigint generated by default as identity`; columns `created_at timestamptz`, `combo_name`, `router_model`, `choice`, `confidence double precision`, `latency_ms integer`, `status integer`, `error text`, `request jsonb`, `response jsonb`. Migration preserves legacy integer `id` explicitly, then advances identity sequence past max(id) so new runtime rows do not collide; reruns upsert by `id`. Retention 30 days (configurable).

### `kv` thought signatures (stays SQLite)
- Table `kv(scope, key, value)` unchanged. Scope `gemini_thought_signatures` entries have `signature`, `family`, `createdAt`, `expiresAt`.
- Cleanup: remove entries with `expiresAt <= now` (observed 9,524/9,574 expired) and cap persisted count to existing 10,000; run in migration cleanup + startup/maintenance hook.

---

## Migration / Operational Tables (SQLite)

### `storage_outbox` (new migration `019-storage-offload.js`)
- Purpose: durable resync queue for durable-fallback entities when remote write fails; avoids silent loss.
- Columns:
  - `id INTEGER PRIMARY KEY AUTOINCREMENT`
  - `entity TEXT NOT NULL` (logical entity name)
  - `op TEXT NOT NULL` (`upsert` or `rpc`)
  - `row_key TEXT NOT NULL` (logical id/dedupe key)
  - `payload TEXT NOT NULL` (JSON row/payload)
  - `attempts INTEGER NOT NULL DEFAULT 0`
  - `next_retry_at TEXT NOT NULL`
  - `last_error TEXT`
  - `created_at TEXT NOT NULL`
  - `updated_at TEXT NOT NULL`
- Unique index `(entity, op, row_key)` coalesces repeated failures to the latest payload. Durable fallback rows are stored as absolute state/bucket snapshots in their normal SQLite tables keyed by logical PK (e.g., hourly bucket PK, `date_key`, `totalRequestsLifetime`), with `row_key` = that logical PK; usage events use `row_key` = `dedupe_key` and `op='record_usage'` so retries are idempotent. Resync merges absolute values via upsert/RPC; it never replays raw increment deltas that could double count.
- Worker: background `flushStorageOutbox()` + observability queue drain with exponential backoff, started from `src/instrumentation.js` via `src/lib/db/storage/worker.js`; on success delete/mark done; on max attempts keep pending + expose health count (never drop durable data silently).

### `storageMigrationState` / `_meta`
- Use existing `_meta` key/value store: keys `heavyMigration:<entity>` hold JSON `{cursor, processed, copied, skipped, failed, status, updatedAt}`; global key `heavyMigration:summary` for last run/verify result. No new cursor table required unless query convenience desired; implementation may add `storage_migration_state` if easier but must be documented in tasks.

### Duplicate Supabase table consolidation map
- `agentMemories` (103 legacy rows) → `agent_memories` (already 538; merge missing IDs, verify, then archive/drop old).
- `jevHourly` → `jev_hourly` (both currently 893 rows; verify parity/dedupe by instance_id/hour/combo_name then drop camel table).
- `jevBreakerEvents` → `jev_breaker_events` (both 8 rows; verify/dedupe then drop camel).
- `mcpCallHourly` → `mcp_call_hourly` (camel currently empty; ensure canonical table + RPC).
- `usageHistory`/`usageDaily` camel tables on Supabase are empty; after confirming empty (or migrating any rows), archive/drop them because canonical names are `usage_history`/`usage_daily`. `codeModeRuns` is out of scope for this feature: do not rename/drop it (leave untouched).
- Archive approach: create backup table `<old>_archive_049` (or dump JSON to operator storage) before dropping; only after row-count/checksum verification. Never merge/drop without verified backup.
