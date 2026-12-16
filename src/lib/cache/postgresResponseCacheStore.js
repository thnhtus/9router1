// Postgres-backed L2 response cache store (data-plane adapter).
// Only used when DATABASE_URL is set (src/lib/db/postgres.js gates this).
// Fail-open: any DB error degrades to "cache miss" instead of throwing.

import { pgQuery, isPostgresEnabled } from "../db/postgres.js";
import { parseJson, stringifyJson } from "../db/helpers/jsonCol.js";

const rowToEntry = (row) => ({
  key: row.key,
  tenantId: row.tenantId || "anon",
  provider: row.provider || "",
  model: row.model || "",
  sourceFormat: row.sourceFormat || "",
  layer: "l2",
  bodyEncoding: row.bodyEncoding || "none",
  bytes: Number(row.bytes) || 0,
  rawBytes: Number(row.rawBytes) || (Number(row.bytes) || 0),
  hitCount: Number(row.hitCount) || 0,
  createdAt: Number(row.createdAt) || 0,
  expiresAt: Number(row.expiresAt) || 0,
  lastAccessedAt: Number(row.lastAccessedAt) || 0,
  status: row.status || 200,
  headers: row.headers ? parseJson(row.headers, {}) : {},
  usage: row.usage ? parseJson(row.usage, null) : null,
  savedCost: Number(row.savedCost) || 0,
});

