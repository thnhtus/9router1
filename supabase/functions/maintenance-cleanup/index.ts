// Supabase Edge Function: maintenance-cleanup (spec 052)
// Protected by `x-cron-secret` header matching env `CRON_SECRET`.
// Performs Tier 1 retention cleanup via RPC `public.cleanup_tier1_retention`
// and serves as a daily keep-alive ping against Supabase Free 7-day pause.

import { createClient } from "jsr:@supabase/supabase-js@2";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return json({ ok: false, error: "Method not allowed" }, 405);
  }

  const expectedSecret = Deno.env.get("CRON_SECRET") || "";
  const providedSecret = req.headers.get("x-cron-secret") || "";
  if (!expectedSecret || !providedSecret || !timingSafeEqual(expectedSecret, providedSecret)) {
    return json({ ok: false, error: "Unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceKey) {
    return json({ ok: false, error: "Missing Supabase env configuration" }, 500);
  }

  let body: Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text.trim()) body = JSON.parse(text);
  } catch {
    return json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const client = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const rpcArgs = {
    p_dry_run: Boolean(body.dryRun),
    p_trigger_event_days: Number(body.triggerEventDays ?? 14),
    p_alert_days: Number(body.alertDays ?? 14),
    p_workflow_run_days: Number(body.workflowRunDays ?? 14),
    p_workflow_run_max: Number(body.workflowRunMax ?? 500),
    p_combo_trace_max: Number(body.comboTraceMax ?? 100),
  };

  const { data, error } = await client.rpc("cleanup_tier1_retention", rpcArgs);
  if (error) {
    return json({ ok: false, error: error.message }, 500);
  }

  return json(data ?? { ok: true, checkedAt: new Date().toISOString() }, 200);
});
