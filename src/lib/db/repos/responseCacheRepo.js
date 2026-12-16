import { gzipSync, gunzipSync } from "node:zlib";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

const DEFAULT_MAX_DISK_BYTES = 50 * 1024 * 1024;

function now() {
  return Date.now();
}

function toHourKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 13);
}

function periodStartHourKey(period) {
  const t = now();
  switch (period) {
    case "today": {
      const d = new Date(t);
      d.setHours(0, 0, 0, 0);
      return toHourKey(d.getTime());
    }
    case "24h":
      return toHourKey(t - 24 * 3600 * 1000);
    case "7d":
      return toHourKey(t - 7 * 24 * 3600 * 1000);
    case "30d":
      return toHourKey(t - 30 * 24 * 3600 * 1000);
    case "60d":
      return toHourKey(t - 60 * 24 * 3600 * 1000);
    case "all":
    default:
      return null;
  }
}

function decodeBody(rawBody, encoding) {
  if (!rawBody) return null;
  try {
    if (encoding === "gzip") {
      const jsonStr = gunzipSync(Buffer.from(rawBody, "base64")).toString("utf8");
      return parseJson(jsonStr, null);
    }
    return parseJson(rawBody, null);
  } catch {
    return null;
  }
}

export async function getL2CachedResponse(key) {
  if (!key) return null;
  try {
    const db = await getAdapter();
    const row = db.get(
      `SELECT key, tenantId, provider, model, sourceFormat, body, bodyEncoding, rawBytes, hitCount, status, headers, usage, savedCost, bytes, createdAt, expiresAt, lastAccessedAt, promptText, embedding, systemHash FROM responseCache WHERE key = ?`,
      [key]
    );
    if (!row) return null;
    const t = now();
    if (row.expiresAt <= t) {
      try { db.run(`DELETE FROM responseCache WHERE key = ?`, [key]); } catch {}
      return null;
    }
    const body = decodeBody(row.body, row.bodyEncoding || "none");
    if (!body || typeof body !== "object") return null;
    try { db.run(`UPDATE responseCache SET lastAccessedAt = ?, hitCount = COALESCE(hitCount, 0) + 1 WHERE key = ?`, [t, key]); } catch {}
    return {
      body,
      status: row.status || 200,
      headers: parseJson(row.headers, {}),
      usage: parseJson(row.usage, null),
      savedCost: Number(row.savedCost) || 0,
      bytes: Number(row.bytes) || 0,
      rawBytes: Number(row.rawBytes) || Number(row.bytes) || 0,
      hitCount: (Number(row.hitCount) || 0) + 1,
      createdAt: Number(row.createdAt) || t,
      expiresAt: Number(row.expiresAt) || t,
      provider: row.provider || "",
      model: row.model || "",
      sourceFormat: row.sourceFormat || "",
      tenantId: row.tenantId || "anon",
      promptText: row.promptText || "",
      embedding: row.embedding ? parseJson(row.embedding, null) : null,
      systemHash: row.systemHash || "",
      layer: "l2",
    };
  } catch {
    return null;
  }
}

