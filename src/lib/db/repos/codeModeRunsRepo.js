// Observability for Code Mode runs. Fire-and-forget writer, bounded retention.

import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";

const TABLE = "codeModeRuns";
const now = () => new Date().toISOString();
const MAX_PREVIEW = 300;

function clip(s, n = MAX_PREVIEW) {
  const str = typeof s === "string" ? s : "";
  return str.length > n ? str.slice(0, n) : str;
}

export async function recordCodeModeRun({
  profileSlug,
  clientName = null,
  code = "",
  codeHash = null,
  calls = 0,
  durationMs = 0,
  status = "ok",
  errorCode = null,
  error = null,
  outputChars = 0,
  truncated = false,
  storeFullCode = false,
}) {
  try {
    const db = await getAdapter();
    db.run(
      `INSERT INTO ${TABLE}(id, profileSlug, clientName, codeHash, codePreview, codeFull, calls, durationMs, status, errorCode, error, outputChars, truncated, createdAt)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(),
        String(profileSlug || "default"),
        clientName ? clip(clientName, 120) : null,
        codeHash ? clip(codeHash, 64) : null,
        clip(code),
        storeFullCode ? String(code) : null,
        Number(calls) || 0,
        Math.max(0, Number(durationMs) || 0),
        String(status),
        errorCode ? clip(errorCode, 64) : null,
        error ? clip(error, 2000) : null,
        Math.max(0, Number(outputChars) || 0),
        truncated ? 1 : 0,
        now(),
      ]
    );
  } catch {
    // Observability only: never propagate.
  }
}

function rowToRun(row) {
  if (!row) return null;
  return {
    id: row.id,
    profileSlug: row.profileSlug,
    clientName: row.clientName || null,
    codeHash: row.codeHash || null,
    codePreview: row.codePreview || "",
    codeFull: row.codeFull || null,
    calls: Number(row.calls) || 0,
    durationMs: Number(row.durationMs) || 0,
    status: row.status,
    errorCode: row.errorCode || null,
    error: row.error || null,
    outputChars: Number(row.outputChars) || 0,
    truncated: Boolean(row.truncated),
    createdAt: row.createdAt,
  };
}

export async function listCodeModeRuns({ profileSlug = null, limit = 50, offset = 0 } = {}) {
  const db = await getAdapter();
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const off = Math.max(Number(offset) || 0, 0);
  const rows = profileSlug
    ? db.all(`SELECT * FROM ${TABLE} WHERE profileSlug = ? ORDER BY createdAt DESC LIMIT ? OFFSET ?`, [profileSlug, lim, off])
    : db.all(`SELECT * FROM ${TABLE} ORDER BY createdAt DESC LIMIT ? OFFSET ?`, [lim, off]);
  return rows.map(rowToRun);
}

export async function getCodeModeRun(id) {
  const db = await getAdapter();
  return rowToRun(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function countCodeModeRuns({ sinceHours = 24, profileSlug = null } = {}) {
  const db = await getAdapter();
  const since = new Date(Date.now() - Math.max(1, Number(sinceHours) || 24) * 3600_000).toISOString();
  const row = profileSlug
    ? db.get(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE createdAt >= ? AND profileSlug = ?`, [since, profileSlug])
    : db.get(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE createdAt >= ?`, [since]);
  return Number(row?.n) || 0;
}

export async function codeModeStatusCounts({ sinceHours = 24 } = {}) {
  const db = await getAdapter();
  const since = new Date(Date.now() - Math.max(1, Number(sinceHours) || 24) * 3600_000).toISOString();
  const rows = db.all(`SELECT status, COUNT(*) AS n FROM ${TABLE} WHERE createdAt >= ? GROUP BY status`, [since]);
  const out = {};
  for (const r of rows) out[r.status] = Number(r.n) || 0;
  return out;
}

export async function pruneCodeModeRuns({ keepPerProfile = 500, maxAgeDays = 30 } = {}) {
  const db = await getAdapter();
  const cutoff = new Date(Date.now() - Math.max(1, Number(maxAgeDays) || 30) * 86400_000).toISOString();
  const byAge = db.run(`DELETE FROM ${TABLE} WHERE createdAt < ?`, [cutoff]);

  const keep = Math.max(0, Number(keepPerProfile) || 500);
  const profiles = db.all(`SELECT DISTINCT profileSlug FROM ${TABLE}`);
  let byCount = 0;
  for (const { profileSlug } of profiles) {
    const res = db.run(
      `DELETE FROM ${TABLE} WHERE id IN (
         SELECT id FROM ${TABLE} WHERE profileSlug = ? ORDER BY createdAt DESC LIMIT -1 OFFSET ?
       )`,
      [profileSlug, keep]
    );
    byCount += res?.changes ?? 0;
  }
  return { deletedByAge: byAge?.changes ?? 0, deletedByCount: byCount };
}
