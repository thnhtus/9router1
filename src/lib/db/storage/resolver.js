import { isPostgresEnabled, getPostgresHealth } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { d1Enabled, getD1Health } from "../d1Rest.js";
import { ENTITIES, TIER, entityConfig } from "./entities.js";

const CONFIG_BACKOFF_MS = Number(process.env.STORAGE_CONFIG_BACKOFF_MS || 60_000);
const CONN_BACKOFF_MS = Number(process.env.STORAGE_CONN_BACKOFF_MS || 30_000);

function freshState() {
  return { entities: {}, unhealthyUntil: {} };
}
const state = globalThis.__storageOffloadState || (globalThis.__storageOffloadState = freshState());

export function resetStorageState() {
  state.entities = {};
  state.unhealthyUntil = {};
}

export function isOffloadEnabled() {
  const v = process.env.STORAGE_OFFLOAD_ENABLED;
  return !(v === "false" || v === "0" || v === "off");
}

function isTruthEnv(v) {
  return v === "true" || v === "1" || v === "on";
}

export function isHeavyOffloadEnabled(entity) {
  if (isTruthEnv(process.env.STORAGE_OFFLOAD_HEAVY)) return true;
  if (!entity) return false;
  const snake = String(entity).replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
  return isTruthEnv(process.env[`STORAGE_OFFLOAD_${snake}`]);
}

function isConfigError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  const status = Number(err?.status || 0);
  return status === 404 || status === 400 || /404|pgrst|does not exist|not found|invalid schema|no function|relation/.test(msg);
}

function isConnectionError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  const code = String(err?.code || "").toLowerCase();
  const status = Number(err?.status || 0);
  return status === 429 || status >= 500 || /enotfound|econnrefused|etimedout|econnreset|ehostunreach|enetunreach|eai_again|timeout|write failed|connection terminated|socket hang up/.test(`${code} ${msg}`);
}

export function markBackendError(entity, backend, err) {
  const now = Date.now();
  const rec = (state.entities[entity] ||= {
    backend, fallbackPolicy: entityConfig(entity)?.fallback || "durable_sqlite_outbox",
    healthy: true, lastError: null, lastErrorAt: null, lastSuccessAt: null, fallbackCount: 0,
  });
  rec.healthy = false;
  rec.lastError = String(err?.message || err || "unknown error").slice(0, 300);
  rec.lastErrorAt = new Date(now).toISOString();
  rec.fallbackCount = (rec.fallbackCount || 0) + 1;
  const key = `${entity}:${backend}`;
  if (isConfigError(err)) {
    const backoff = Number.isFinite(CONFIG_BACKOFF_MS) ? CONFIG_BACKOFF_MS : 60_000;
    state.unhealthyUntil[key] = Math.max(state.unhealthyUntil[key] || 0, now + backoff);
  } else if (isConnectionError(err)) {
    const backoff = Number.isFinite(CONN_BACKOFF_MS) ? CONN_BACKOFF_MS : 30_000;
    state.unhealthyUntil[key] = Math.max(state.unhealthyUntil[key] || 0, now + backoff);
  }
}

export function markBackendSuccess(entity, backend) {
  const rec = (state.entities[entity] ||= {
    backend, fallbackPolicy: entityConfig(entity)?.fallback || "durable_sqlite_outbox",
    healthy: true, lastError: null, lastErrorAt: null, lastSuccessAt: null, fallbackCount: 0,
  });
  rec.backend = backend;
  rec.healthy = true;
  rec.lastError = null;
  rec.lastSuccessAt = new Date().toISOString();
  delete state.unhealthyUntil[`${entity}:${backend}`];
}

export function isBackendBackedOff(entity, backend) {
  return (state.unhealthyUntil[`${entity}:${backend}`] || 0) > Date.now();
}

/** Resolve effective backend for a logical entity. */
export function resolveBackend(entity) {
  if (!isOffloadEnabled()) return "sqlite";
  const cfg = entityConfig(entity);
  if (!cfg) return "sqlite";
  if (cfg.tier === TIER.SQLITE_LOCAL && !isHeavyOffloadEnabled(entity)) return "sqlite";
  if (isPostgresEnabled() && !isBackendBackedOff(entity, "postgres")) return "postgres";
  if (supabaseEnabled() && !isBackendBackedOff(entity, "supabase")) return "supabase";
  // Only route entities to "d1" when explicitly opted in (D1_OFFLOAD_ENABLED=true),
  // preventing repos without d1Remote wiring from misrouting into Supabase branches.
  if (process.env.D1_OFFLOAD_ENABLED === "true" && d1Enabled() && !isBackendBackedOff(entity, "d1")) return "d1";
  return "sqlite";
}

export function physicalTable(entity, backend) {
  const cfg = entityConfig(entity);
  if (!cfg) throw new Error(`Unknown storage entity: ${entity}`);
  return backend === "supabase" || backend === "d1" ? cfg.supabase : cfg.legacy;
}

export function effectiveBackend(entity) {
  const cfg = entityConfig(entity);
  if (!cfg) return "sqlite";
  const backend = resolveBackend(entity);
  const rec = state.entities[entity];
  if (rec) rec.backend = backend;
  return backend;
}

export function entityTelemetry(entity) {
  const cfg = entityConfig(entity) || {};
  const open = isBackendBackedOff(entity, "supabase") || isBackendBackedOff(entity, "postgres") || isBackendBackedOff(entity, "d1");
  const rec = state.entities[entity];
  const backend = entityTelemetryBackend(entity);
  const isLocalTier = cfg.tier === TIER.SQLITE_LOCAL && !isHeavyOffloadEnabled(entity);
  return {
    backend,
    tier: cfg.tier || TIER.POSTGRES_TIER1,
    fallbackPolicy: cfg.fallback || "durable_sqlite_outbox",
    healthy: isLocalTier ? true : (rec ? rec.healthy && !open : !open),
    lastError: rec?.lastError ?? null,
    lastErrorAt: rec?.lastErrorAt ?? null,
    lastSuccessAt: rec?.lastSuccessAt ?? null,
    fallbackCount: rec?.fallbackCount || 0,
    queueDepth: 0,
    queueCapacity: 0,
    outboxPending: 0,
  };
}

function entityTelemetryBackend(entity) {
  return resolveBackend(entity);
}

export function getAllEntityTelemetry() {
  const out = {};
  for (const name of Object.keys(ENTITIES)) out[name] = entityTelemetry(name);
  return out;
}

export function getResolverHealth() {
  const pg = getPostgresHealth();
  return {
    postgres: { enabled: isPostgresEnabled(), healthy: pg.healthy, error: pg.error },
    supabase: { enabled: supabaseEnabled() },
    d1: getD1Health(),
    sqlite: { enabled: true },
    offload: { enabled: isOffloadEnabled(), mode: "auto" },
  };
}

export const __test__ = { CONFIG_BACKOFF_MS, freshState };
