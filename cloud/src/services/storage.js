import * as log from "../utils/logger.js";

// Bounded isolate-level cache for getMachineData (reduces repeated D1 reads within TTL)
const requestCache = new Map();
const CACHE_TTL_MS = 5000;
const DEFAULT_MAX_CACHE_ENTRIES = 200;

function getMaxCacheEntries(env) {
  const n = Number(env?.MAX_CACHE_ENTRIES ?? DEFAULT_MAX_CACHE_ENTRIES);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_CACHE_ENTRIES;
}

function pruneCache(now, maxEntries) {
  for (const [key, entry] of requestCache) {
    if (now - entry.timestamp >= CACHE_TTL_MS) {
      requestCache.delete(key);
    }
  }
  while (requestCache.size >= maxEntries) {
    const oldestKey = requestCache.keys().next().value;
    if (oldestKey === undefined) break;
    requestCache.delete(oldestKey);
  }
}

function setCacheEntry(machineId, data, env) {
  const now = Date.now();
  const maxEntries = getMaxCacheEntries(env);
  if (requestCache.has(machineId)) {
    requestCache.delete(machineId);
  } else if (requestCache.size >= maxEntries) {
    pruneCache(now, maxEntries);
  }
  requestCache.set(machineId, { data, timestamp: now });
}

function getCacheEntry(machineId) {
  const cached = requestCache.get(machineId);
  if (!cached) return null;
  if (Date.now() - cached.timestamp >= CACHE_TTL_MS) {
    requestCache.delete(machineId);
    return null;
  }
  // Touch entry for LRU recency
  requestCache.delete(machineId);
  requestCache.set(machineId, cached);
  return cached.data;
}

