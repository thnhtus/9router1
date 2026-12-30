# Contract: Supabase storage schema & RPC

**Feature**: `049-postgres-storage-offload`
**Target**: existing Supabase project (`JEV_SUPABASE_URL` / `JEV_SUPABASE_SECRET_KEY`); direct Postgres (`DATABASE_URL`) follows the existing camelCase tables in `src/lib/db/postgres.js` with equivalent semantics.

## Canonical tables (PostgREST path `/rest/v1/<name>`)

See `../data-model.md` for full column/type/retention details. Required canonical names:

- `request_details`
- `model_agent_runs`
- `combo_traces`
- `usage_history`
- `usage_daily`
- `app_meta`
- `token_saver_hourly`
- `prompt_instruction_hourly`
- `skill_pick_hourly`
- `mcp_call_hourly`
- `jev_hourly` (canonicalize existing `jevHourly`; PK `(instance_id,hour,combo_name)`, columns `total,failed,skipped,latency_sum,latency_n,updated_at`)
- `jev_breaker_events` (canonicalize existing `jevBreakerEvents`; PK `(instance_id,local_id)`, columns `at,kind,fail_streak,reason,until`)
- `agent_workflow_trigger_events`
- `agent_workflow_runs`
- `agent_runs`
- `agent_run_interventions`
- `delegation_alerts`
- `jev_logs`

All client row writes are `snake_case` columns mapped from logical camelCase row shapes. Upserts use `Prefer: resolution=merge-duplicates` + explicit `on_conflict` primary key. No writes to duplicate camelCase tables.

## RPC: `record_usage`

One transaction per request; direct equivalent implemented in a Postgres transaction when `DATABASE_URL` is set.

```sql
record_usage(
  p_dedupe_key text,
  p_timestamp timestamptz,
  p_provider text,
  p_model text,
  p_connection_id text,
  p_api_key text,
  p_endpoint text,
  p_prompt_tokens integer,
  p_completion_tokens integer,
  p_cost double precision,
  p_status text,
  p_tokens jsonb,
  p_meta jsonb,
  p_combo text,
  p_trace_id text,
  p_date_key text
) returns jsonb
```

Guarantees:
1. If a row with `p_dedupe_key` exists: do not insert; update `endpoint` if existing endpoint is null and incoming non-null; return `{inserted:false, id, totalRequestsLifetime}`.
2. Else insert `usage_history`.
3. Update `usage_daily` for `p_date_key` atomically in SQL (aggregate requests, prompt/completion tokens, cost, and nested provider/model/combo/account/apiKey/endpoint maps) — never read-modify-write from the client.
4. Increment `app_meta` key `totalRequestsLifetime` by 1 in the same transaction.
5. Any SQL error rolls back all four steps; caller may fallback per storage policy.

## RPC: atomic hourly counters

- `mcp_call_hourly_inc(p_hour text, p_server text, p_tool text, p_source text, p_calls integer) returns void` — exists in `scripts/supabase/mcp-call-hourly.sql`, must be applied to project; insert/upsert increments `calls` by `greatest(p_calls,0)`.
- `token_saver_hourly_inc(p_hour text, p_level text, p_deltas jsonb) returns void` — atomically increments `total` and all token-saver delta fields; missing fields treated as 0.
- `prompt_instruction_hourly_inc(p_hour text, p_instruction_id text, p_count integer default 1) returns void`.
- `skill_pick_hourly_inc(p_hour text, p_source text, p_skill text, p_picks integer default 0, p_requests integer default 0, p_with_skill integer default 0) returns void`.
- `jev_hourly_inc(p_instance_id text, p_hour text, p_combo_name text, p_total integer default 0, p_failed integer default 0, p_skipped integer default 0, p_latency_sum integer default 0, p_latency_n integer default 0) returns void` — atomic upsert increment on PK `(instance_id,hour,combo_name)` and set `updated_at=now()`. Breaker events are immutable absolute rows inserted via REST with `Prefer: resolution=ignore-duplicates` on PK `(instance_id,local_id)`.

Security: functions use fixed `search_path = public` and `security definer` as appropriate (matching existing RPC style); no dynamic SQL/table names from arguments. Only service-role key (server side) can call: apply `revoke execute on function ... from public, anon, authenticated; grant execute to service_role` for each RPC; tables use service-role/server access only (consistent existing project RLS posture).

## Migration merge contract

- Migration writes absolute rows via upsert/merge (`resolution=merge-duplicates`) with deterministic IDs/`dedupe_key`; it MUST NOT call increment RPCs.
- For `usage_history`, migration computes `dedupe_key` from legacy fields before insert so reruns no-op.
- For `combo_traces`, migration normalizes `started_at` to epoch ms bigint, selects the latest 100 valid rows, and inserts deterministic `id` values (no separate dedupe column).
- For `jev_logs`, migration preserves legacy integer `id` and advances the identity sequence past `max(id)` after copy; reruns upsert by `id`.
- For hourly tables (including `jev_hourly`/`jev_breaker_events`), migration merges by PK overwriting values (absolute counts), never adds/increments. Legacy `jev_hourly` rows use `instance_id` from the existing runtime identity helper; `jev_breaker_events` migrates `until` as well.
- `lifetimeCounter` migration reads SQLite `_meta` key `totalRequestsLifetime` and writes canonical `app_meta` (or direct-PG `"appMeta"`) using max/source value; it never calls `record_usage` RPC during copy.

## Direct Postgres mapping

When `DATABASE_URL` direct Postgres is configured, repos and migration target legacy quoted camelCase tables (`"requestDetails"`, `"modelAgentRuns"`, `"comboTraces"`, `"usageHistory"`, `"agentWorkflowTriggerEvents"`, etc.) with the same columns; `"usageHistory"` has added `dedupe_key` useful for idempotent migration/transactional writes. Supabase REST always uses canonical snake_case tables/columns.

## Error semantics

- 404/missing table/RPC is a configuration error: log with table/RPC name and backend, surface in `/api/health` lastError; resolver caches the configuration failure with backoff so requests do not loop 404-per-call; repos follow tiered fallback (`durable_sqlite_outbox` or `bounded_memory_queue`) and never fail chat requests.
- 409/23505 unique violation on idempotent dedupe is treated as success/no-op.
- Remote writes have timeout (existing 15s REST default) and do not block observability hot path; accounting awaits transactional result (or fallback) but request still completes on storage failure.
