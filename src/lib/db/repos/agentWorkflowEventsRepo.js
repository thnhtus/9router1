import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { WORKFLOW_DEFAULTS, WORKFLOW_TRIGGER_OUTCOMES } from "../../agentRunner/workflowConfig.js";
import { isOffloadEnabled, markBackendError, markBackendSuccess, resolveBackend } from "../storage/resolver.js";
import { enqueueOutbox, registerOutboxHandler } from "../storage/outbox.js";
import { supaDelete, supaGet, supaUpsert } from "../storage/remote.js";
import { retentionCutoffIso } from "../storage/mapping.js";

const TABLE = "agentWorkflowTriggerEvents";
const ENTITY = "agentWorkflowTriggerEvents";
const now = () => new Date().toISOString();

function safeParseJson(text, fallback) {
  if (!text) return fallback;
  if (typeof text === "object") return text;
  try { return JSON.parse(text); } catch { return fallback; }
}
function capSummary(value, max = 2000) {
  const s = value == null ? "" : String(value);
  return s.length > max ? `${s.slice(0, max - 15)}...[truncated]` : s;
}

export function rowToTriggerEvent(row) {
  if (!row) return null;
  return {
    id: row.id,
    workflowId: row.workflowId ?? row.workflow_id ?? null,
    workflowName: row.workflowName ?? row.workflow_name ?? null,
    triggerType: row.triggerType ?? row.trigger_type,
    outcome: row.outcome,
    reason: row.reason || "",
    runId: row.runId ?? row.run_id ?? null,
    inputSummary: row.inputSummary ?? row.input_summary ?? null,
    meta: safeParseJson(row.metaJson ?? row.meta ?? row.meta_json, {}),
    createdAt: row.createdAt ?? row.created_at,
  };
}

function remoteEnvConfigured() {
  return isOffloadEnabled() && (isPostgresEnabled() || supabaseEnabled());
}
function remoteConfigured() {
  return remoteEnvConfigured() && resolveBackend(ENTITY) !== "sqlite";
}

function toDbRow(row) {
  return {
    id: row.id, workflowId: row.workflowId, workflowName: row.workflowName,
    triggerType: row.triggerType, outcome: row.outcome, reason: row.reason,
    runId: row.runId, inputSummary: row.inputSummary, metaJson: row.metaJson ?? row.meta,
    createdAt: row.createdAt,
  };
}

async function sendRemote(row) {
  const dbRow = toDbRow(row);
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `INSERT INTO "${TABLE}"(id,"workflowId","workflowName","triggerType",outcome,reason,"runId","inputSummary","metaJson","createdAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
         ON CONFLICT (id) DO UPDATE SET "workflowId"=EXCLUDED."workflowId","workflowName"=EXCLUDED."workflowName","triggerType"=EXCLUDED."triggerType",outcome=EXCLUDED.outcome,reason=EXCLUDED.reason,"runId"=EXCLUDED."runId","inputSummary"=EXCLUDED."inputSummary","metaJson"=EXCLUDED."metaJson","createdAt"=EXCLUDED."createdAt"`,
        [dbRow.id, dbRow.workflowId, dbRow.workflowName, dbRow.triggerType, dbRow.outcome, dbRow.reason, dbRow.runId, dbRow.inputSummary, String(dbRow.metaJson ?? "{}"), dbRow.createdAt],
      );
      if (!res) throw new Error("postgres trigger event insert failed");
      markBackendSuccess(ENTITY, "postgres");
      return;
    } catch (e) {
      markBackendError(ENTITY, "postgres", e);
      if (!supabaseEnabled()) throw e;
    }
  }
  if (supabaseEnabled()) {
    const supaRow = { ...dbRow, meta: safeParseJson(dbRow.metaJson, {}) };
    delete supaRow.metaJson;
    await supaUpsert(ENTITY, [supaRow], { onConflict: "id", resolution: "merge-duplicates" });
    return;
  }
  throw new Error("no remote backend configured");
}
registerOutboxHandler(ENTITY, async (payload) => { await sendRemote(payload.row); });

function writeSqlite(db, row) {
  db.run(
    `INSERT INTO ${TABLE}(id, workflowId, workflowName, triggerType, outcome, reason, runId, inputSummary, metaJson, createdAt)
     VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET workflowId=excluded.workflowId, workflowName=excluded.workflowName, triggerType=excluded.triggerType, outcome=excluded.outcome, reason=excluded.reason, runId=excluded.runId, inputSummary=excluded.inputSummary, metaJson=excluded.metaJson, createdAt=excluded.createdAt`,
    [row.id, row.workflowId, row.workflowName, row.triggerType, row.outcome, row.reason, row.runId, row.inputSummary, row.metaJson, row.createdAt],
  );
}

