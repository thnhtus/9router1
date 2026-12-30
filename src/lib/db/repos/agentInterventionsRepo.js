import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { redactDelegationText, redactStringArray } from "../../agentRunner/redact.js";
import { isOffloadEnabled, markBackendError, markBackendSuccess, resolveBackend } from "../storage/resolver.js";
import { enqueueOutbox, registerOutboxHandler } from "../storage/outbox.js";
import { supaDelete, supaGet, supaUpsert } from "../storage/remote.js";

const TABLE = "agentRunInterventions";
const ENTITY = "agentRunInterventions";
const now = () => new Date().toISOString();
const newId = () => `int-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export function rowToIntervention(row) {
  if (!row) return null;
  return {
    id: row.id,
    runId: row.runId ?? row.run_id,
    triggerType: row.triggerType ?? row.trigger_type,
    degraded: Boolean(row.degraded),
    reason: row.reason || "",
    stateReport: row.stateReport ?? row.state_report ?? "",
    affectedPaths: parseJson(row.affectedPaths ?? row.affected_paths, []),
    sessionRef: row.sessionRef ?? row.session_ref ?? null,
    createdAt: row.createdAt ?? row.created_at,
  };
}
function remoteEnvConfigured() { return isOffloadEnabled() && (isPostgresEnabled() || supabaseEnabled()); }
function remoteConfigured() { return remoteEnvConfigured() && resolveBackend(ENTITY) !== "sqlite"; }

async function sendRemote(row) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `INSERT INTO "${TABLE}"(id, "runId", "triggerType", degraded, reason, "stateReport", "affectedPaths", "sessionRef", "createdAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (id) DO UPDATE SET "runId"=EXCLUDED."runId", "triggerType"=EXCLUDED."triggerType", degraded=EXCLUDED.degraded, reason=EXCLUDED.reason, "stateReport"=EXCLUDED."stateReport", "affectedPaths"=EXCLUDED."affectedPaths", "sessionRef"=EXCLUDED."sessionRef", "createdAt"=EXCLUDED."createdAt"`,
        [row.id, row.runId, row.triggerType, row.degraded, row.reason, row.stateReport, stringifyJson(row.affectedPaths), row.sessionRef, row.createdAt],
      );
      if (!res) throw new Error("postgres intervention insert failed");
      markBackendSuccess(ENTITY, "postgres");
      return;
    } catch (e) { markBackendError(ENTITY, "postgres", e); if (!supabaseEnabled()) throw e; }
  }
  if (supabaseEnabled()) {
    await supaUpsert(ENTITY, [row], { onConflict: "id", resolution: "merge-duplicates" });
    return;
  }
  throw new Error("no remote backend configured");
}
registerOutboxHandler(ENTITY, async (payload) => { await sendRemote(payload.row); });

function writeSqlite(db, row) {
  db.run(
    `INSERT INTO ${TABLE}(id, runId, triggerType, degraded, reason, stateReport, affectedPaths, sessionRef, createdAt)
     VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET runId=excluded.runId, triggerType=excluded.triggerType, degraded=excluded.degraded, reason=excluded.reason, stateReport=excluded.stateReport, affectedPaths=excluded.affectedPaths, sessionRef=excluded.sessionRef, createdAt=excluded.createdAt`,
    [row.id, row.runId, row.triggerType, row.degraded, row.reason, row.stateReport, stringifyJson(row.affectedPaths), row.sessionRef, row.createdAt],
  );
}

export async function createIntervention({ runId, triggerType, degraded = false, reason = "", stateReport = "", affectedPaths = [], sessionRef = null }) {
  const id = newId();
  const ts = now();
  const row = {
    id, runId, triggerType, degraded: degraded ? 1 : 0,
    reason: redactDelegationText(String(reason || "")), stateReport: redactDelegationText(String(stateReport || "")),
    affectedPaths: redactStringArray(Array.isArray(affectedPaths) ? affectedPaths : []),
    sessionRef: sessionRef || null, createdAt: ts,
  };
  if (remoteEnvConfigured()) {
    const fallback = async (err) => {
      if (err) markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", err);
      const db = await getAdapter(); writeSqlite(db, row);
      await enqueueOutbox({ entity: ENTITY, op: "upsert", rowKey: row.id, payload: { row } }).catch(() => {});
    };
    if (!remoteConfigured()) { await fallback(null); return rowToIntervention(row); }
    try { await sendRemote(row); } catch (e) { await fallback(e); }
    return rowToIntervention(row);
  }
  const db = await getAdapter(); writeSqlite(db, row);
  return rowToIntervention(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function listInterventions(runId, { limit = 50 } = {}) {
  const capped = Math.min(Math.max(Number(limit) || 50, 1), 200);
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`SELECT * FROM "${TABLE}" WHERE "runId" = $1 ORDER BY "createdAt" DESC LIMIT $2`, [runId, capped]);
        if (res?.rows?.length) return res.rows.map(rowToIntervention);
      }
      if (supabaseEnabled()) {
        const rows = await supaGet(ENTITY, `select=*&run_id=eq.${encodeURIComponent(runId)}&order=created_at.desc&limit=${capped}`);
        if (Array.isArray(rows) && rows.length) return rows.map(rowToIntervention);
      }
    } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${TABLE} WHERE runId = ? ORDER BY createdAt DESC LIMIT ?`, [runId, capped]) || [];
  return rows.map(rowToIntervention);
}

export async function countInterventions(runId) {
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`SELECT COUNT(*) AS cnt FROM "${TABLE}" WHERE "runId" = $1`, [runId]);
        if (res?.rows) return Number(res.rows[0]?.cnt || 0);
      }
      if (supabaseEnabled()) {
        const rows = await supaGet(ENTITY, `select=id&run_id=eq.${encodeURIComponent(runId)}&limit=1000`);
        if (Array.isArray(rows)) return rows.length;
      }
    } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT COUNT(*) AS cnt FROM ${TABLE} WHERE runId = ?`, [runId]);
  return Number(row?.cnt || 0);
}

export async function deleteInterventionsForRun(runId) {
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) { const res = await pgQuery(`DELETE FROM "${TABLE}" WHERE "runId" = $1`, [runId]); if (res) return; }
      if (supabaseEnabled()) { await supaDelete(ENTITY, `run_id=eq.${encodeURIComponent(runId)}`); return; }
    } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  db.run(`DELETE FROM ${TABLE} WHERE runId = ?`, [runId]);
}
