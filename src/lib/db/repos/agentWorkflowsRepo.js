import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { ACTIVE_RUN_STATUS_SQL, queryRunSummary } from "../helpers/runSummary.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled, supabaseInsert, supabaseGet } from "../supabaseRest.js";

const WORKFLOWS_TABLE = "agentWorkflows";
const RUNS_TABLE = "agentWorkflowRuns";
const now = () => new Date().toISOString();

function safeParseJson(text, fallback) {
  if (!text) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function rowToWorkflow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    description: row.description || "",
    triggerType: row.triggerType || "manual",
    chatFilter: row.chatFilter || "",
    autoSelect: !!row.autoSelect,
    enabled: !!row.enabled,
    cooldownSeconds: Number(row.cooldownSeconds ?? 60),
    steps: safeParseJson(row.stepsJson, []),
    lastFiredAt: row.lastFiredAt || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function rowToWorkflowRun(row) {
  if (!row) return null;
  return {
    id: row.id,
    workflowId: row.workflowId,
    workflowName: row.workflowName,
    triggerType: row.triggerType || "manual",
    status: row.status,
    currentStepIndex: Number(row.currentStepIndex ?? 0),
    input: safeParseJson(row.inputJson, {}),
    stepResults: safeParseJson(row.stepResultsJson, []),
    error: row.error || null,
    startedAt: row.startedAt || null,
    endedAt: row.endedAt || null,
    createdAt: row.createdAt,
  };
}

export async function listWorkflows() {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "${WORKFLOWS_TABLE}" ORDER BY "createdAt" DESC`);
      if (res?.rows) return res.rows.map(rowToWorkflow);
    } catch { /* fall through */ }
  }
  if (supabaseEnabled()) {
    try {
      const rows = await supabaseGet(WORKFLOWS_TABLE, `select=*&order=createdAt.desc`);
      if (Array.isArray(rows)) return rows.map(rowToWorkflow);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${WORKFLOWS_TABLE} ORDER BY createdAt DESC`);
  return rows.map(rowToWorkflow);
}