export async function setL2CachedResponse(key, entry, maxDiskBytes = DEFAULT_MAX_DISK_BYTES, options = {}) {
  if (!key || !entry || typeof entry !== "object") return false;
  try {
    const db = await getAdapter();
    const t = now();
    const limit = Math.max(1024 * 1024, Number(maxDiskBytes) || DEFAULT_MAX_DISK_BYTES);
    const bodyJson = stringifyJson(entry.body);
    if (!bodyJson) return false;
    const rawBytes = Number(entry.rawBytes) || Buffer.byteLength(bodyJson, "utf8");

    let storedBody = bodyJson;
    let bodyEncoding = "none";
    let bytes = rawBytes;
    const shouldCompress = options?.compress !== undefined ? Boolean(options.compress) : true;
    if (shouldCompress) {
      try {
        const gz = gzipSync(bodyJson).toString("base64");
        const gzBytes = Buffer.byteLength(gz, "utf8");
        if (gzBytes < rawBytes) {
          storedBody = gz;
          bodyEncoding = "gzip";
          bytes = gzBytes;
        }
      } catch { /* fall back to uncompressed */ }
    }

    db.transaction(() => {
      db.run(`DELETE FROM responseCache WHERE expiresAt <= ?`, [t]);
      db.run(
        `INSERT OR REPLACE INTO responseCache(key, tenantId, provider, model, sourceFormat, body, bodyEncoding, rawBytes, hitCount, status, headers, usage, savedCost, bytes, createdAt, expiresAt, lastAccessedAt, promptText, embedding, systemHash)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          key,
          String(entry.tenantId || "anon"),
          String(entry.provider || ""),
          String(entry.model || ""),
          String(entry.sourceFormat || ""),
          storedBody,
          bodyEncoding,
          rawBytes,
          Number(entry.hitCount) || 0,
          Number(entry.status) || 200,
          stringifyJson(entry.headers || {}),
          entry.usage ? stringifyJson(entry.usage) : null,
          Number(entry.savedCost) || 0,
          bytes,
          Number(entry.createdAt) || t,
          Number(entry.expiresAt) || (t + 300000),
          t,
          entry.promptText ? String(entry.promptText).slice(0, 8000) : null,
          Array.isArray(entry.embedding) ? stringifyJson(entry.embedding) : null,
          entry.systemHash ? String(entry.systemHash) : null,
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

export async function deleteL2ByFilter({ key, provider, model } = {}) {
  if (!key && !provider && !model) return 0;
  try {
    const db = await getAdapter();
    const clauses = [];
    const params = [];
    if (key) {
      clauses.push(`key = ?`);
      params.push(String(key));
    }
    if (provider) {
      clauses.push(`provider = ?`);
      params.push(String(provider));
    }
    if (model) {
      clauses.push(`model = ?`);
      params.push(String(model));
    }
    const res = db.run(`DELETE FROM responseCache WHERE ${clauses.join(" AND ")}`, params);
    return Number(res?.changes) || 0;
  } catch {
    return 0;
  }
}

export async function listL2CachedEntries({ q = "", provider = "", model = "", limit = 50, offset = 0 } = {}) {
  try {
    const db = await getAdapter();
    const t = now();
    try { db.run(`DELETE FROM responseCache WHERE expiresAt <= ?`, [t]); } catch {}

    const clauses = [`expiresAt > ?`];
    const params = [t];
    if (provider) {
      clauses.push(`provider = ?`);
      params.push(String(provider));
    }
    if (model) {
      clauses.push(`model = ?`);
      params.push(String(model));
    }
    const needle = String(q || "").trim();
    if (needle) {
      clauses.push(`(key LIKE ? OR provider LIKE ? OR model LIKE ?)`);
      const like = `%${needle}%`;
      params.push(like, like, like);
    }

    const where = clauses.join(" AND ");
    const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 50)));
    const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));

    const countRow = db.get(`SELECT COUNT(*) AS total FROM responseCache WHERE ${where}`, params);
    const rows = db.all(
      `SELECT key, provider, model, sourceFormat, bodyEncoding, bytes, rawBytes, hitCount, createdAt, expiresAt, lastAccessedAt
       FROM responseCache
       WHERE ${where}
       ORDER BY lastAccessedAt DESC
       LIMIT ? OFFSET ?`,
      [...params, safeLimit, safeOffset]
    );

    return {
      entries: (rows || []).map((r) => ({
        key: r.key,
        provider: r.provider || "",
        model: r.model || "",
        sourceFormat: r.sourceFormat || "",
        layer: "l2",
        bodyEncoding: r.bodyEncoding || "none",
        bytes: Number(r.bytes) || 0,
        rawBytes: Number(r.rawBytes) || Number(r.bytes) || 0,
        hitCount: Number(r.hitCount) || 0,
        createdAt: Number(r.createdAt) || 0,
        expiresAt: Number(r.expiresAt) || 0,
        lastAccessedAt: Number(r.lastAccessedAt) || 0,
      })),
      total: Number(countRow?.total) || 0,
    };
  } catch {
    return { entries: [], total: 0 };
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
    const row = db.get(
      `SELECT COUNT(*) AS size, COALESCE(SUM(bytes), 0) AS totalBytes, COALESCE(SUM(CASE WHEN rawBytes > 0 THEN rawBytes ELSE bytes END), 0) AS rawBytes FROM responseCache`
    );
    return {
      size: Number(row?.size) || 0,
      totalBytes: Number(row?.totalBytes) || 0,
      rawBytes: Number(row?.rawBytes) || 0,
    };
  } catch {
    return { size: 0, totalBytes: 0, rawBytes: 0 };
  }
}

export async function recordTelemetryDelta(delta = {}) {
  try {
    const db = await getAdapter();
    const t = now();
    const hourKey = toHourKey(t);
    db.run(
      `INSERT INTO responseCacheTelemetry(
        hourKey, hits, l1Hits, l2Hits, misses, bypasses, singleflightJoined, savedPromptTokens, savedCompletionTokens, savedCost, updatedAt
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(hourKey) DO UPDATE SET
        hits = hits + excluded.hits,
        l1Hits = l1Hits + excluded.l1Hits,
        l2Hits = l2Hits + excluded.l2Hits,
        misses = misses + excluded.misses,
        bypasses = bypasses + excluded.bypasses,
        singleflightJoined = singleflightJoined + excluded.singleflightJoined,
        savedPromptTokens = savedPromptTokens + excluded.savedPromptTokens,
        savedCompletionTokens = savedCompletionTokens + excluded.savedCompletionTokens,
        savedCost = savedCost + excluded.savedCost,
        updatedAt = excluded.updatedAt`,
      [
        hourKey,
        Number(delta.hits) || 0,
        Number(delta.l1Hits) || 0,
        Number(delta.l2Hits) || 0,
        Number(delta.misses) || 0,
        Number(delta.bypasses) || 0,
        Number(delta.singleflightJoined) || 0,
        Number(delta.savedPromptTokens) || 0,
        Number(delta.savedCompletionTokens) || 0,
        Number(delta.savedCost) || 0,
        t,
      ]
    );
    return true;
  } catch {
    return false;
  }
}

export async function getTelemetryByPeriod(period = "all") {
  try {
    const db = await getAdapter();
    const startHour = periodStartHourKey(period);
    const row = startHour
      ? db.get(
          `SELECT
             COALESCE(SUM(hits), 0) AS hits,
             COALESCE(SUM(l1Hits), 0) AS l1Hits,
             COALESCE(SUM(l2Hits), 0) AS l2Hits,
             COALESCE(SUM(misses), 0) AS misses,
             COALESCE(SUM(bypasses), 0) AS bypasses,
             COALESCE(SUM(singleflightJoined), 0) AS singleflightJoined,
             COALESCE(SUM(savedPromptTokens), 0) AS savedPromptTokens,
             COALESCE(SUM(savedCompletionTokens), 0) AS savedCompletionTokens,
             COALESCE(SUM(savedCost), 0) AS savedCost
           FROM responseCacheTelemetry WHERE hourKey >= ?`,
          [startHour]
        )
      : db.get(
          `SELECT
             COALESCE(SUM(hits), 0) AS hits,
             COALESCE(SUM(l1Hits), 0) AS l1Hits,
             COALESCE(SUM(l2Hits), 0) AS l2Hits,
             COALESCE(SUM(misses), 0) AS misses,
             COALESCE(SUM(bypasses), 0) AS bypasses,
             COALESCE(SUM(singleflightJoined), 0) AS singleflightJoined,
             COALESCE(SUM(savedPromptTokens), 0) AS savedPromptTokens,
             COALESCE(SUM(savedCompletionTokens), 0) AS savedCompletionTokens,
             COALESCE(SUM(savedCost), 0) AS savedCost
           FROM responseCacheTelemetry`
        );
    return {
      hits: Number(row?.hits) || 0,
      l1Hits: Number(row?.l1Hits) || 0,
      l2Hits: Number(row?.l2Hits) || 0,
      misses: Number(row?.misses) || 0,
      bypasses: Number(row?.bypasses) || 0,
      singleflightJoined: Number(row?.singleflightJoined) || 0,
      savedPromptTokens: Number(row?.savedPromptTokens) || 0,
      savedCompletionTokens: Number(row?.savedCompletionTokens) || 0,
      savedCost: Number(row?.savedCost) || 0,
    };
  } catch {
    return null;
  }
}

export async function listL2SemanticCandidates({ sourceFormat = "", model = "", systemHash = "", tenantId = "", limit = 100 } = {}) {
  try {
    const db = await getAdapter();
    const t = now();
    const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 100)));
    const clauses = ["expiresAt > ?", "embedding IS NOT NULL"];
    const params = [t];
    if (sourceFormat) { clauses.push("sourceFormat = ?"); params.push(String(sourceFormat)); }
    if (model) { clauses.push("model = ?"); params.push(String(model)); }
    if (systemHash) { clauses.push("systemHash = ?"); params.push(String(systemHash)); }
    if (tenantId) { clauses.push("tenantId = ?"); params.push(String(tenantId)); }
    params.push(safeLimit);
    const rows = db.all(
      `SELECT key, tenantId, provider, model, sourceFormat, expiresAt, embedding, systemHash
       FROM responseCache
       WHERE ${clauses.join(" AND ")}
       ORDER BY lastAccessedAt DESC LIMIT ?`,
      params
    );
    return (rows || []).map((r) => ({
      key: r.key,
      tenantId: r.tenantId || "anon",
      provider: r.provider || "",
      model: r.model || "",
      sourceFormat: r.sourceFormat || "",
      expiresAt: Number(r.expiresAt) || 0,
      embedding: parseJson(r.embedding, null),
      systemHash: r.systemHash || "",
    }));
  } catch {
    return [];
  }
}

export function createResponseCacheStoreAdapter() {
  return {
    get: getL2CachedResponse,
    set: setL2CachedResponse,
    del: deleteL2CachedResponse,
    deleteByFilter: deleteL2ByFilter,
    listEntries: listL2CachedEntries,
    listSemanticCandidates: listL2SemanticCandidates,
    clear: clearL2CachedResponses,
    stats: getL2CacheStats,
    recordTelemetry: recordTelemetryDelta,
    getTelemetry: getTelemetryByPeriod,
  };
}
