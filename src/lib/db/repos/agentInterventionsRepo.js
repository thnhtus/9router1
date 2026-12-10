import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { redactDelegationText, redactStringArray } from "../../agentRunner/redact.js";

const TABLE = "agentRunInterventions";
const now = () => new Date().toISOString();
const newId = () => `int-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function rowToIntervention(row) {
  if (!row) return null;
  return {
    id: row.id,
    runId: row.runId,
    triggerType: row.triggerType,
    degraded: Boolean(row.degraded),
    reason: row.reason || "",
    stateReport: row.stateReport || "",
    affectedPaths: parseJson(row.affectedPaths, []),
    sessionRef: row.sessionRef || null,
    createdAt: row.createdAt,
  };
}

export async function createIntervention({
  runId,
  triggerType,
  degraded = false,
  reason = "",
  stateReport = "",
  affectedPaths = [],
  sessionRef = null,
}) {
  const id = newId();
  const ts = now();
  const safeReason = redactDelegationText(String(reason || ""));
  const safeReport = redactDelegationText(String(stateReport || ""));
  const safePaths = redactStringArray(Array.isArray(affectedPaths) ? affectedPaths : []);
  const row = { id, runId, triggerType, degraded: degraded ? 1 : 0, reason: safeReason, stateReport: safeReport, affectedPaths: stringifyJson(safePaths), sessionRef: sessionRef || null, createdAt: ts };
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `INSERT INTO "agentRunInterventions"(id, "runId", "triggerType", degraded, reason, "stateReport", "affectedPaths", "sessionRef", "createdAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [row.id, row.runId, row.triggerType, row.degraded, row.reason, row.stateReport, row.affectedPaths, row.sessionRef, row.createdAt],
      );
      if (res?.rows) return rowToIntervention(res.rows[0]);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(
    `INSERT INTO ${TABLE}(id, runId, triggerType, degraded, reason, stateReport, affectedPaths, sessionRef, createdAt)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [id, runId, triggerType, degraded ? 1 : 0, safeReason, safeReport, stringifyJson(safePaths), sessionRef || null, ts],
  );
  return rowToIntervention(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function listInterventions(runId, { limit = 50 } = {}) {
  const capped = Math.min(Math.max(Number(limit) || 50, 1), 200);
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `SELECT * FROM "agentRunInterventions" WHERE "runId" = $1 ORDER BY "createdAt" DESC LIMIT $2`,
        [runId, capped],
      );
      if (res?.rows) return res.rows.map(rowToIntervention);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const rows = db.all(
    `SELECT * FROM ${TABLE} WHERE runId = ? ORDER BY createdAt DESC LIMIT ?`,
    [runId, capped],
  ) || [];
  return rows.map(rowToIntervention);
}

export async function countInterventions(runId) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT COUNT(*) AS cnt FROM "agentRunInterventions" WHERE "runId" = $1`, [runId]);
      if (res?.rows) return Number(res.rows[0]?.cnt || 0);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT COUNT(*) AS cnt FROM ${TABLE} WHERE runId = ?`, [runId]);
  return Number(row?.cnt || 0);
}

export async function deleteInterventionsForRun(runId) {
  if (isPostgresEnabled()) {
    try {
      await pgQuery(`DELETE FROM "agentRunInterventions" WHERE "runId" = $1`, [runId]);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(`DELETE FROM ${TABLE} WHERE runId = ?`, [runId]);
}