export async function getWorkflow(id) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "${WORKFLOWS_TABLE}" WHERE id = $1`, [id]);
      if (res?.rows?.[0]) return rowToWorkflow(res.rows[0]);
    } catch { /* fall through */ }
  }
  if (supabaseEnabled()) {
    try {
      const rows = await supabaseGet(WORKFLOWS_TABLE, `select=*&id=eq.${encodeURIComponent(id)}`);
      if (Array.isArray(rows) && rows[0]) return rowToWorkflow(rows[0]);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  return rowToWorkflow(db.get(`SELECT * FROM ${WORKFLOWS_TABLE} WHERE id = ?`, [id]));
}

export async function getWorkflowByNameOrId(nameOrId) {
  const key = String(nameOrId || "").trim();
  if (!key) return null;
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "${WORKFLOWS_TABLE}" WHERE id = $1 OR LOWER(name) = LOWER($2) LIMIT 1`, [key, key]);
      if (res?.rows?.[0]) return rowToWorkflow(res.rows[0]);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM ${WORKFLOWS_TABLE} WHERE id = ? OR LOWER(name) = LOWER(?) LIMIT 1`, [key, key]);
  return rowToWorkflow(row);
}

export async function createWorkflow(data) {
  const id = uuidv4();
  const t = now();
  const description = data.description || null;
  const triggerType = data.triggerType || "manual";
  const chatFilter = data.chatFilter ? String(data.chatFilter).trim() : null;
  const enabled = data.enabled !== false ? 1 : 0;
  const cooldownSeconds = Number(data.cooldownSeconds ?? 60);
  const stepsJson = JSON.stringify(data.steps || []);

  if (isPostgresEnabled()) {
    try {
      await pgQuery(
        `INSERT INTO "${WORKFLOWS_TABLE}"(id, name, description, "triggerType", "chatFilter", "autoSelect", enabled, "cooldownSeconds", "stepsJson", "lastFiredAt", "createdAt", "updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12)`,
        [id, data.name, description, triggerType, chatFilter, Number(!!data.autoSelect), !!enabled, cooldownSeconds, stepsJson, null, t, t],
      );
      return getWorkflow(id);
    } catch { /* fall through */ }
  }

  const db = await getAdapter();
  db.run(
    `INSERT INTO ${WORKFLOWS_TABLE}(id, name, description, triggerType, chatFilter, autoSelect, enabled, cooldownSeconds, stepsJson, lastFiredAt, createdAt, updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, data.name, description, triggerType, chatFilter, Number(!!data.autoSelect), enabled, cooldownSeconds, stepsJson, null, t, t],
  );
  if (supabaseEnabled()) {
    void supabaseInsert("agentWorkflows", [{
      id, name: data.name, description, triggerType, chatFilter, autoSelect: Number(!!data.autoSelect),
      enabled, cooldownSeconds, stepsJson, lastFiredAt: null, createdAt: t, updatedAt: t,
    }]).catch(() => {});
  }
  return getWorkflow(id);
}

export async function updateWorkflow(id, data) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "${WORKFLOWS_TABLE}" WHERE id = $1`, [id]);
      const existing = res?.rows?.[0];
      if (existing) {
        const merged = {
          name: data.name ?? existing.name,
          description: data.description !== undefined ? (data.description || null) : existing.description,
          triggerType: data.triggerType ?? existing.triggerType,
          chatFilter: data.chatFilter !== undefined ? (data.chatFilter ? String(data.chatFilter).trim() : null) : existing.chatFilter,
          autoSelect: data.autoSelect !== undefined ? (!!data.autoSelect) : !!existing.autoSelect,
          enabled: data.enabled !== undefined ? !!data.enabled : !!existing.enabled,
          cooldownSeconds: data.cooldownSeconds !== undefined ? Number(data.cooldownSeconds) : Number(existing.cooldownSeconds ?? 60),
          stepsJson: data.steps !== undefined ? JSON.stringify(data.steps) : (typeof existing.stepsJson === "string" ? existing.stepsJson : JSON.stringify(existing.stepsJson || [])),
        };
        await pgQuery(
          `UPDATE "${WORKFLOWS_TABLE}" SET name=$2, description=$3, "triggerType"=$4, "chatFilter"=$5, "autoSelect"=$6, enabled=$7, "cooldownSeconds"=$8, "stepsJson"=$9::jsonb, "updatedAt"=$10 WHERE id=$1`,
          [id, merged.name, merged.description, merged.triggerType, merged.chatFilter, merged.autoSelect ? 1 : 0, merged.enabled, merged.cooldownSeconds, merged.stepsJson, now()],
        );
        return getWorkflow(id);
      }
    } catch { /* fall through */ }
  }

  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${WORKFLOWS_TABLE} WHERE id = ?`, [id]);
  if (!existing) return null;
  const merged = {
    name: data.name ?? existing.name,
    description: data.description !== undefined ? (data.description || null) : existing.description,
    triggerType: data.triggerType ?? existing.triggerType,
    chatFilter: data.chatFilter !== undefined ? (data.chatFilter ? String(data.chatFilter).trim() : null) : existing.chatFilter,
    autoSelect: data.autoSelect !== undefined ? (data.autoSelect ? 1 : 0) : (existing.autoSelect ? 1 : 0),
    enabled: data.enabled !== undefined ? (data.enabled ? 1 : 0) : existing.enabled,
    cooldownSeconds: data.cooldownSeconds !== undefined ? Number(data.cooldownSeconds) : existing.cooldownSeconds,
    stepsJson: data.steps !== undefined ? JSON.stringify(data.steps) : existing.stepsJson,
  };
  db.run(
    `UPDATE ${WORKFLOWS_TABLE} SET name=?, description=?, triggerType=?, chatFilter=?, autoSelect=?, enabled=?, cooldownSeconds=?, stepsJson=?, updatedAt=? WHERE id=?`,
    [
      merged.name,
      merged.description,
      merged.triggerType,
      merged.chatFilter,
      merged.autoSelect,
      merged.enabled,
      merged.cooldownSeconds,
      merged.stepsJson,
      now(),
      id,
    ],
  );
  return getWorkflow(id);
}

export async function setWorkflowLastFiredAt(id, ts = now()) {
  if (isPostgresEnabled()) {
    try {
      await pgQuery(`UPDATE "${WORKFLOWS_TABLE}" SET "lastFiredAt"=$2, "updatedAt"=$3 WHERE id=$1`, [id, ts, now()]);
      return;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(`UPDATE ${WORKFLOWS_TABLE} SET lastFiredAt=?, updatedAt=? WHERE id=?`, [ts, now(), id]);
}

export async function deleteWorkflow(id) {
  if (isPostgresEnabled()) {
    try {
      await pgQuery(`DELETE FROM "${WORKFLOWS_TABLE}" WHERE id = $1`, [id]);
      return;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(`DELETE FROM ${WORKFLOWS_TABLE} WHERE id = ?`, [id]);
}

export async function listWorkflowRuns(limit = 50) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 500);
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "${RUNS_TABLE}" ORDER BY "createdAt" DESC LIMIT $1`, [lim]);
      if (res?.rows) return res.rows.map(rowToWorkflowRun);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${RUNS_TABLE} ORDER BY createdAt DESC LIMIT ?`, [lim]);
  return rows.map(rowToWorkflowRun);
}

export async function getWorkflowRun(id) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "${RUNS_TABLE}" WHERE id = $1`, [id]);
      if (res?.rows?.[0]) return rowToWorkflowRun(res.rows[0]);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  return rowToWorkflowRun(db.get(`SELECT * FROM ${RUNS_TABLE} WHERE id = ?`, [id]));
}

