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
import { supabaseEnabled, supabaseGet, supabaseRpc } from "../supabaseRest.js";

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
export function bumpMcpCalls(calls, { source = SOURCE_HUB } = {}) {
  if (!calls?.size) return;
  const hour = hourOf();
  const rows = [...calls.entries()].map(([k, n]) => {
    const [server, tool = ""] = k.split("\n");
    return [hour, server, tool, source, n];
  });
  if (isPostgresEnabled()) {
    (async () => {
      for (const [h, server, tool, src, n] of rows) {
        await pgQuery(
          `INSERT INTO "mcpCallHourly"(hour, server, tool, source, calls) VALUES($1,$2,$3,$4,$5)
           ON CONFLICT(hour, server, tool, source) DO UPDATE SET calls = "mcpCallHourly".calls + EXCLUDED.calls`,
          [h, server, tool, src, n],
        );
      }
    })().catch((err) => logFailure("postgres", err));
    return;
  }
  if (supabaseEnabled()) {
    // Atomic increment via the mcp_call_hourly_inc RPC (see scripts/supabase/mcp-call-hourly.sql):
    // REST upsert would overwrite `calls` with the incoming count instead of adding.
    (async () => {
      for (const [h, server, tool, src, n] of rows) {
        await supabaseRpc("mcp_call_hourly_inc", {
          p_hour: h, p_server: server, p_tool: tool, p_source: src, p_calls: n,
        });
      }
    })().catch((err) => logFailure("supabase", err));
    return;
  }
  getAdapter().then((a) => {
    a.transaction(() => {
      for (const [h, server, tool, src, n] of rows) {
        a.run(
          `INSERT INTO mcpCallHourly(hour, server, tool, source, calls) VALUES(?,?,?,?,?)
           ON CONFLICT(hour, server, tool, source) DO UPDATE SET calls = calls + excluded.calls`,
          [h, server, tool, src, n],
        );
      }
    });
  }).catch((err) => logFailure("sqlite", err));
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
