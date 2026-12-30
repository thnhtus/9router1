import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { redactDelegationText, redactStringArray } from "../../agentRunner/redact.js";
import { isOffloadEnabled, markBackendError, markBackendSuccess, resolveBackend } from "../storage/resolver.js";
import { enqueueOutbox, registerOutboxHandler } from "../storage/outbox.js";
import { supaCount, supaDelete, supaGet, supaPatch, supaUpsert } from "../storage/remote.js";
import { retentionCutoffIso } from "../storage/mapping.js";

const TABLE = "delegationAlerts";
const ENTITY = "delegationAlerts";
const now = () => new Date().toISOString();
const newId = () => `dal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function rowToAlert(row) {
  if (!row) return null;
  return {
    id: row.id,
    sessionKey: row.sessionKey ?? row.session_key,
    rig: row.rig || null,
    seat: row.seat || null,
    alertType: row.alertType ?? row.alert_type,
    severity: row.severity || "warning",
    signature: row.signature,
    consecutiveCount: Number(row.consecutiveCount ?? row.consecutive_count ?? 1),
    affectedTargets: parseJson(row.affectedTargets ?? row.affected_targets, []),
    profileSlug: row.profileSlug ?? row.profile_slug ?? null,
    toolName: row.toolName ?? row.tool_name ?? null,
    summary: row.summary || "",
    acknowledged: Boolean(row.acknowledged),
    modelAgentRunId: row.modelAgentRunId ?? row.model_agent_run_id ?? null,
    createdAt: row.createdAt ?? row.created_at,
  };
}
function remoteEnvConfigured() { return isOffloadEnabled() && (isPostgresEnabled() || supabaseEnabled()); }
function remoteConfigured() { return remoteEnvConfigured() && resolveBackend(ENTITY) !== "sqlite"; }

async function sendRemote(row) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `INSERT INTO "${TABLE}"(id, "sessionKey", rig, seat, "alertType", severity, signature, "consecutiveCount", "affectedTargets", "profileSlug", "toolName", summary, acknowledged, "modelAgentRunId", "createdAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15)
         ON CONFLICT (id) DO UPDATE SET "consecutiveCount"=EXCLUDED."consecutiveCount", "affectedTargets"=EXCLUDED."affectedTargets", summary=EXCLUDED.summary, acknowledged=EXCLUDED.acknowledged, "modelAgentRunId"=EXCLUDED."modelAgentRunId"`,
        [row.id, row.sessionKey, row.rig ?? null, row.seat ?? null, row.alertType, row.severity || "warning", row.signature, row.consecutiveCount || 1, stringifyJson(row.affectedTargets || []), row.profileSlug ?? null, row.toolName ?? null, row.summary || "", row.acknowledged ? 1 : 0, row.modelAgentRunId ?? null, row.createdAt],
      );
      if (!res) throw new Error("postgres delegation alert insert failed");
      markBackendSuccess(ENTITY, "postgres");
      return;
    } catch (e) { markBackendError(ENTITY, "postgres", e); if (!supabaseEnabled()) throw e; }
  }
  if (supabaseEnabled()) {
    await supaUpsert(ENTITY, [{
      ...row,
      affectedTargets: Array.isArray(row.affectedTargets) ? row.affectedTargets : parseJson(row.affectedTargets, []),
    }], { onConflict: "id", resolution: "merge-duplicates" });
    return;
  }
  throw new Error("no remote backend configured");
}
registerOutboxHandler(ENTITY, async (payload) => { await sendRemote(payload.row); });

function writeSqlite(db, row) {
  const cols = Object.keys(row);
  db.run(
    `INSERT INTO ${TABLE}(${cols.join(", ")}) VALUES(${cols.map(() => "?").join(", ")})
     ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== "id").map((c) => `${c} = excluded.${c}`).join(", ")}`,
    cols.map((c) => row[c]),
  );
}

export async function createDelegationAlert(data = {}) {
  const id = newId();
  const ts = now();
  const row = {
    id,
    sessionKey: String(data.sessionKey || "default").slice(0, 200),
    rig: data.rig ? String(data.rig).slice(0, 120) : null,
    seat: data.seat ? String(data.seat).slice(0, 120) : null,
    alertType: String(data.alertType),
    severity: data.severity === "high" ? "high" : "warning",
    signature: redactDelegationText(String(data.signature || data.alertType || "alert")).slice(0, 256),
    consecutiveCount: Math.max(1, Number(data.consecutiveCount) || 1),
    affectedTargets: stringifyJson(redactStringArray(Array.isArray(data.affectedTargets) ? data.affectedTargets : [])),
    profileSlug: data.profileSlug ? String(data.profileSlug).slice(0, 120) : null,
    toolName: data.toolName ? String(data.toolName).slice(0, 160) : null,
    summary: redactDelegationText(String(data.summary || "")),
    acknowledged: 0,
    modelAgentRunId: data.modelAgentRunId ? String(data.modelAgentRunId).slice(0, 120) : null,
    createdAt: ts,
  };
  if (remoteEnvConfigured()) {
    const fallback = async (err) => {
      if (err) markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", err);
      const db = await getAdapter(); writeSqlite(db, row);
      await enqueueOutbox({ entity: ENTITY, op: "upsert", rowKey: row.id, payload: { row } }).catch(() => {});
    };
    if (!remoteConfigured()) { await fallback(null); return rowToAlert(row); }
    try { await sendRemote(row); } catch (e) { await fallback(e); }
    return rowToAlert(row);
  }
  const db = await getAdapter(); writeSqlite(db, row);
  return rowToAlert(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function listDelegationAlerts({ acknowledged, alertType, modelAgentRunId, limit = 50 } = {}) {
  const capped = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const where = [];
  const params = [];
  if (acknowledged === 0 || acknowledged === 1 || acknowledged === "0" || acknowledged === "1") { where.push("acknowledged = ?"); params.push(Number(acknowledged)); }
  if (alertType) { where.push("alertType = ?"); params.push(alertType); }
  if (modelAgentRunId) { where.push("modelAgentRunId = ?"); params.push(modelAgentRunId); }
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const conds = [];
        const vals = [];
        if (acknowledged === 0 || acknowledged === 1 || acknowledged === "0" || acknowledged === "1") { vals.push(Number(acknowledged)); conds.push(`acknowledged = $${vals.length}`); }
        if (alertType) { vals.push(alertType); conds.push(`"alertType" = $${vals.length}`); }
        if (modelAgentRunId) { vals.push(modelAgentRunId); conds.push(`"modelAgentRunId" = $${vals.length}`); }
        const res = await pgQuery(`SELECT * FROM "${TABLE}" ${conds.length ? `WHERE ${conds.join(" AND ")}` : ""} ORDER BY "createdAt" DESC LIMIT $${vals.length + 1}`, [...vals, capped]);
        if (res?.rows?.length) return res.rows.map(rowToAlert);
      }
      if (supabaseEnabled()) {
        const qs = ["select=*", "order=created_at.desc", `limit=${capped}`];
        if (acknowledged !== undefined) qs.push(`acknowledged=eq.${Number(acknowledged) ? 1 : 0}`);
        if (alertType) qs.push(`alert_type=eq.${encodeURIComponent(alertType)}`);
        if (modelAgentRunId) qs.push(`model_agent_run_id=eq.${encodeURIComponent(modelAgentRunId)}`);
        const rows = await supaGet(ENTITY, qs.join("&"));
        if (Array.isArray(rows) && rows.length) return rows.map(rowToAlert);
      }
    } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${TABLE} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY createdAt DESC LIMIT ?`, [...params, capped]) || [];
  return rows.map(rowToAlert);
}

