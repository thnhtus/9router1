// Supabase Edge Function: alert-forwarder (spec 052, optional P3)
// Forwards critical jev_breaker_events / delegation_alerts to ALERT_WEBHOOK_URL.
// Protected by `x-cron-secret`, dedupes event IDs in-memory per isolate, never logs webhook URL.

const SEEN_IDS = new Map<string, number>();
const DEDUPE_TTL_MS = 10 * 60 * 1000;
const MAX_SEEN = 500;
const WEBHOOK_TIMEOUT_MS = 8_000;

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

function isDuplicate(id: string): boolean {
  const now = Date.now();
  for (const [k, exp] of SEEN_IDS.entries()) {
    if (exp <= now) SEEN_IDS.delete(k);
  }
  if (SEEN_IDS.has(id)) return true;
  if (SEEN_IDS.size >= MAX_SEEN) {
    const first = SEEN_IDS.keys().next().value;
    if (first) SEEN_IDS.delete(first);
  }
  SEEN_IDS.set(id, now + DEDUPE_TTL_MS);
  return false;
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

  const webhookUrl = Deno.env.get("ALERT_WEBHOOK_URL") || "";
  if (!webhookUrl) {
    return json({ ok: false, error: "ALERT_WEBHOOK_URL not configured" }, 500);
  }

  let event: Record<string, unknown>;
  try {
    event = await req.json();
  } catch {
    return json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const id = String(event.id || "");
  if (!id) {
    return json({ ok: false, error: "Missing event id" }, 400);
  }
  if (isDuplicate(id)) {
    return json({ ok: true, deduped: true, id }, 200);
  }

  const source = String(event.source || "unknown");
  const severity = String(event.severity || "warn");
  const kind = String(event.kind || "alert");
  const summary = String(event.summary || "");
  const at = String(event.at || new Date().toISOString());

  const payload = {
    text: `[${severity.toUpperCase()}] ${source} (${kind}): ${summary} [${at}]`,
    event: { id, source, severity, kind, summary, at },
  };

  let lastStatus = 0;
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
    try {
      const res = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      lastStatus = res.status;
      if (res.ok) {
        return json({ ok: true, forwarded: true, id, status: res.status }, 200);
      }
      lastError = `Webhook returned HTTP ${res.status}`;
      if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Webhook delivery failed";
    } finally {
      clearTimeout(timer);
    }
  }

  return json({ ok: false, forwarded: false, id, status: lastStatus, error: lastError }, 502);
});