export function createPostgresResponseCacheStoreAdapter() {
  return {
    async get(key) {
      if (!isPostgresEnabled() || !key) return null;
      const res = await pgQuery(
        `SELECT key, tenantId, provider, model, sourceFormat, body, bodyEncoding, rawBytes, hitCount, status, headers, usage, savedCost, bytes, createdAt, expiresAt, lastAccessedAt FROM "responseCache" WHERE key = $1`, [key]
      );
      if (!res || !res.rows || !res.rows[0]) return null;
      return rowToEntry(res.rows[0]);
    },

    async set(key, entry) {
      if (!isPostgresEnabled() || !key || !entry || typeof entry !== "object") return false;
      try {
        const t = Date.now();
        const bodyJson = stringifyJson(entry.body);
        if (!bodyJson) return false;
        await pgQuery(
          `INSERT INTO "responseCache" (key, tenantId, provider, model, sourceFormat, body, bodyEncoding, rawBytes, hitCount, status, headers, usage, savedCost, bytes, createdAt, expiresAt, lastAccessedAt, promptText, embedding, systemHash)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
           ON CONFLICT (key) DO UPDATE SET
             tenantId = EXCLUDED.tenantId, provider = EXCLUDED.provider, model = EXCLUDED.model,
             sourceFormat = EXCLUDED.sourceFormat, body = EXCLUDED.body,
             bodyEncoding = EXCLUDED.bodyEncoding, rawBytes = EXCLUDED.rawBytes,
             hitCount = EXCLUDED.hitCount, status = EXCLUDED.status, headers = EXCLUDED.headers,
             usage = EXCLUDED.usage, savedCost = EXCLUDED.savedCost, bytes = EXCLUDED.bytes,
             createdAt = EXCLUDED.createdAt, expiresAt = EXCLUDED.expiresAt,
             lastAccessedAt = EXCLUDED.lastAccessedAt, promptText = EXCLUDED.promptText,
             embedding = EXCLUDED.embedding, systemHash = EXCLUDED.systemHash`,
          [
            key,
            String(entry.tenantId || "anon"),
            String(entry.provider || ""),
            String(entry.model || ""),
            String(entry.sourceFormat || ""),
            bodyJson,
            "none",
            Number(entry.rawBytes) || 0,
            Number(entry.hitCount) || 0,
            Number(entry.status) || 200,
            stringifyJson(entry.headers || {}),
            entry.usage ? stringifyJson(entry.usage) : null,
            Number(entry.savedCost) || 0,
            Number(entry.bytes) || 0,
            Number(entry.createdAt) || t,
            Number(entry.expiresAt) || (t + 300000),
            t,
            entry.promptText ? String(entry.promptText).slice(0, 8000) : null,
            Array.isArray(entry.embedding) ? stringifyJson(entry.embedding) : null,
            entry.systemHash ? String(entry.systemHash) : null,
          ]
        );
        return true;
      } catch {
        return false;
      }
    },

    async del(key) {
      if (!isPostgresEnabled() || !key) return false;
      try {
        await pgQuery(`DELETE FROM "responseCache" WHERE key = $1`, [key]);
        return true;
      } catch {
        return false;
      }
    },

    async deleteByFilter({ key, provider, model } = {}) {
      if (!isPostgresEnabled()) return 0;
      try {
        const clauses = ["TRUE"];
        const params = [];
        if (key) { clauses.push(`key = $${params.push(key) || params.length}`); }
        if (provider) { clauses.push(`provider = $${params.push(String(provider)) || params.length}`); }
        if (model) { clauses.push(`model = $${params.push(String(model)) || params.length}`); }
        const res = await pgQuery(`DELETE FROM "responseCache" WHERE ${clauses.join(" AND ")}`, params);
        return res?.rowCount || 0;
      } catch {
        return 0;
      }
    },

    async listEntries({ q = "", provider = "", model = "", limit = 50, offset = 0 } = {}) {
      if (!isPostgresEnabled()) return { entries: [], total: 0 };
      try {
        await pgQuery(`DELETE FROM "responseCache" WHERE "expiresAt" <= now()`);
        const clauses = [];
        const params = [];
        if (provider) {
          params.push(String(provider));
          clauses.push(`provider = $${params.length}`);
        }
        if (model) {
          params.push(String(model));
          clauses.push(`model = $${params.length}`);
        }
        if (String(q || "").trim()) {
          const like = `%${String(q).trim()}%`;
          const qParts = [];
          for (const col of ["key", "provider", "model"]) {
            params.push(like);
            qParts.push(`${col} ILIKE $${params.length}`);
          }
          clauses.push(`(${qParts.join(" OR ")})`);
        }
        const where = clauses.length ? clauses.join(" AND ") : "TRUE";
        const limitV = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 50)));
        const offsetV = Math.max(0, Math.trunc(Number(offset) || 0));
        const selectParams = [...params, limitV, offsetV];
        const res = await pgQuery(
          `SELECT key, tenantId, provider, model, sourceFormat, bodyEncoding, bytes, rawBytes, hitCount, status, headers, usage, savedCost, createdAt, expiresAt, lastAccessedAt FROM "responseCache" WHERE ${where} ORDER BY "lastAccessedAt" DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          selectParams
        );
        const rows = (res?.rows || []).map(rowToEntry);
        const countRes = await pgQuery(`SELECT COUNT(*) AS total FROM "responseCache" WHERE ${where}`, params);
        return { entries: rows, total: Number(countRes?.rows?.[0]?.total) || 0 };
      } catch {
        return { entries: [], total: 0 };
      }
    },

    async listSemanticCandidates({ sourceFormat = "", model = "", systemHash = "", tenantId = "", limit = 100 } = {}) {
      if (!isPostgresEnabled()) return [];
      try {
        const params = [];
        let where = `"expiresAt" > now() AND embedding IS NOT NULL`;
        if (sourceFormat) {
          params.push(String(sourceFormat));
          where += ` AND "sourceFormat" = $${params.length}`;
        }
        if (model) {
          params.push(String(model));
          where += ` AND "model" = $${params.length}`;
        }
        if (systemHash) {
          params.push(String(systemHash));
          where += ` AND "systemHash" = $${params.length}`;
        }
        if (tenantId) {
          params.push(String(tenantId));
          where += ` AND "tenantId" = $${params.length}`;
        }
        params.push(Math.min(200, Math.max(1, Math.trunc(Number(limit) || 100))));
        const sql = `SELECT key, tenantId, provider, model, sourceFormat, "expiresAt", embedding, systemHash FROM "responseCache" WHERE ${where} ORDER BY "lastAccessedAt" DESC LIMIT $${params.length}`;
        const res = await pgQuery(sql, params);
        return (res?.rows || []).map((r) => ({
          key: r.key,
          tenantId: r.tenantId || "anon",
          provider: r.provider || "",
          model: r.model || "",
          sourceFormat: r.sourceFormat || "",
          expiresAt: Number(r["expiresAt"]) || 0,
          embedding: r.embedding ? parseJson(r.embedding, null) : null,
          systemHash: r.systemHash || "",
        }));
      } catch {
        return [];
      }
    },

    async clear() {
      if (!isPostgresEnabled()) return;
      try { await pgQuery(`DELETE FROM "responseCache"`); } catch {}
    },

    async stats() {
      if (!isPostgresEnabled()) return { totalEntries: 0, totalBytes: 0, maxEntries: 0 };
      try {
        const res = await pgQuery(`SELECT COUNT(*) AS total, COALESCE(SUM(bytes), 0) AS totalBytes FROM "responseCache"`);
        const r = res?.rows?.[0];
        return { totalEntries: Number(r?.total) || 0, totalBytes: Number(r?.totalBytes) || 0, maxEntries: 0 };
      } catch {
        return { totalEntries: 0, totalBytes: 0, maxEntries: 0 };
      }
    },

    recordTelemetry: async () => {},
    getTelemetry: async () => ({}),
  };
}
