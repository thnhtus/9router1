-- 049 duplicate-table consolidation (verification/backup guarded; run only after migration verify + confirmation).
-- Archives legacy camelCase tables, merges missing rows into canonical snake_case tables, then leaves drops explicit.

do $$
begin
  if to_regclass('public."agentMemories"') is not null then
    create table if not exists public.agent_memories_archive_049 as select * from public."agentMemories" where false;
    insert into public.agent_memories_archive_049 select * from public."agentMemories";
    insert into public.agent_memories(id, owner_type, owner_id, type, content, metadata, embedding, confidence, importance, version, created_at, updated_at, last_accessed_at, expires_at)
    select id, owner_type, owner_id, type, content, metadata, embedding, confidence, importance, version, created_at, updated_at, last_accessed_at, expires_at
    from public."agentMemories" on conflict (id) do nothing;
  end if;

  if to_regclass('public."jevHourly"') is not null then
    create table if not exists public.jev_hourly_archive_049 as select * from public."jevHourly" where false;
    insert into public.jev_hourly_archive_049 select * from public."jevHourly";
    insert into public.jev_hourly(instance_id, hour, combo_name, total, failed, skipped, latency_sum, latency_n, updated_at)
    select instance_id, hour, combo_name, total, failed, skipped, latency_sum, latency_n, updated_at
    from public."jevHourly" on conflict (instance_id, hour, combo_name) do update set total = greatest(public.jev_hourly.total, excluded.total), updated_at = greatest(public.jev_hourly.updated_at, excluded.updated_at);
  end if;

  if to_regclass('public."jevBreakerEvents"') is not null then
    create table if not exists public.jev_breaker_events_archive_049 as select * from public."jevBreakerEvents" where false;
    insert into public.jev_breaker_events_archive_049 select * from public."jevBreakerEvents";
    insert into public.jev_breaker_events(instance_id, local_id, at, kind, fail_streak, reason, until)
    select instance_id, local_id::text, at, kind, fail_streak, reason, null
    from public."jevBreakerEvents" on conflict (instance_id, local_id) do nothing;
  end if;

  if to_regclass('public."mcpCallHourly"') is not null then
    create table if not exists public.mcp_call_hourly_archive_049 as select * from public."mcpCallHourly" where false;
    insert into public.mcp_call_hourly_archive_049 select * from public."mcpCallHourly";
    insert into public.mcp_call_hourly(hour, server, tool, source, calls)
    select hour, server, tool, source, calls from public."mcpCallHourly" on conflict (hour, server, tool, source) do update set calls = greatest(public.mcp_call_hourly.calls, excluded.calls);
  end if;

  -- Empty camel usage tables are archived only; confirm zero rows before any drop in a separate operator-approved step.
  if to_regclass('public."usageHistory"') is not null then
    create table if not exists public.usage_history_archive_049 as select * from public."usageHistory" where false;
  end if;
  if to_regclass('public."usageDaily"') is not null then
    create table if not exists public.usage_daily_archive_049 as select * from public."usageDaily" where false;
  end if;
end $$;

-- Operator-approved drop step (do not run until above parity verified and archives exist):
-- drop table if exists public."agentMemories";
-- drop table if exists public."jevHourly";
-- drop table if exists public."jevBreakerEvents";
-- drop table if exists public."mcpCallHourly";
-- drop table if exists public."usageHistory";
-- drop table if exists public."usageDaily";
-- codeModeRuns is out of scope for 049 and must remain untouched.