export async function createTriggerEvent(data = {}) {
  const id = data.id || uuidv4();
  const t = now();
  const row = {
    id,
    workflowId: data.workflowId || null,
    workflowName: data.workflowName || null,
    triggerType: data.triggerType || "manual",
    outcome: data.outcome || WORKFLOW_TRIGGER_OUTCOMES.FAILED,
    reason: capSummary(data.reason || "", 500),
    runId: data.runId || null,
    inputSummary: data.inputSummary ? capSummary(data.inputSummary, 2000) : null,
    metaJson: JSON.stringify(data.meta && typeof data.meta === "object" ? data.meta : {}),
    createdAt: data.createdAt || t,
  };
  if (remoteEnvConfigured()) {
    const fallback = async (err) => {
      if (err) markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", err);
      const db = await getAdapter();
      writeSqlite(db, row);
      await enqueueOutbox({ entity: ENTITY, op: "upsert", rowKey: row.id, payload: { row: { ...row, meta: safeParseJson(row.metaJson, {}) } } }).catch(() => {});
    };
    if (!remoteConfigured()) { await fallback(null); return rowToTriggerEvent(row); }
    try { await sendRemote(row); } catch (e) { await fallback(e); }
    return rowToTriggerEvent(row);
  }
  const db = await getAdapter();
  writeSqlite(db, row);
  return rowToTriggerEvent(row);
}

export async function listTriggerEvents(filters = {}) {
  const limit = Math.min(Math.max(Number(filters.limit) || 50, 1), 200);
  const where = [];
  const params = [];
  const pgWhere = [];
  const pgParams = [];
  if (filters.workflowId) { where.push("workflowId = ?"); params.push(filters.workflowId); pgWhere.push(`"workflowId" = $${pgParams.length + 1}`); pgParams.push(filters.workflowId); }
  if (filters.triggerType) { where.push("triggerType = ?"); params.push(filters.triggerType); pgWhere.push(`"triggerType" = $${pgParams.length + 1}`); pgParams.push(filters.triggerType); }
  if (filters.outcome) { where.push("outcome = ?"); params.push(filters.outcome); pgWhere.push(`outcome = $${pgParams.length + 1}`); pgParams.push(filters.outcome); }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const pgWhereSql = pgWhere.length ? `WHERE ${pgWhere.join(" AND ")}` : "";
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "${TABLE}" ${pgWhereSql} ORDER BY "createdAt" DESC LIMIT $${pgParams.length + 1}`, [...pgParams, limit]);
      if (res?.rows) { markBackendSuccess(ENTITY, "postgres"); if (res.rows.length) return res.rows.map(rowToTriggerEvent); }
    } catch { /* fall through */ }
  }
  if (remoteConfigured() && supabaseEnabled()) {
    try {
      const qs = ["select=*", "order=created_at.desc", `limit=${limit}`];
      if (filters.workflowId) qs.push(`workflow_id=eq.${encodeURIComponent(filters.workflowId)}`);
      if (filters.triggerType) qs.push(`trigger_type=eq.${encodeURIComponent(filters.triggerType)}`);
      if (filters.outcome) qs.push(`outcome=eq.${encodeURIComponent(filters.outcome)}`);
      const rows = await supaGet(ENTITY, qs.join("&"));
      if (Array.isArray(rows)) {
        if (rows.length) return rows.map(rowToTriggerEvent);
        // fall through to legacy SQLite during migration if remote empty
      }
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${TABLE} ${whereSql} ORDER BY createdAt DESC LIMIT ?`, [...params, limit]);
  return rows.map(rowToTriggerEvent);
}

export async function pruneTriggerEvents({ maxAgeDays = WORKFLOW_DEFAULTS.eventRetentionDays } = {}) {
  const days = Math.max(1, Number(maxAgeDays) || WORKFLOW_DEFAULTS.eventRetentionDays);
  const cutoff = retentionCutoffIso(days);
  if (isPostgresEnabled()) {
    const res = await pgQuery(`DELETE FROM "${TABLE}" WHERE "createdAt" < $1`, [cutoff]);
    if (res) return res.rowCount || 0;
  }
  if (remoteConfigured() && supabaseEnabled()) {
    try { await supaDelete(ENTITY, `created_at=lt.${encodeURIComponent(cutoff)}`); } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const res = db.run(`DELETE FROM ${TABLE} WHERE createdAt < ?`, [cutoff]);
  return res?.changes || 0;
}
