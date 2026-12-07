import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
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
  const db = await getAdapter();
  const id = newId();
  const ts = now();
  const safeReason = redactDelegationText(String(reason || ""));
  const safeReport = redactDelegationText(String(stateReport || ""));
  const safePaths = redactStringArray(Array.isArray(affectedPaths) ? affectedPaths : []);
  db.run(
    `INSERT INTO ${TABLE}(id, runId, triggerType, degraded, reason, stateReport, affectedPaths, sessionRef, createdAt)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [id, runId, triggerType, degraded ? 1 : 0, safeReason, safeReport, stringifyJson(safePaths), sessionRef || null, ts],
  );
  return rowToIntervention(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function listInterventions(runId, { limit = 50 } = {}) {
  const db = await getAdapter();
  const rows = db.all(
    `SELECT * FROM ${TABLE} WHERE runId = ? ORDER BY createdAt DESC LIMIT ?`,
    [runId, Math.min(Math.max(Number(limit) || 50, 1), 200)],
  ) || [];
  return rows.map(rowToIntervention);
}

export async function countInterventions(runId) {
  const db = await getAdapter();
  const row = db.get(`SELECT COUNT(*) AS cnt FROM ${TABLE} WHERE runId = ?`, [runId]);
  return Number(row?.cnt || 0);
}

export async function deleteInterventionsForRun(runId) {
  const db = await getAdapter();
  db.run(`DELETE FROM ${TABLE} WHERE runId = ?`, [runId]);
}
