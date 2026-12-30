// Hourly MCP tool-call counters (see mcpCallHourly in schema.js). Kept forever,
// small rows, so stats survive restarts.
//
// Two recorders write here, and `source` keeps them apart so one call is never
// counted twice:
//   source="hub"   real calls the Hub forwarded upstream (exact, incl. Code Mode)
//   source="proxy" MCP tool calls a model *asked for* in its output (LLM proxy
//                  only sees the tool name, not whether it ran)
// Dashboard totals/columns read "hub"; "proxy" stays queryable for diagnostics.
//
// Writes are fire-and-forget (stats must never break the response path) but
// failures are logged with a throttle instead of being swallowed silently.

import { getAdapter } from "../driver.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled, supabaseGet } from "../supabaseRest.js";
import { isBackendBackedOff, markBackendError, markBackendSuccess } from "../storage/resolver.js";
import { enqueueOutbox, registerOutboxHandler } from "../storage/outbox.js";
import { counterRemoteAvailable, counterRemoteEnv } from "../storage/hourlyCounter.js";
import { supaRpc } from "../storage/remote.js";

export const SOURCE_HUB = "hub";
export const SOURCE_PROXY = "proxy";

const hourOf = (ms = Date.now()) => new Date(Math.floor(ms / 3600000) * 3600000).toISOString();

const LOG_WINDOW_MS = 5 * 60 * 1000;
const lastLogged = new Map();
function logFailure(where, err) {
  const now = Date.now();
  if (now - (lastLogged.get(where) || 0) < LOG_WINDOW_MS) return;
  lastLogged.set(where, now);
  console.warn(`[mcpCalls] ${where} write failed (${err?.message || err})`);
}

/**
 * Persist MCP calls collected from one response.
 * @param {Map<string, number>} calls keyed `"server\ntool"` → count
 * @param {{ source?: "hub" | "proxy" }} opts
 */
const ENTITY = "mcpCallHourly";
async function sendRemoteInc(row) {
  if (isPostgresEnabled() && !isBackendBackedOff(ENTITY, "postgres")) {
    try {
      const res = await pgQuery(
        `INSERT INTO "mcpCallHourly"(hour, server, tool, source, calls) VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(hour, server, tool, source) DO UPDATE SET calls = "mcpCallHourly".calls + EXCLUDED.calls`,
        [row.hour, row.server, row.tool, row.source, row.calls],
      );
      if (!res) throw new Error("postgres mcpCallHourly write failed");
      markBackendSuccess(ENTITY, "postgres");
      return;
    } catch (err) {
      markBackendError(ENTITY, "postgres", err);
      if (!supabaseEnabled()) throw err;
    }
  }
  if (supabaseEnabled()) {
    await supaRpc(ENTITY, "mcp_call_hourly_inc", {
      p_hour: row.hour, p_server: row.server, p_tool: row.tool, p_source: row.source, p_calls: row.calls,
    });
    return;
  }
  throw new Error("no remote backend configured");
}
registerOutboxHandler(ENTITY, async (payload) => { await sendRemoteInc(payload); });

function writeSqliteInc(rows) {
  return getAdapter().then((a) => {
    a.transaction(() => {
      for (const r of rows) {
        a.run(
          `INSERT INTO mcpCallHourly(hour, server, tool, source, calls) VALUES(?,?,?,?,?)
           ON CONFLICT(hour, server, tool, source) DO UPDATE SET calls = calls + excluded.calls`,
          [r.hour, r.server, r.tool, r.source, r.calls],
        );
      }
    });
  }).catch((err) => logFailure("sqlite", err));
}

export function bumpMcpCalls(calls, { source = SOURCE_HUB } = {}) {
  if (!calls?.size) return;
  const hour = hourOf();
  const rows = [...calls.entries()].map(([k, n]) => {
    const [server, tool = ""] = k.split("\n");
    return { hour, server, tool, source, calls: Number(n) || 0 };
  });
  if (counterRemoteEnv()) {
    const fallback = async (err) => {
      if (err) markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", err);
      await writeSqliteInc(rows);
      await Promise.all(rows.map((payload) => enqueueOutbox({
        entity: ENTITY, op: "inc",
        rowKey: `${hour}|${payload.server}|${payload.tool}|${payload.source}|${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        payload,
      }).catch(() => {})));
    };
    if (!counterRemoteAvailable(ENTITY)) { fallback(null); return; }
    (async () => {
      for (const row of rows) await sendRemoteInc(row);
    })().catch((err) => fallback(err));
    return;
  }
  writeSqliteInc(rows);
}

/**
 * Total calls per server over the last `hours` whole-hour buckets (current included).
 * @param {number} hours
 * @param {{ source?: string | null }} opts source filter; null = every recorder
 */
export async function mcpCallsByServer(hours = 24, { source = SOURCE_HUB } = {}) {
  const h = Math.min(Math.max(Number(hours) || 24, 1), 24 * 90);
  const since = hourOf(Date.now() - (h - 1) * 3600000);
  const src = source || null;

  // The write path picks one backend, but rows written before the backend
  // changed live in the others, so read all of them, hour by hour. For an
  // (hour, server) bucket present in several backends keep the largest count
  // instead of summing: overlapping copies are the same calls, while disjoint
  // hour ranges (a backend switch mid-window) still add up.
  const byHourServer = new Map(); // `hour\nserver` → calls
  const add = (rows) => {
    for (const r of rows || []) {
      const key = `${r.hour}\n${r.server}`;
      const n = Number(r.calls) || 0;
      if (n > (byHourServer.get(key) || 0)) byHourServer.set(key, n);
    }
  };

  if (isPostgresEnabled()) {
    try {
      const res = src
        ? await pgQuery(
          `SELECT hour, server, SUM(calls) AS calls FROM "mcpCallHourly" WHERE hour >= $1 AND source = $2 GROUP BY hour, server`,
          [since, src],
        )
        : await pgQuery(
          `SELECT hour, server, SUM(calls) AS calls FROM "mcpCallHourly" WHERE hour >= $1 GROUP BY hour, server`,
          [since],
        );
      if (res?.rows) add(res.rows);
    } catch {
      // fall through to the other backends
    }
  }
  if (supabaseEnabled()) {
    try {
      const filter = `select=hour,server,calls&hour=gte.${encodeURIComponent(since)}${src ? `&source=eq.${encodeURIComponent(src)}` : ""}`;
      const rows = await supabaseGet("mcp_call_hourly", filter);
      if (Array.isArray(rows)) add(rows);
    } catch {
      // fall through
    }
  }
  try {
    const a = await getAdapter();
    const rows = src
      ? a.all(
        `SELECT hour, server, SUM(calls) AS calls FROM mcpCallHourly WHERE hour >= ? AND source = ? GROUP BY hour, server`,
        [since, src],
      )
      : a.all(
        `SELECT hour, server, SUM(calls) AS calls FROM mcpCallHourly WHERE hour >= ? GROUP BY hour, server`,
        [since],
      );
    add(rows);
  } catch {
    // SQLite is the last backend; nothing left to fall back to.
  }

  const out = {};
  for (const [key, n] of byHourServer) {
    const server = key.slice(key.indexOf("\n") + 1);
    out[server] = (out[server] || 0) + n;
  }
  return out;
}
