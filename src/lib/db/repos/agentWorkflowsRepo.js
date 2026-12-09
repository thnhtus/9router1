import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";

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
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${WORKFLOWS_TABLE} ORDER BY createdAt DESC`);
  return rows.map(rowToWorkflow);
}

export async function getWorkflow(id) {
  const db = await getAdapter();
  return rowToWorkflow(db.get(`SELECT * FROM ${WORKFLOWS_TABLE} WHERE id = ?`, [id]));
}

export async function getWorkflowByNameOrId(nameOrId) {
  const db = await getAdapter();
  const key = String(nameOrId || "").trim();
  if (!key) return null;
  const row = db.get(`SELECT * FROM ${WORKFLOWS_TABLE} WHERE id = ? OR LOWER(name) = LOWER(?) LIMIT 1`, [key, key]);
  return rowToWorkflow(row);
}

export async function createWorkflow(data) {
  const db = await getAdapter();
  const id = uuidv4();
  const t = now();
  db.run(
    `INSERT INTO ${WORKFLOWS_TABLE}(id, name, description, triggerType, chatFilter, enabled, cooldownSeconds, stepsJson, lastFiredAt, createdAt, updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id,
      data.name,
      data.description || null,
      data.triggerType || "manual",
      data.chatFilter ? String(data.chatFilter).trim() : null,
      data.enabled !== false ? 1 : 0,
      Number(data.cooldownSeconds ?? 60),
      JSON.stringify(data.steps || []),
      null,
      t,
      t,
    ],
  );
  return getWorkflow(id);
}

export async function updateWorkflow(id, data) {
  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${WORKFLOWS_TABLE} WHERE id = ?`, [id]);
  if (!existing) return null;
  const merged = {
    name: data.name ?? existing.name,
    description: data.description !== undefined ? (data.description || null) : existing.description,
    triggerType: data.triggerType ?? existing.triggerType,
    chatFilter: data.chatFilter !== undefined ? (data.chatFilter ? String(data.chatFilter).trim() : null) : existing.chatFilter,
    enabled: data.enabled !== undefined ? (data.enabled ? 1 : 0) : existing.enabled,
    cooldownSeconds: data.cooldownSeconds !== undefined ? Number(data.cooldownSeconds) : existing.cooldownSeconds,
    stepsJson: data.steps !== undefined ? JSON.stringify(data.steps) : existing.stepsJson,
  };
  db.run(
    `UPDATE ${WORKFLOWS_TABLE} SET name=?, description=?, triggerType=?, chatFilter=?, enabled=?, cooldownSeconds=?, stepsJson=?, updatedAt=? WHERE id=?`,
    [
      merged.name,
      merged.description,
      merged.triggerType,
      merged.chatFilter,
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
  const db = await getAdapter();
  db.run(`UPDATE ${WORKFLOWS_TABLE} SET lastFiredAt=?, updatedAt=? WHERE id=?`, [ts, now(), id]);
}

export async function deleteWorkflow(id) {
  const db = await getAdapter();
  db.run(`DELETE FROM ${WORKFLOWS_TABLE} WHERE id = ?`, [id]);
}

export async function listWorkflowRuns(limit = 50) {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${RUNS_TABLE} ORDER BY createdAt DESC LIMIT ?`, [limit]);
  return rows.map(rowToWorkflowRun);
}

export async function getWorkflowRun(id) {
  const db = await getAdapter();
  return rowToWorkflowRun(db.get(`SELECT * FROM ${RUNS_TABLE} WHERE id = ?`, [id]));
}

export async function createWorkflowRun(data) {
  const db = await getAdapter();
  const id = data.id || `wrun-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const t = now();
  db.run(
    `INSERT INTO ${RUNS_TABLE}(id, workflowId, workflowName, triggerType, status, currentStepIndex, inputJson, stepResultsJson, error, startedAt, endedAt, createdAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id,
      data.workflowId,
      data.workflowName,
      data.triggerType || "manual",
      data.status || "queued",
      data.currentStepIndex ?? 0,
      JSON.stringify(data.input || {}),
      JSON.stringify(data.stepResults || []),
      data.error || null,
      data.startedAt || null,
      data.endedAt || null,
      t,
    ],
  );
  return getWorkflowRun(id);
}

export async function updateWorkflowRun(id, patch) {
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
  const db = await getAdapter();
  db.run(`DELETE FROM ${RUNS_TABLE} WHERE id = ?`, [id]);
}

export async function markInterruptedWorkflowRuns() {
  const db = await getAdapter();
  const t = now();
  db.run(
    `UPDATE ${RUNS_TABLE} SET status='interrupted', error='Interrupted by server restart', endedAt=? WHERE status IN ('queued','running')`,
    [t],
  );
}