function parseJsonSafe(raw, fallback = null) {
  if (!raw || typeof raw !== "string") return raw ?? fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function isMissingTableError(err) {
  return /no such table/i.test(String(err?.message || err || ""));
}

async function readNormalizedProviders(machineId, env) {
  try {
    const res = await env.DB.prepare(
      "SELECT connectionId, data FROM machine_providers WHERE machineId = ?"
    )
      .bind(machineId)
      .all();
    const rows = Array.isArray(res?.results) ? res.results : [];
    const providers = {};
    for (const row of rows) {
      const parsed = parseJsonSafe(row?.data, null);
      if (row?.connectionId && parsed && typeof parsed === "object") {
        providers[row.connectionId] = parsed;
      }
    }
    return providers;
  } catch (err) {
    if (isMissingTableError(err)) return {};
    throw err;
  }
}

/**
 * Get machine data from D1 with bounded cache and backward-compatible dual-read
 * of legacy providers embedded in machines.data.
 * @param {string} machineId
 * @param {Object} env
 * @returns {Promise<Object|null>}
 */
export async function getMachineData(machineId, env) {
  const cached = getCacheEntry(machineId);
  if (cached) return cached;

  const row = await env.DB.prepare("SELECT data FROM machines WHERE machineId = ?")
    .bind(machineId)
    .first();

  const normalizedProviders = await readNormalizedProviders(machineId, env);
  const hasNormalized = Object.keys(normalizedProviders).length > 0;

  if (!row && !hasNormalized) {
    log.debug("STORAGE", `Not found: ${machineId}`);
    return null;
  }

  const base = row ? parseJsonSafe(row.data, {}) || {} : {};
  const legacyProviders = base.providers && typeof base.providers === "object" ? base.providers : {};
  const data = {
    ...base,
    providers: { ...legacyProviders, ...normalizedProviders },
  };

  setCacheEntry(machineId, data, env);
  log.debug("STORAGE", `Retrieved: ${machineId}`);
  return data;
}

/**
 * Read a single provider connection directly from machine_providers,
 * with dual-read fallback to legacy machines.data.providers[connectionId].
 */
export async function getMachineProvider(machineId, connectionId, env) {
  try {
    const row = await env.DB.prepare(
      "SELECT data FROM machine_providers WHERE machineId = ? AND connectionId = ?"
    )
      .bind(machineId, connectionId)
      .first();
    if (row?.data) {
      return parseJsonSafe(row.data, null);
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  // Legacy dual-read fallback
  const machineRow = await env.DB.prepare("SELECT data FROM machines WHERE machineId = ?")
    .bind(machineId)
    .first();
  if (!machineRow?.data) return null;
  const parsed = parseJsonSafe(machineRow.data, null);
  return parsed?.providers?.[connectionId] || null;
}

/**
 * Upsert one or more provider connections into machine_providers.
 * Does not touch machines.data.
 */
export async function upsertMachineProviders(machineId, providers = {}, env) {
  const entries = Object.entries(providers || {}).filter(
    ([connId, p]) => connId && p && typeof p === "object"
  );
  if (entries.length === 0) return;

  const now = new Date().toISOString();
  const stmtSql = `
    INSERT INTO machine_providers (machineId, connectionId, data, updatedAt)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(machineId, connectionId) DO UPDATE SET data = excluded.data, updatedAt = excluded.updatedAt
  `;
  const statements = entries.map(([connectionId, providerData]) => {
    const payload = { ...providerData, updatedAt: providerData.updatedAt || now };
    return env.DB.prepare(stmtSql).bind(machineId, connectionId, JSON.stringify(payload), payload.updatedAt);
  });

  if (typeof env.DB.batch === "function") {
    await env.DB.batch(statements);
  } else {
    for (const stmt of statements) await stmt.run();
  }
}

/**
 * Save machine metadata to machines and normalized providers to machine_providers.
 * When replaceProviders is true, stale provider rows not in data.providers are removed.
 */
export async function saveMachineData(machineId, data, env, { replaceProviders = false } = {}) {
  const now = new Date().toISOString();
  const providers = data?.providers && typeof data.providers === "object" ? data.providers : {};
  const metadata = {
    modelAliases: data?.modelAliases || {},
    combos: data?.combos || [],
    apiKeys: data?.apiKeys || [],
    updatedAt: now,
  };
  const serializedMeta = JSON.stringify(metadata);

  await env.DB.prepare(`
    INSERT INTO machines (machineId, data, updatedAt)
    VALUES (?, ?, ?)
    ON CONFLICT(machineId) DO UPDATE SET data = ?, updatedAt = ?
  `)
    .bind(machineId, serializedMeta, now, serializedMeta, now)
    .run();

  if (replaceProviders) {
    await env.DB.prepare("DELETE FROM machine_providers WHERE machineId = ?")
      .bind(machineId)
      .run();
  }

  await upsertMachineProviders(machineId, providers, env);

  const cachedData = { ...metadata, providers };
  setCacheEntry(machineId, cachedData, env);
  log.debug("STORAGE", `Saved: ${machineId}`);
}

/**
 * Delete machine metadata and all its provider rows from D1.
 */
export async function deleteMachineData(machineId, env) {
  try {
    await env.DB.prepare("DELETE FROM machine_providers WHERE machineId = ?")
      .bind(machineId)
      .run();
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  await env.DB.prepare("DELETE FROM machines WHERE machineId = ?")
    .bind(machineId)
    .run();

  requestCache.delete(machineId);
  log.debug("STORAGE", `Deleted: ${machineId}`);
}

/**
 * Atomically update a single provider connection without reading/writing machines.data.
 * `updates` may be a partial object or a function `(currentProvider) => partialUpdates`.
 */
export async function updateMachineProvider(machineId, connectionId, updates, env) {
  const current = await getMachineProvider(machineId, connectionId, env);
  if (!current) return null;

  const patch = typeof updates === "function" ? updates(current) : updates;
  if (!patch || typeof patch !== "object") return current;

  const now = new Date().toISOString();
  const next = { ...current, ...patch, updatedAt: now };
  const serialized = JSON.stringify(next);

  await env.DB.prepare(`
    INSERT INTO machine_providers (machineId, connectionId, data, updatedAt)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(machineId, connectionId) DO UPDATE SET data = excluded.data, updatedAt = excluded.updatedAt
  `)
    .bind(machineId, connectionId, serialized, now)
    .run();

  // Patch only this provider in cache if present
  const cached = requestCache.get(machineId);
  if (cached && cached.data?.providers) {
    cached.data.providers[connectionId] = next;
    cached.timestamp = Date.now();
  }
  return next;
}

export function __getCacheStats() {
  return { size: requestCache.size, ttlMs: CACHE_TTL_MS, maxDefault: DEFAULT_MAX_CACHE_ENTRIES };
}

export function __clearCache() {
  requestCache.clear();
}
