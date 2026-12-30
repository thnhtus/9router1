-- Spec 052: Supabase Free Tier Utilization
-- 1. Create private Storage buckets `archives` and `backups`
-- 2. Create idempotent RPC `public.cleanup_tier1_retention(...)` for Tier 1 retention cleanup
-- 3. Optional pg_cron schedule (uncomment after enabling pg_cron extension)

-- ---------------------------------------------------------------------------
-- 1. Private Storage Buckets (safe / idempotent)
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('archives', 'archives', false, 52428800, ARRAY['application/gzip', 'application/octet-stream']),
  ('backups', 'backups', false, 52428800, ARRAY['application/gzip', 'application/octet-stream'])
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- 2. Tier 1 Retention Cleanup RPC
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cleanup_tier1_retention(
  p_dry_run boolean DEFAULT false,
  p_trigger_event_days integer DEFAULT 14,
  p_alert_days integer DEFAULT 14,
  p_workflow_run_days integer DEFAULT 14,
  p_workflow_run_max integer DEFAULT 500,
  p_combo_trace_max integer DEFAULT 100
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted_triggers integer := 0;
  v_deleted_alerts integer := 0;
  v_deleted_runs integer := 0;
  v_deleted_traces integer := 0;
  v_cutoff_triggers timestamptz := now() - make_interval(days => GREATEST(1, p_trigger_event_days));
  v_cutoff_alerts timestamptz := now() - make_interval(days => GREATEST(1, p_alert_days));
  v_cutoff_runs timestamptz := now() - make_interval(days => GREATEST(1, p_workflow_run_days));
  v_db_size bigint := 0;
BEGIN
  -- agent_workflow_trigger_events
  IF to_regclass('public.agent_workflow_trigger_events') IS NOT NULL THEN
    IF p_dry_run THEN
      SELECT count(*)::int INTO v_deleted_triggers
      FROM public.agent_workflow_trigger_events
      WHERE created_at < v_cutoff_triggers;
    ELSE
      WITH del AS (
        DELETE FROM public.agent_workflow_trigger_events
        WHERE created_at < v_cutoff_triggers
        RETURNING 1
      )
      SELECT count(*)::int INTO v_deleted_triggers FROM del;
    END IF;
  END IF;

  -- delegation_alerts
  IF to_regclass('public.delegation_alerts') IS NOT NULL THEN
    IF p_dry_run THEN
      SELECT count(*)::int INTO v_deleted_alerts
      FROM public.delegation_alerts
      WHERE created_at < v_cutoff_alerts;
    ELSE
      WITH del AS (
        DELETE FROM public.delegation_alerts
        WHERE created_at < v_cutoff_alerts
        RETURNING 1
      )
      SELECT count(*)::int INTO v_deleted_alerts FROM del;
    END IF;
  END IF;

  -- agent_workflow_runs (older than N days OR beyond latest max rows)
  IF to_regclass('public.agent_workflow_runs') IS NOT NULL THEN
    IF p_dry_run THEN
      SELECT count(*)::int INTO v_deleted_runs
      FROM public.agent_workflow_runs r
      WHERE r.created_at < v_cutoff_runs
         OR r.id IN (
           SELECT id FROM public.agent_workflow_runs
           ORDER BY created_at DESC
           OFFSET GREATEST(1, p_workflow_run_max)
         );
    ELSE
      WITH del AS (
        DELETE FROM public.agent_workflow_runs r
        WHERE r.created_at < v_cutoff_runs
           OR r.id IN (
             SELECT id FROM public.agent_workflow_runs
             ORDER BY created_at DESC
             OFFSET GREATEST(1, p_workflow_run_max)
           )
        RETURNING 1
      )
      SELECT count(*)::int INTO v_deleted_runs FROM del;
    END IF;
  END IF;

  -- combo_traces (keep latest p_combo_trace_max rows; uses started_at bigint)
  IF to_regclass('public.combo_traces') IS NOT NULL THEN
    IF p_dry_run THEN
      SELECT count(*)::int INTO v_deleted_traces
      FROM public.combo_traces
      WHERE id IN (
        SELECT id FROM public.combo_traces
        ORDER BY started_at DESC NULLS LAST, id DESC
        OFFSET GREATEST(1, p_combo_trace_max)
      );
    ELSE
      WITH del AS (
        DELETE FROM public.combo_traces
        WHERE id IN (
          SELECT id FROM public.combo_traces
          ORDER BY started_at DESC NULLS LAST, id DESC
          OFFSET GREATEST(1, p_combo_trace_max)
        )
        RETURNING 1
      )
      SELECT count(*)::int INTO v_deleted_traces FROM del;
    END IF;
  END IF;

  SELECT pg_database_size(current_database()) INTO v_db_size;

  RETURN jsonb_build_object(
    'ok', true,
    'dryRun', p_dry_run,
    'deleted', jsonb_build_object(
      'agent_workflow_trigger_events', v_deleted_triggers,
      'delegation_alerts', v_deleted_alerts,
      'agent_workflow_runs', v_deleted_runs,
      'combo_traces', v_deleted_traces
    ),
    'dbSizeBytes', v_db_size,
    'checkedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_tier1_retention(boolean, integer, integer, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_tier1_retention(boolean, integer, integer, integer, integer, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Optional pg_cron Schedule (Option A - recommended)
-- Run after: CREATE EXTENSION IF NOT EXISTS pg_cron;
-- ---------------------------------------------------------------------------
-- SELECT cron.schedule(
--   'tier1-retention-daily',
--   '15 3 * * *',
--   $$SELECT public.cleanup_tier1_retention(false, 14, 14, 14, 500, 100);$$
-- );