export async function createWorkflowRun(data) {
  const id = data.id || `wrun-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const t = now();
  const triggerType = data.triggerType || "manual";
  const status = data.status || "queued";
  const currentStepIndex = data.currentStepIndex ?? 0;
  const inputJson = JSON.stringify(data.input || {});
  const stepResultsJson = JSON.stringify(data.stepResults || []);
  const error = data.error || null;
  const startedAt = data.startedAt || null;
  const endedAt = data.endedAt || null;

  if (isPostgresEnabled()) {
    try {
      await pgQuery(
        `INSERT INTO "${RUNS_TABLE}"(id, "workflowId", "workflowName", "triggerType", status, "currentStepIndex", "inputJson", "stepResultsJson", error, "startedAt", "endedAt", "createdAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12)`,
        [id, data.workflowId, data.workflowName, triggerType, status, currentStepIndex, inputJson, stepResultsJson, error, startedAt, endedAt, t],
      );
      return getWorkflowRun(id);
    } catch { /* fall through */ }
  }

  const db = await getAdapter();
  db.run(
    `INSERT INTO ${RUNS_TABLE}(id, workflowId, workflowName, triggerType, status, currentStepIndex, inputJson, stepResultsJson, error, startedAt, endedAt, createdAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, data.workflowId, data.workflowName, triggerType, status, currentStepIndex, inputJson, stepResultsJson, error, startedAt, endedAt, t],
  );
  return getWorkflowRun(id);
}

export async function updateWorkflowRun(id, patch) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "${RUNS_TABLE}" WHERE id = $1`, [id]);
      const existing = res?.rows?.[0];
      if (existing) {
        const existingSteps = typeof existing.stepResultsJson === "string" ? existing.stepResultsJson : JSON.stringify(existing.stepResultsJson || []);
        const merged = {
          status: patch.status ?? existing.status,
          currentStepIndex: patch.currentStepIndex ?? existing.currentStepIndex,
          stepResultsJson: patch.stepResults !== undefined ? JSON.stringify(patch.stepResults) : existingSteps,
          error: patch.error !== undefined ? patch.error : existing.error,
          startedAt: patch.startedAt !== undefined ? patch.startedAt : existing.startedAt,
          endedAt: patch.endedAt !== undefined ? patch.endedAt : existing.endedAt,
        };
        await pgQuery(
          `UPDATE "${RUNS_TABLE}" SET status=$2, "currentStepIndex"=$3, "stepResultsJson"=$4::jsonb, error=$5, "startedAt"=$6, "endedAt"=$7 WHERE id=$1`,
          [id, merged.status, merged.currentStepIndex, merged.stepResultsJson, merged.error, merged.startedAt, merged.endedAt],
        );
        return getWorkflowRun(id);
      }
    } catch { /* fall through */ }
  }

  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${RUNS_TABLE} WHERE id = ?`, [id]);
  if (!existing) return null;
  const merged = {
    status: patch.status ?? existing.status,
    currentStepIndex: patch.currentStepIndex ?? existing.currentStepIndex,
    stepResultsJson: patch.stepResults !== undefined ? JSON.stringify(patch.stepResults) : existing.stepResultsJson,
    error: patch.error !== undefined ? patch.error : existing.error,
    startedAt: patch.startedAt !== undefined ? patch.startedAt : existing.startedAt,
    endedAt: patch.endedAt !== undefined ? patch.endedAt : existing.endedAt,
  };
  db.run(
    `UPDATE ${RUNS_TABLE} SET status=?, currentStepIndex=?, stepResultsJson=?, error=?, startedAt=?, endedAt=? WHERE id=?`,
    [merged.status, merged.currentStepIndex, merged.stepResultsJson, merged.error, merged.startedAt, merged.endedAt, id],
  );
  return getWorkflowRun(id);
}

export async function deleteWorkflowRun(id) {
  if (isPostgresEnabled()) {
    try {
      await pgQuery(`DELETE FROM "${RUNS_TABLE}" WHERE id = $1`, [id]);
      return;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(`DELETE FROM ${RUNS_TABLE} WHERE id = ?`, [id]);
}

export async function markInterruptedWorkflowRuns() {
  const t = now();
  if (isPostgresEnabled()) {
    try {
      await pgQuery(
        `UPDATE "${RUNS_TABLE}" SET status='interrupted', error='Interrupted by server restart', "endedAt"=$1 WHERE status IN ('queued','running')`,
        [t],
      );
      return;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(
    `UPDATE ${RUNS_TABLE} SET status='interrupted', error='Interrupted by server restart', endedAt=? WHERE status IN ('queued','running')`,
    [t],
  );
}

export async function summarizeWorkflowRuns(cutoffIso = null) {
  if (isPostgresEnabled()) {
    try {
      const period = cutoffIso ? `"createdAt" >= $1` : "1=1";
      const res = await pgQuery(
        `SELECT
           COALESCE(SUM(CASE WHEN ${period} THEN 1 ELSE 0 END), 0) AS total,
           COALESCE(SUM(CASE WHEN status IN (${ACTIVE_RUN_STATUS_SQL}) THEN 1 ELSE 0 END), 0) AS active,
           COALESCE(SUM(CASE WHEN ${period} AND status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
           COALESCE(SUM(CASE WHEN ${period} AND status IN ('failed','timeout','error') THEN 1 ELSE 0 END), 0) AS failed
         FROM "${RUNS_TABLE}"`,
        cutoffIso ? [cutoffIso] : [],
      );
      if (res?.rows?.[0]) {
        const r = res.rows[0];
        return { total: Number(r.total) || 0, active: Number(r.active) || 0, succeeded: Number(r.succeeded) || 0, failed: Number(r.failed) || 0 };
      }
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  return queryRunSummary(db, RUNS_TABLE, { cutoffIso });
}

export async function listActiveWorkflowRuns() {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `SELECT id, "workflowName", status, "startedAt", "createdAt" FROM "${RUNS_TABLE}" WHERE status IN (${ACTIVE_RUN_STATUS_SQL}) ORDER BY "createdAt" DESC`,
      );
      if (res?.rows) return res.rows;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  return db.all(
    `SELECT id, workflowName, status, startedAt, createdAt FROM ${RUNS_TABLE} WHERE status IN (${ACTIVE_RUN_STATUS_SQL}) ORDER BY createdAt DESC`,
  ) || [];
}
