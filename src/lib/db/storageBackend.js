// Per-entity storage routing + honest health telemetry.
// Priority: Postgres (DATABASE_URL) > Supabase REST (JEV_SUPABASE_URL) > Cloudflare D1 > SQLite.
// Fail-open: health checks never throw.

import fs from "node:fs";
import { isPostgresEnabled, getPostgresHealth } from "./postgres.js";
import { supabaseEnabled } from "./supabaseRest.js";
import { DATA_FILE } from "./paths.js";
import { ENTITIES, ENTITY_ALIASES } from "./storage/entities.js";
import { getResolverHealth, entityTelemetry } from "./storage/resolver.js";
import { observabilityStats } from "./storage/observabilityQueue.js";
import { pendingOutbox } from "./storage/outbox.js";
import { getMigrationStatus } from "./storage/migrationStatus.js";
import { getArchiveStatus } from "./storage/archiveWorker.js";
import { getBackupStatus } from "./storage/backupWorker.js";

const HEAVY_TABLES = new Set(Object.keys(ENTITIES));

const TRANSACTIONAL_TABLES = new Set([
  "settings", "providers", "keys", "combos", "users", "mcpServers",
  "providerNodes", "tags", "models",
]);

export function isHeavyTable(table) {
  return HEAVY_TABLES.has(table) || Object.prototype.hasOwnProperty.call(ENTITY_ALIASES, table);
}
export function isTransactionalTable(table) {
  return TRANSACTIONAL_TABLES.has(table);
}

export function backendFor(entity) {
  if (isTransactionalTable(entity)) return "sqlite";
  if (!isHeavyTable(entity)) return "sqlite";
  const name = ENTITIES[entity] ? entity : ENTITY_ALIASES[entity];
  if (!ENTITIES[name]) return "sqlite";
  const { resolveBackend } = getResolver();
  return resolveBackend(name);
}

// Avoid top-level cycle concerns by reading helpers lazily where needed.
import * as resolverMod from "./storage/resolver.js";
function getResolver() { return resolverMod; }

export function allBackends() {
  const out = {};
  for (const t of ENTITIES ? Object.keys(ENTITIES) : []) out[t] = backendFor(t);
  for (const [alias, canonical] of Object.entries(ENTITY_ALIASES)) {
    if (ENTITIES[canonical]) out[alias] = backendFor(canonical);
  }
  return out;
}

async function safePending(entity) {
  try { return await pendingOutbox(entity); } catch { return 0; }
}

export async function health() {
  const base = getResolverHealth();
  const entities = {};
  for (const name of Object.keys(ENTITIES)) {
    let outboxPending = 0;
    const fallback = ENTITIES[name].fallback;
    if (fallback === "durable_sqlite_outbox") outboxPending = await safePending(name);
    entities[name] = { ...entityTelemetry(name), ...observabilityStats(name), outboxPending };
  }
  let fileBytes = 0;
  try { fileBytes = fs.statSync(DATA_FILE).size; } catch {}
  let migration;
  try { migration = await getMigrationStatus(); } catch { migration = { status: "not_started", lastRunAt: null, lastVerifyAt: null, entities: {} }; }
  let archive;
  try { archive = await getArchiveStatus(); } catch { archive = { enabled: false, storageConfigured: false, lastRunAt: null, lastError: null, totalArchivedBytes: 0, objectCount: 0 }; }
  let backup;
  try { backup = await getBackupStatus(); } catch { backup = { enabled: false, storageConfigured: false, encrypted: false, keep: 7, backupCount: 0, totalBackupBytes: 0, lastRunAt: null, lastError: null }; }
  const heavyTables = allBackends();
  return {
    postgres: base.postgres,
    supabase: base.supabase,
    d1: base.d1,
    sqlite: { ...base.sqlite, fileBytes },
    offload: base.offload,
    archive,
    backup,
    entities,
    migration,
    heavyTables,
  };
}

const storageBackend = { isHeavyTable, isTransactionalTable, backendFor, allBackends, health };
export default storageBackend;
