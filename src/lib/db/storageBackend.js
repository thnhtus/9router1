// Per-table storage backend selection + health for heavy/append-only tables.
// Priority: Postgres (DATABASE_URL) > Supabase REST (JEV_SUPABASE_URL) > SQLite.
// Fail-open: health checks never throw.

import { isPostgresEnabled, getPostgresHealth } from "./postgres.js";
import { supabaseEnabled } from "./supabaseRest.js";

const HEAVY_TABLES = new Set([
  "jevLogs", "jevHourly", "jevBreakerEvents",
  "agentMemories", "mcpCalls", "usage", "codeModeRuns",
]);

// transactional tables must stay on SQLite
const TRANSACTIONAL_TABLES = new Set([
  "settings", "providers", "keys", "combos", "users", "mcpServers",
  "providerNodes", "tags", "models",
]);

export function isHeavyTable(table) {
  return HEAVY_TABLES.has(table);
}

export function isTransactionalTable(table) {
  return TRANSACTIONAL_TABLES.has(table);
}

export function backendFor(table) {
  if (isTransactionalTable(table)) return "sqlite";
  if (isPostgresEnabled()) return "postgres";
  if (supabaseEnabled()) return "supabase";
  return "sqlite";
}

export function allBackends() {
  const out = {};
  for (const t of HEAVY_TABLES) out[t] = backendFor(t);
  return out;
}

export async function health() {
  const pg = getPostgresHealth();
  return {
    postgres: { enabled: isPostgresEnabled(), healthy: pg.healthy, error: pg.error },
    supabase: { enabled: supabaseEnabled() },
    sqlite: { enabled: true },
    heavyTables: allBackends(),
  };
}

const storageBackend = { isHeavyTable, isTransactionalTable, backendFor, allBackends, health };
export default storageBackend;
