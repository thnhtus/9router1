import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

const DEFAULT_MAX_DISK_BYTES = 50 * 1024 * 1024;

function now() {
  return Date.now();
}

export async function getL2CachedResponse(key) {
  if (!key) return null;
  try {
    const db = await getAdapter();
    const row = db.get(
      `SELECT key, tenantId, provider, model, sourceFormat, body, status, headers, usage, savedCost, bytes, createdAt, expiresAt, lastAccessedAt FROM responseCache WHERE key = ?`,
      [key]
    );
    if (!row) return null;
    const t = now();
    if (row.expiresAt <= t) {
      try { db.run(`DELETE FROM responseCache WHERE key = ?`, [key]); } catch {}
      return null;
    }
    const body = parseJson(row.body, null);
    if (!body || typeof body !== "object") return null;
    try { db.run(`UPDATE responseCache SET lastAccessedAt = ? WHERE key = ?`, [t, key]); } catch {}
    return {
      body,
      status: row.status || 200,
      headers: parseJson(row.headers, {}),
      usage: parseJson(row.usage, null),
      savedCost: Number(row.savedCost) || 0,
      bytes: Number(row.bytes) || 0,
      createdAt: Number(row.createdAt) || t,
      expiresAt: Number(row.expiresAt) || t,
      provider: row.provider || "",
      model: row.model || "",
      sourceFormat: row.sourceFormat || "",
      tenantId: row.tenantId || "anon",
      layer: "l2",
    };
  } catch {
    return null;
  }
}

export async function setL2CachedResponse(key, entry, maxDiskBytes = DEFAULT_MAX_DISK_BYTES) {
  if (!key || !entry || typeof entry !== "object") return false;
  try {
    const db = await getAdapter();
    const t = now();
    const limit = Math.max(1024 * 1024, Number(maxDiskBytes) || DEFAULT_MAX_DISK_BYTES);
    const bodyJson = stringifyJson(entry.body);
    if (!bodyJson) return false;
    const bytes = Number(entry.bytes) || Buffer.byteLength(bodyJson, "utf8");

    db.transaction(() => {
      db.run(`DELETE FROM responseCache WHERE expiresAt <= ?`, [t]);
      db.run(
        `INSERT OR REPLACE INTO responseCache(key, tenantId, provider, model, sourceFormat, body, status, headers, usage, savedCost, bytes, createdAt, expiresAt, lastAccessedAt)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          key,
          String(entry.tenantId || "anon"),
          String(entry.provider || ""),
          String(entry.model || ""),
          String(entry.sourceFormat || ""),
          bodyJson,
          Number(entry.status) || 200,
          stringifyJson(entry.headers || {}),
          entry.usage ? stringifyJson(entry.usage) : null,
          Number(entry.savedCost) || 0,
          bytes,
          Number(entry.createdAt) || t,
          Number(entry.expiresAt) || (t + 300000),
          t,
        ]
      );

      const agg = db.get(`SELECT COALESCE(SUM(bytes), 0) AS totalBytes FROM responseCache`);
      let total = Number(agg?.totalBytes) || 0;
      if (total > limit) {
        const victims = db.all(
          `SELECT key, bytes FROM responseCache WHERE key != ? ORDER BY lastAccessedAt ASC`,
          [key]
        );
        for (const v of victims) {
          if (total <= limit) break;
          db.run(`DELETE FROM responseCache WHERE key = ?`, [v.key]);
          total -= Number(v.bytes) || 0;
        }
      }
    });
    return true;
  } catch {
    return false;
  }
}

export async function deleteL2CachedResponse(key) {
  if (!key) return false;
  try {
    const db = await getAdapter();
    db.run(`DELETE FROM responseCache WHERE key = ?`, [key]);
    return true;
  } catch {
    return false;
  }
}

export async function clearL2CachedResponses() {
  try {
    const db = await getAdapter();
    db.run(`DELETE FROM responseCache`);
    return true;
  } catch {
    return false;
  }
}

export async function getL2CacheStats() {
  try {
    const db = await getAdapter();
    const t = now();
    try { db.run(`DELETE FROM responseCache WHERE expiresAt <= ?`, [t]); } catch {}
    const row = db.get(`SELECT COUNT(*) AS size, COALESCE(SUM(bytes), 0) AS totalBytes FROM responseCache`);
    return {
      size: Number(row?.size) || 0,
      totalBytes: Number(row?.totalBytes) || 0,
    };
  } catch {
    return { size: 0, totalBytes: 0 };
  }
}

export function createResponseCacheStoreAdapter() {
  return {
    get: getL2CachedResponse,
    set: setL2CachedResponse,
    del: deleteL2CachedResponse,
    clear: clearL2CachedResponses,
    stats: getL2CacheStats,
  };
}
