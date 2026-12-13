-- Supabase (PostgREST) side of the MCP call counter.
-- Apply once in the Supabase SQL editor (project used by JEV_SUPABASE_URL).
-- Mirrors src/lib/db/repos/mcpCallRepo.js and src/lib/db/schema.js.

create table if not exists public.mcp_call_hourly (
  hour text not null,
  server text not null,
  tool text not null default '',
  source text not null default 'hub',   -- 'hub' = real forwarded calls, 'proxy' = model-output estimate
  calls integer not null default 0,
  primary key (hour, server, tool, source)
);

-- Existing installs: add the column, then widen the primary key so both
-- recorders can share an hour/server/tool bucket.
alter table public.mcp_call_hourly add column if not exists source text not null default 'hub';
alter table public.mcp_call_hourly drop constraint if exists mcp_call_hourly_pkey;
alter table public.mcp_call_hourly add primary key (hour, server, tool, source);

-- Atomic increment. A REST upsert (Prefer: resolution=merge-duplicates) would
-- overwrite `calls` with the incoming count instead of adding to it.
create or replace function public.mcp_call_hourly_inc(
  p_hour text,
  p_server text,
  p_tool text,
  p_source text,
  p_calls integer
) returns void
language sql
as $$
  insert into public.mcp_call_hourly(hour, server, tool, source, calls)
  values (p_hour, p_server, coalesce(nullif(p_tool, ''), ''), coalesce(nullif(p_source, ''), 'hub'), greatest(p_calls, 0))
  on conflict (hour, server, tool, source)
  do update set calls = public.mcp_call_hourly.calls + excluded.calls;
$$;
