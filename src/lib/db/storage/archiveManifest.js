// Local SQLite manifest helpers for Supabase Storage archives & backups (spec 052).
// Avoids listing/scanning entire remote buckets on page load to save Egress & latency.

import { getAdapter } from "../driver.js";

function mapRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    bucket: r.bucket,
    objectPath: r.object_path,
    entity: r.entity,
    rowCount: Number(r.row_count || 0),
    minTs: r.min_ts || null,
    maxTs: r.max_ts || null,
    rawBytes: Number(r.raw_bytes || 0),
    gzBytes: Number(r.gz_bytes || 0),
    sha256: r.sha256,
    encrypted: r.encrypted === 1,
    redacted: r.redacted === 1,
    localPruned: r.local_pruned === 1,
    createdAt: r.created_at,
  };
}

export async function recordArchive(entry) {
  const db = await getAdapter();
  const createdAt = entry.createdAt || new Date().toISOString();
  db.run(
    `INSERT INTO storage_archives (
      bucket, object_path, entity, row_count, min_ts, max_ts,
      raw_bytes, gz_bytes, sha256, encrypted, redacted, local_pruned, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(object_path) DO UPDATE SET
      row_count = excluded.row_count,
      min_ts = excluded.min_ts,
      max_ts = excluded.max_ts,
      raw_bytes = excluded.raw_bytes,
      gz_bytes = excluded.gz_bytes,
      sha256 = excluded.sha256,
      encrypted = excluded.encrypted,
      redacted = excluded.redacted,
      local_pruned = excluded.local_pruned`,
    [
      entry.bucket,
      entry.objectPath,
      entry.entity,
      Number(entry.rowCount || 0),
      entry.minTs || null,
      entry.maxTs || null,
      Number(entry.rawBytes || 0),
      Number(entry.gzBytes || 0),
      entry.sha256,
      entry.encrypted ? 1 : 0,
      entry.redacted ? 1 : 0,
      entry.localPruned ? 1 : 0,
      createdAt,
    ]
  );
  return getArchiveByPath(entry.objectPath);
}

export async function markArchivePruned(objectPath) {
  const db = await getAdapter();
  db.run(`UPDATE storage_archives SET local_pruned = 1 WHERE object_path = ?`, [objectPath]);
}

export async function getArchiveByPath(objectPath) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM storage_archives WHERE object_path = ?`, [objectPath]);
  return mapRow(row);
}

export async function listArchives({ bucket = null, entity = null, limit = 100, offset = 0 } = {}) {
  const db = await getAdapter();
  const clauses = [];
  const params = [];
  if (bucket) {
    clauses.push("bucket = ?");
    params.push(bucket);
  }
  if (entity) {
    clauses.push("entity = ?");
    params.push(entity);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  const safeOffset = Math.max(0, Number(offset) || 0);
  params.push(safeLimit, safeOffset);
  const rows = db.all(
    `SELECT * FROM storage_archives ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    params
  );
  return rows.map(mapRow);
}

export async function listOldestArchives(bucket, limit = 50) {
  const db = await getAdapter();
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 50));
  const rows = db.all(
    `SELECT * FROM storage_archives WHERE bucket = ? ORDER BY created_at ASC, id ASC LIMIT ?`,
    [bucket, safeLimit]
  );
  return rows.map(mapRow);
}

export async function deleteArchiveRecord(objectPath) {
  const db = await getAdapter();
  db.run(`DELETE FROM storage_archives WHERE object_path = ?`, [objectPath]);
}

export async function getTotalArchivedBytes(bucket = null) {
  const db = await getAdapter();
  const row = bucket
    ? db.get(`SELECT COALESCE(SUM(gz_bytes), 0) AS total, COUNT(*) AS cnt FROM storage_archives WHERE bucket = ?`, [bucket])
    : db.get(`SELECT COALESCE(SUM(gz_bytes), 0) AS total, COUNT(*) AS cnt FROM storage_archives`);
  return { totalBytes: Number(row?.total || 0), count: Number(row?.cnt || 0) };
}

export async function getArchiveSummary() {
  try {
    const db = await getAdapter();
    const arch = db.get(
      `SELECT COALESCE(SUM(gz_bytes), 0) AS gzBytes, COALESCE(SUM(raw_bytes), 0) AS rawBytes,
              COALESCE(SUM(row_count), 0) AS rows, COUNT(*) AS count, MAX(created_at) AS lastAt
       FROM storage_archives WHERE bucket = 'archives'`
    );
    const bkp = db.get(
      `SELECT COALESCE(SUM(gz_bytes), 0) AS gzBytes, COUNT(*) AS count, MAX(created_at) AS lastAt
       FROM storage_archives WHERE bucket = 'backups'`
    );
    return {
      archives: {
        count: Number(arch?.count || 0),
        rows: Number(arch?.rows || 0),
        gzBytes: Number(arch?.gzBytes || 0),
        rawBytes: Number(arch?.rawBytes || 0),
        lastAt: arch?.lastAt || null,
      },
      backups: {
        count: Number(bkp?.count || 0),
        gzBytes: Number(bkp?.gzBytes || 0),
        lastAt: bkp?.lastAt || null,
      },
    };
  } catch {
    return {
      archives: { count: 0, rows: 0, gzBytes: 0, rawBytes: 0, lastAt: null },
      backups: { count: 0, gzBytes: 0, lastAt: null },
    };
  }
}

export async function setStorageMeta(key, value) {
  try {
    const db = await getAdapter();
    db.run(
      `INSERT INTO _meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [key, JSON.stringify(value)]
    );
  } catch {
    // fail-open
  }
}

export async function getStorageMeta(key, fallback = null) {
  try {
    const db = await getAdapter();
    const row = db.get(`SELECT value FROM _meta WHERE key = ?`, [key]);
    return row ? JSON.parse(row.value) : fallback;
  } catch {
    return fallback;
  }
}