export async function countUnacknowledgedAlerts() {
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`SELECT COUNT(*) AS cnt FROM "${TABLE}" WHERE acknowledged = 0`);
        if (res?.rows) return Number(res.rows[0]?.cnt || 0);
      }
      if (supabaseEnabled()) {
        const count = await supaCount(ENTITY, "acknowledged=eq.0");
        if (typeof count === "number") return count;
      }
    } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT COUNT(*) AS cnt FROM ${TABLE} WHERE acknowledged = 0`);
  return Number(row?.cnt || 0);
}

export async function acknowledgeDelegationAlert(id, acknowledged = true) {
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`UPDATE "${TABLE}" SET acknowledged = $2 WHERE id = $1`, [id, acknowledged ? 1 : 0]);
        if (res) return getAlert(id);
      }
      if (supabaseEnabled()) {
        await supaPatch(ENTITY, `id=eq.${encodeURIComponent(id)}`, { acknowledged: acknowledged ? 1 : 0 });
        return getAlert(id);
      }
    } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]);
  if (!existing) return null;
  db.run(`UPDATE ${TABLE} SET acknowledged = ? WHERE id = ?`, [acknowledged ? 1 : 0, id]);
  return rowToAlert(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

async function getAlert(id) {
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`SELECT * FROM "${TABLE}" WHERE id = $1`, [id]);
        if (res?.rows?.[0]) return rowToAlert(res.rows[0]);
      }
      if (supabaseEnabled()) {
        const rows = await supaGet(ENTITY, `select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
        if (rows?.[0]) return rowToAlert(rows[0]);
      }
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  return rowToAlert(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function deleteDelegationAlerts({ acknowledgedOnly = true, olderThanDays = null } = {}) {
  if (olderThanDays !== null && Number.isFinite(Number(olderThanDays))) {
    const cutoff = retentionCutoffIso(Math.max(1, Number(olderThanDays)));
    if (remoteConfigured()) {
      try {
        if (isPostgresEnabled()) { const res = await pgQuery(`DELETE FROM "${TABLE}" WHERE "createdAt" < $1`, [cutoff]); if (res) return res.rowCount || 0; }
        if (supabaseEnabled()) { await supaDelete(ENTITY, `created_at=lt.${encodeURIComponent(cutoff)}`); return 0; }
      } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
    }
    const db = await getAdapter();
    const res = db.run(`DELETE FROM ${TABLE} WHERE createdAt < ?`, [cutoff]);
    return res?.changes ?? 0;
  }
  if (acknowledgedOnly) {
    if (remoteConfigured()) {
      try {
        if (isPostgresEnabled()) { const res = await pgQuery(`DELETE FROM "${TABLE}" WHERE acknowledged = 1`); if (res) return res.rowCount || 0; }
        if (supabaseEnabled()) { await supaDelete(ENTITY, "acknowledged=eq.1"); return 0; }
      } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
    }
    const db = await getAdapter();
    const res = db.run(`DELETE FROM ${TABLE} WHERE acknowledged = 1`);
    return res?.changes ?? 0;
  }
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) { const res = await pgQuery(`DELETE FROM "${TABLE}"`); if (res) return res.rowCount || 0; }
      if (supabaseEnabled()) { await supaDelete(ENTITY, "id=gt.0"); return 0; }
    } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  const res = db.run(`DELETE FROM ${TABLE}`);
  return res?.changes ?? 0;
}

export async function pruneOldDelegationAlerts(retentionDays = 14) {
  return deleteDelegationAlerts({ olderThanDays: retentionDays });
}
