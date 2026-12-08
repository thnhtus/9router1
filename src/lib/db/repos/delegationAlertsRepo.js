import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { redactDelegationText, redactStringArray } from "../../agentRunner/redact.js";

const TABLE = "delegationAlerts";
const now = () => new Date().toISOString();
const newId = () => `dal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function rowToAlert(row) {
  if (!row) return null;
  return {
    id: row.id,
    sessionKey: row.sessionKey,
    rig: row.rig || null,
    seat: row.seat || null,
    alertType: row.alertType,
    severity: row.severity || "warning",
    signature: row.signature,
    consecutiveCount: Number(row.consecutiveCount || 1),
    affectedTargets: parseJson(row.affectedTargets, []),
    profileSlug: row.profileSlug || null,
    toolName: row.toolName || null,
    summary: row.summary || "",
    acknowledged: Boolean(row.acknowledged),
    modelAgentRunId: row.modelAgentRunId || null,
    createdAt: row.createdAt,
  };
}

export async function createDelegationAlert({
  sessionKey = "default",
  rig = null,
  seat = null,
  alertType,
  severity = "warning",
  signature,
  consecutiveCount = 1,
  affectedTargets = [],
  profileSlug = null,
  toolName = null,
  summary = "",
  modelAgentRunId = null,
}) {
  const db = await getAdapter();
  const id = newId();
  const ts = now();
  const safeTargets = redactStringArray(Array.isArray(affectedTargets) ? affectedTargets : []);
  const safeSummary = redactDelegationText(String(summary || ""));
  const safeSig = redactDelegationText(String(signature || alertType || "alert")).slice(0, 256);

  db.run(
    `INSERT INTO ${TABLE}(
      id, sessionKey, rig, seat, alertType, severity, signature,
      consecutiveCount, affectedTargets, profileSlug, toolName, summary, acknowledged, modelAgentRunId, createdAt
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)`,
    [
      id,
      String(sessionKey || "default").slice(0, 200),
      rig ? String(rig).slice(0, 120) : null,
      seat ? String(seat).slice(0, 120) : null,
      String(alertType),
      severity === "high" ? "high" : "warning",
      safeSig,
      Math.max(1, Number(consecutiveCount) || 1),
      stringifyJson(safeTargets),
      profileSlug ? String(profileSlug).slice(0, 120) : null,
      toolName ? String(toolName).slice(0, 160) : null,
      safeSummary,
      modelAgentRunId ? String(modelAgentRunId).slice(0, 120) : null,
      ts,
    ],
  );
  return rowToAlert(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function listDelegationAlerts({ acknowledged, alertType, modelAgentRunId, limit = 50 } = {}) {
  const db = await getAdapter();
  const clauses = [];
  const params = [];
  if (acknowledged === 0 || acknowledged === 1 || acknowledged === "0" || acknowledged === "1") {
    clauses.push("acknowledged = ?");
    params.push(Number(acknowledged));
  }
  if (alertType && typeof alertType === "string") {
    clauses.push("alertType = ?");
    params.push(alertType);
  }
  if (modelAgentRunId && typeof modelAgentRunId === "string") {
    clauses.push("modelAgentRunId = ?");
    params.push(modelAgentRunId);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const capped = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const rows = db.all(
    `SELECT * FROM ${TABLE} ${where} ORDER BY createdAt DESC LIMIT ?`,
    [...params, capped],
  ) || [];
  return rows.map(rowToAlert);
}

export async function countUnacknowledgedAlerts() {
  const db = await getAdapter();
  const row = db.get(`SELECT COUNT(*) AS cnt FROM ${TABLE} WHERE acknowledged = 0`);
  return Number(row?.cnt || 0);
}

export async function acknowledgeDelegationAlert(id, acknowledged = true) {
  const db = await getAdapter();
  const existing = db.get(`SELECT id FROM ${TABLE} WHERE id = ?`, [id]);
  if (!existing) return null;
  db.run(`UPDATE ${TABLE} SET acknowledged = ? WHERE id = ?`, [acknowledged ? 1 : 0, id]);
  return rowToAlert(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function deleteDelegationAlerts({ acknowledgedOnly = true, olderThanDays = null } = {}) {
  const db = await getAdapter();
  if (olderThanDays !== null && Number.isFinite(Number(olderThanDays))) {
    const cutoff = new Date(Date.now() - Math.max(1, Number(olderThanDays)) * 86400000).toISOString();
    const res = db.run(`DELETE FROM ${TABLE} WHERE createdAt < ?`, [cutoff]);
    return res?.changes ?? 0;
  }
  if (acknowledgedOnly) {
    const res = db.run(`DELETE FROM ${TABLE} WHERE acknowledged = 1`);
    return res?.changes ?? 0;
  }
  const res = db.run(`DELETE FROM ${TABLE}`);
  return res?.changes ?? 0;
}

export async function pruneOldDelegationAlerts(retentionDays = 14) {
  return deleteDelegationAlerts({ olderThanDays: retentionDays });
}
