import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { WORKFLOW_DEFAULTS, WORKFLOW_TRIGGER_OUTCOMES } from "../../agentRunner/workflowConfig.js";

const TABLE = "agentWorkflowTriggerEvents";
const now = () => new Date().toISOString();

function safeParseJson(text, fallback) {
  if (!text) return fallback;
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
    workflowId: row.workflowId || null,
    workflowName: row.workflowName || null,
    triggerType: row.triggerType,
    outcome: row.outcome,
    reason: row.reason || "",
    runId: row.runId || null,
    inputSummary: row.inputSummary || null,
    meta: safeParseJson(row.metaJson, {}),
    createdAt: row.createdAt,
  };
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

  if (isPostgresEnabled()) {
    try {
      await pgQuery(
        `INSERT INTO "${TABLE}"(id,"workflowId","workflowName","triggerType",outcome,reason,"runId","inputSummary","metaJson","createdAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
        [row.id, row.workflowId, row.workflowName, row.triggerType, row.outcome, row.reason, row.runId, row.inputSummary, row.metaJson, row.createdAt],
      );
      return rowToTriggerEvent(row);
    } catch { /* fall through */ }
  }

  const db = await getAdapter();
  db.run(
    `INSERT INTO ${TABLE}(id, workflowId, workflowName, triggerType, outcome, reason, runId, inputSummary, metaJson, createdAt)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [row.id, row.workflowId, row.workflowName, row.triggerType, row.outcome, row.reason, row.runId, row.inputSummary, row.metaJson, row.createdAt],
  );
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
      const res = await pgQuery(
        `SELECT * FROM "${TABLE}" ${pgWhereSql} ORDER BY "createdAt" DESC LIMIT $${pgParams.length + 1}`,
        [...pgParams, limit],
      );
      if (res?.rows) return res.rows.map(rowToTriggerEvent);
    } catch { /* fall through */ }
  }

  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${TABLE} ${whereSql} ORDER BY createdAt DESC LIMIT ?`, [...params, limit]);
  return rows.map(rowToTriggerEvent);
}

export async function pruneTriggerEvents({ maxAgeDays = WORKFLOW_DEFAULTS.eventRetentionDays } = {}) {
  const cutoff = new Date(Date.now() - Math.max(1, Number(maxAgeDays) || WORKFLOW_DEFAULTS.eventRetentionDays) * 86400000).toISOString();
  if (isPostgresEnabled()) {
    try { await pgQuery(`DELETE FROM "${TABLE}" WHERE "createdAt" < $1`, [cutoff]); return; } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(`DELETE FROM ${TABLE} WHERE createdAt < ?`, [cutoff]);
}
