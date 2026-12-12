import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { pgMirrorInsert, pgMirrorUpdate, isPostgresEnabled, pgQuery } from "../postgres.js";
import { redactDelegationText, redactStringArray } from "../../agentRunner/redact.js";
import { supabaseEnabled, supabaseInsert, supabaseGet } from "../supabaseRest.js";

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

  const row = {
    id,
    sessionKey: String(sessionKey || "default").slice(0, 200),
    rig: rig ? String(rig).slice(0, 120) : null,
    seat: seat ? String(seat).slice(0, 120) : null,
    alertType: String(alertType),
    severity: severity === "high" ? "high" : "warning",
    signature: safeSig,
    consecutiveCount: Math.max(1, Number(consecutiveCount) || 1),
    affectedTargets: stringifyJson(safeTargets),
    profileSlug: profileSlug ? String(profileSlug).slice(0, 120) : null,
    toolName: toolName ? String(toolName).slice(0, 160) : null,
    summary: safeSummary,
    acknowledged: 0,
    modelAgentRunId: modelAgentRunId ? String(modelAgentRunId).slice(0, 120) : null,
    createdAt: ts,
  };
  const cols = Object.keys(row);
  db.run(
    `INSERT INTO ${TABLE}(${cols.join(", ")}) VALUES(${cols.map(() => "?").join(", ")})`,
    cols.map((c) => row[c]),
  );
  void pgMirrorInsert(TABLE, row);
  if (supabaseEnabled()) {
    void supabaseInsert("delegationAlerts", [row]).catch(() => {});
  }
  return rowToAlert(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function listDelegationAlerts({ acknowledged, alertType, modelAgentRunId, limit = 50 } = {}) {
  const clauses = [];
  const params = [];
  const pgParams = [];
  let pgIdx = 1;
  const addFilter = (col, value) => {
    clauses.push(`${col} = ?`);
    params.push(Number(value));
    pgParams.push(value);
    return `"${col}" = $${pgIdx++}`;
  };
  const pgClauses = [];
  if (acknowledged === 0 || acknowledged === 1 || acknowledged === "0" || acknowledged === "1") {
    pgClauses.push(addFilter("acknowledged", Number(acknowledged)));
  }
  if (alertType && typeof alertType === "string") {
    clauses.push("alertType = ?");
    params.push(alertType);
    pgParams.push(alertType);
    pgClauses.push(`"alertType" = $${pgIdx++}`);
  }
  if (modelAgentRunId && typeof modelAgentRunId === "string") {
    clauses.push("modelAgentRunId = ?");
    params.push(modelAgentRunId);
    pgParams.push(modelAgentRunId);
    pgClauses.push(`"modelAgentRunId" = $${pgIdx++}`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const capped = Math.min(Math.max(Number(limit) || 50, 1), 200);
  if (isPostgresEnabled()) {
    try {
      const sql = `SELECT * FROM "${TABLE}" ${pgClauses.length ? "WHERE " + pgClauses.join(" AND ") : ""} ORDER BY "createdAt" DESC LIMIT $${pgIdx}`;
      const res = await pgQuery(sql, [...pgParams, capped]);
      if (res?.rows) return res.rows.map(rowToAlert);
    } catch { /* fall through */ }
  }
  if (supabaseEnabled() && pgClauses.length === 0) {
    try {
      const rows = await supabaseGet(TABLE, `select=*&order=createdAt.desc&limit=${capped}`);
      if (Array.isArray(rows)) return rows.map(rowToAlert);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const rows = db.all(
    `SELECT * FROM ${TABLE} ${where} ORDER BY createdAt DESC LIMIT ?`,
    [...params, capped],
  ) || [];
  return rows.map(rowToAlert);
}

export async function countUnacknowledgedAlerts() {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT COUNT(*) AS cnt FROM "${TABLE}" WHERE acknowledged = 0`);
      if (res?.rows) return Number(res.rows[0]?.cnt || 0);
    } catch { /* fall through */ }
  }
  if (supabaseEnabled()) {
    try {
      const rows = await supabaseGet(TABLE, `select=id&acknowledged=eq.0`);
      if (Array.isArray(rows)) return rows.length;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT COUNT(*) AS cnt FROM ${TABLE} WHERE acknowledged = 0`);
  return Number(row?.cnt || 0);
}

export async function acknowledgeDelegationAlert(id, acknowledged = true) {
  const db = await getAdapter();
  const existing = db.get(`SELECT id FROM ${TABLE} WHERE id = ?`, [id]);
  if (!existing) return null;
  db.run(`UPDATE ${TABLE} SET acknowledged = ? WHERE id = ?`, [acknowledged ? 1 : 0, id]);
  void pgMirrorUpdate(TABLE, id, { acknowledged: acknowledged ? 1 : 0 });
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
  if (isPostgresEnabled()) void pgQuery(`DELETE FROM "${TABLE}"`).catch(() => {});
  return res?.changes ?? 0;
}

export async function pruneOldDelegationAlerts(retentionDays = 14) {
  return deleteDelegationAlerts({ olderThanDays: retentionDays });
}
