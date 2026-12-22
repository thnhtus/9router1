import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { ACTIVE_RUN_STATUS_SQL, queryRunSummary } from "../helpers/runSummary.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled, supabaseInsert, supabaseGet } from "../supabaseRest.js";
import { WORKFLOW_DEFAULTS, WORKFLOW_RUN_STATUSES, capText, clampInt, normalizeWorkflowConfig } from "../../agentRunner/workflowConfig.js";
import { isValidCron5, getNextCronRunAt } from "../../agentRunner/workflowScheduler.js";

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

function normalizeSteps(steps = []) {
  return (Array.isArray(steps) ? steps : []).map((s, idx) => {
    const type = s?.type;
    const base = {
      id: s?.id || `step-${idx + 1}`,
      name: s?.name || `Step ${idx + 1}`,
      type,
      prompt: String(s?.prompt || ""),
      onFailure: s?.onFailure === "continue" ? "continue" : "stop",
      timeoutMs: s?.timeoutMs == null ? undefined : clampInt(s.timeoutMs, { min: 1000, max: 900000, fallback: WORKFLOW_DEFAULTS.maxStepTimeoutMs }),
      retries: s?.retries == null ? undefined : clampInt(s.retries, { min: 0, max: 2, fallback: WORKFLOW_DEFAULTS.maxRetries }),
    };
    if (type === "model-agent") {
      return { ...base, model: String(s?.model || "").trim(), system: s?.system ? String(s.system) : "" };
    }
    return {
      ...base,
      agent: String(s?.agent || "").trim(),
      cwd: s?.cwd ? String(s.cwd).trim() : undefined,
      delegationLevel: s?.delegationLevel || "partial",
      inScope: Array.isArray(s?.inScope) ? s.inScope : [],
      outOfScope: Array.isArray(s?.outOfScope) ? s.outOfScope : [],
      constraints: Array.isArray(s?.constraints) ? s.constraints : [],
      ambiguityProtocol: s?.ambiguityProtocol || "stop-and-ask",
      autoInterruptOnViolation: !!s?.autoInterruptOnViolation,
    };
  });
}

function computeNextRunAt(triggerType, scheduleCron, from = new Date()) {
  if (triggerType !== "schedule" || !scheduleCron) return null;
  return getNextCronRunAt(scheduleCron, from);
}

export function rowToWorkflow(row) {
  if (!row) return null;
  const cfg = normalizeWorkflowConfig(row, {});
  return {
    id: row.id,
    name: row.name,
    description: row.description || "",
    triggerType: row.triggerType || "manual",
    chatFilter: row.chatFilter || "",
    autoSelect: !!row.autoSelect,
    scheduleCron: row.scheduleCron || "",
    scheduleTimezone: row.scheduleTimezone || "server-local",
    enabled: !!row.enabled,
    cooldownSeconds: Number(row.cooldownSeconds ?? 60),
    maxStepTimeoutMs: cfg.maxStepTimeoutMs,
    maxRunTimeoutMs: cfg.maxRunTimeoutMs,
    maxRetries: cfg.maxRetries,
    concurrencyPolicy: row.concurrencyPolicy || "skip-when-active",
    steps: normalizeSteps(safeParseJson(row.stepsJson, [])),
    lastFiredAt: row.lastFiredAt || null,
    lastRunStatus: row.lastRunStatus || null,
    nextRunAt: row.nextRunAt || null,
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
    triggerEventId: row.triggerEventId || null,
    status: row.status,
    skipReason: row.skipReason || null,
    currentStepIndex: Number(row.currentStepIndex ?? 0),
    attemptCount: Number(row.attemptCount ?? 0),
    input: safeParseJson(row.inputJson, {}),
    stepResults: safeParseJson(row.stepResultsJson, []),
    error: row.error || null,
    startedAt: row.startedAt || null,
    endedAt: row.endedAt || null,
    createdAt: row.createdAt,
  };
}

function normalizeWorkflowWrite(data = {}, existing = null) {
  const triggerType = data.triggerType ?? existing?.triggerType ?? "manual";
  const scheduleCron = data.scheduleCron !== undefined
    ? (data.scheduleCron ? String(data.scheduleCron).trim() : "")
    : (existing?.scheduleCron || "");
  if (triggerType === "schedule") {
    if (!scheduleCron || !isValidCron5(scheduleCron)) {
      throw new Error("scheduleCron must be a valid 5-field cron expression for schedule trigger");
    }
  }
  const cfg = normalizeWorkflowConfig(data, existing || {});
  const steps = data.steps !== undefined ? normalizeSteps(data.steps) : (existing?.steps || []);
  return {
    name: data.name !== undefined ? String(data.name).trim() : existing?.name,
    description: data.description !== undefined ? (data.description ? String(data.description).trim() : null) : (existing?.description || null),
    triggerType,
    chatFilter: data.chatFilter !== undefined ? (data.chatFilter ? String(data.chatFilter).trim() : null) : (existing?.chatFilter || null),
    autoSelect: data.autoSelect !== undefined ? !!data.autoSelect : !!existing?.autoSelect,
    scheduleCron: scheduleCron || null,
    scheduleTimezone: "server-local",
    enabled: data.enabled !== undefined ? !!data.enabled : (existing ? !!existing.enabled : true),
    cooldownSeconds: data.cooldownSeconds !== undefined ? clampInt(data.cooldownSeconds, { min: 0, max: 86400 * 30, fallback: WORKFLOW_DEFAULTS.cooldownSeconds }) : Number(existing?.cooldownSeconds ?? WORKFLOW_DEFAULTS.cooldownSeconds),
    maxStepTimeoutMs: cfg.maxStepTimeoutMs,
    maxRunTimeoutMs: cfg.maxRunTimeoutMs,
    maxRetries: cfg.maxRetries,
    concurrencyPolicy: "skip-when-active",
    stepsJson: JSON.stringify(steps),
    nextRunAt: triggerType === "schedule" && (data.enabled !== undefined ? !!data.enabled : (existing ? !!existing.enabled : true))
      ? computeNextRunAt(triggerType, scheduleCron, new Date())
      : null,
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
  const w = normalizeWorkflowWrite(data, null);

  if (isPostgresEnabled()) {
    try {
      await pgQuery(
        `INSERT INTO "${WORKFLOWS_TABLE}"(id, name, description, "triggerType", "chatFilter", "autoSelect", "scheduleCron", "scheduleTimezone", enabled, "cooldownSeconds", "maxStepTimeoutMs", "maxRunTimeoutMs", "maxRetries", "concurrencyPolicy", "stepsJson", "lastFiredAt", "lastRunStatus", "nextRunAt", "createdAt", "updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19,$20)`,
        [id, w.name, w.description, w.triggerType, w.chatFilter, w.autoSelect ? 1 : 0, w.scheduleCron, w.scheduleTimezone, w.enabled, w.cooldownSeconds, w.maxStepTimeoutMs, w.maxRunTimeoutMs, w.maxRetries, w.concurrencyPolicy, w.stepsJson, null, null, w.nextRunAt, t, t],
      );
      return getWorkflow(id);
    } catch { /* fall through */ }
  }

  const db = await getAdapter();
  db.run(
    `INSERT INTO ${WORKFLOWS_TABLE}(id, name, description, triggerType, chatFilter, autoSelect, scheduleCron, scheduleTimezone, enabled, cooldownSeconds, maxStepTimeoutMs, maxRunTimeoutMs, maxRetries, concurrencyPolicy, stepsJson, lastFiredAt, lastRunStatus, nextRunAt, createdAt, updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, w.name, w.description, w.triggerType, w.chatFilter, w.autoSelect ? 1 : 0, w.scheduleCron, w.scheduleTimezone, w.enabled ? 1 : 0, w.cooldownSeconds, w.maxStepTimeoutMs, w.maxRunTimeoutMs, w.maxRetries, w.concurrencyPolicy, w.stepsJson, null, null, w.nextRunAt, t, t],
  );
  if (supabaseEnabled()) {
    void supabaseInsert("agentWorkflows", [{
      id, name: w.name, description: w.description, triggerType: w.triggerType, chatFilter: w.chatFilter, autoSelect: w.autoSelect ? 1 : 0,
      scheduleCron: w.scheduleCron, scheduleTimezone: w.scheduleTimezone, enabled: w.enabled ? 1 : 0, cooldownSeconds: w.cooldownSeconds,
      maxStepTimeoutMs: w.maxStepTimeoutMs, maxRunTimeoutMs: w.maxRunTimeoutMs, maxRetries: w.maxRetries, concurrencyPolicy: w.concurrencyPolicy,
      stepsJson: w.stepsJson, lastFiredAt: null, lastRunStatus: null, nextRunAt: w.nextRunAt, createdAt: t, updatedAt: t,
    }]).catch(() => {});
  }
  return getWorkflow(id);
}

export async function updateWorkflow(id, data) {
  const existing = await getWorkflow(id);
  if (!existing) return null;
  const w = normalizeWorkflowWrite(data, existing);

  if (isPostgresEnabled()) {
    try {
      await pgQuery(
        `UPDATE "${WORKFLOWS_TABLE}" SET name=$2, description=$3, "triggerType"=$4, "chatFilter"=$5, "autoSelect"=$6, "scheduleCron"=$7, "scheduleTimezone"=$8, enabled=$9, "cooldownSeconds"=$10, "maxStepTimeoutMs"=$11, "maxRunTimeoutMs"=$12, "maxRetries"=$13, "concurrencyPolicy"=$14, "stepsJson"=$15::jsonb, "nextRunAt"=$16, "updatedAt"=$17 WHERE id=$1`,
        [id, w.name, w.description, w.triggerType, w.chatFilter, w.autoSelect ? 1 : 0, w.scheduleCron, w.scheduleTimezone, w.enabled, w.cooldownSeconds, w.maxStepTimeoutMs, w.maxRunTimeoutMs, w.maxRetries, w.concurrencyPolicy, w.stepsJson, w.nextRunAt, now()],
      );
      return getWorkflow(id);
    } catch { /* fall through */ }
  }

  const db = await getAdapter();
  db.run(
    `UPDATE ${WORKFLOWS_TABLE} SET name=?, description=?, triggerType=?, chatFilter=?, autoSelect=?, scheduleCron=?, scheduleTimezone=?, enabled=?, cooldownSeconds=?, maxStepTimeoutMs=?, maxRunTimeoutMs=?, maxRetries=?, concurrencyPolicy=?, stepsJson=?, nextRunAt=?, updatedAt=? WHERE id=?`,
    [w.name, w.description, w.triggerType, w.chatFilter, w.autoSelect ? 1 : 0, w.scheduleCron, w.scheduleTimezone, w.enabled ? 1 : 0, w.cooldownSeconds, w.maxStepTimeoutMs, w.maxRunTimeoutMs, w.maxRetries, w.concurrencyPolicy, w.stepsJson, w.nextRunAt, now(), id],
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

export async function setWorkflowRunMeta(id, patch = {}) {
  if (isPostgresEnabled()) {
    try {
      await pgQuery(
        `UPDATE "${WORKFLOWS_TABLE}" SET "lastRunStatus"=COALESCE($2,"lastRunStatus"), "nextRunAt"=$3, "lastFiredAt"=COALESCE($4,"lastFiredAt"), "updatedAt"=$5 WHERE id=$1`,
        [id, patch.lastRunStatus ?? null, patch.nextRunAt !== undefined ? patch.nextRunAt : null, patch.lastFiredAt ?? null, now()],
      );
      return;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const existing = await getWorkflow(id);
  if (!existing) return;
  db.run(
    `UPDATE ${WORKFLOWS_TABLE} SET lastRunStatus=?, nextRunAt=?, lastFiredAt=?, updatedAt=? WHERE id=?`,
    [patch.lastRunStatus ?? existing.lastRunStatus ?? null, patch.nextRunAt !== undefined ? patch.nextRunAt : existing.nextRunAt ?? null, patch.lastFiredAt ?? existing.lastFiredAt ?? null, now(), id],
  );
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

export async function duplicateWorkflow(id) {
  const existing = await getWorkflow(id);
  if (!existing) return null;
  const copyName = `${existing.name}-copy`;
  return createWorkflow({
    ...existing,
    name: copyName,
    enabled: false,
    lastFiredAt: null,
    lastRunStatus: null,
    nextRunAt: null,
  });
}

export async function listWorkflowRuns(limit = 50, filters = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 500);
  const where = [];
  const params = [];
  const pgWhere = [];
  const pgParams = [];
  if (filters.workflowId) { where.push("workflowId = ?"); params.push(filters.workflowId); pgWhere.push(`"workflowId" = $${pgParams.length + 1}`); pgParams.push(filters.workflowId); }
  if (filters.status) { where.push("status = ?"); params.push(filters.status); pgWhere.push(`status = $${pgParams.length + 1}`); pgParams.push(filters.status); }
  if (filters.triggerType) { where.push("triggerType = ?"); params.push(filters.triggerType); pgWhere.push(`"triggerType" = $${pgParams.length + 1}`); pgParams.push(filters.triggerType); }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const pgWhereSql = pgWhere.length ? `WHERE ${pgWhere.join(" AND ")}` : "";

  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "${RUNS_TABLE}" ${pgWhereSql} ORDER BY "createdAt" DESC LIMIT $${pgParams.length + 1}`, [...pgParams, lim]);
      if (res?.rows) return res.rows.map(rowToWorkflowRun);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${RUNS_TABLE} ${whereSql} ORDER BY createdAt DESC LIMIT ?`, [...params, lim]);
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

export async function hasActiveWorkflowRun(workflowId) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT id FROM "${RUNS_TABLE}" WHERE "workflowId" = $1 AND status IN (${ACTIVE_RUN_STATUS_SQL}) LIMIT 1`, [workflowId]);
      return !!(res?.rows?.[0]);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT id FROM ${RUNS_TABLE} WHERE workflowId = ? AND status IN (${ACTIVE_RUN_STATUS_SQL}) LIMIT 1`, [workflowId]);
  return !!row;
}

export async function countActiveWorkflowRuns() {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT COUNT(*)::int AS c FROM "${RUNS_TABLE}" WHERE status IN (${ACTIVE_RUN_STATUS_SQL})`);
      return Number(res?.rows?.[0]?.c || 0);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT COUNT(*) as c FROM ${RUNS_TABLE} WHERE status IN (${ACTIVE_RUN_STATUS_SQL})`);
  return Number(row?.c || 0);
}

export async function createWorkflowRun(data) {
  const id = data.id || `wrun-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const t = now();
  const triggerType = data.triggerType || "manual";
  const status = data.status || WORKFLOW_RUN_STATUSES.QUEUED;
  const currentStepIndex = data.currentStepIndex ?? 0;
  const inputJson = JSON.stringify(data.input || {});
  const stepResultsJson = JSON.stringify(data.stepResults || []);
  const error = data.error || null;
  const skipReason = data.skipReason || null;
  const triggerEventId = data.triggerEventId || null;
  const attemptCount = Number(data.attemptCount ?? 0);
  const startedAt = data.startedAt || null;
  const endedAt = data.endedAt || null;

  if (isPostgresEnabled()) {
    try {
      await pgQuery(
        `INSERT INTO "${RUNS_TABLE}"(id, "workflowId", "workflowName", "triggerType", "triggerEventId", status, "skipReason", "currentStepIndex", "attemptCount", "inputJson", "stepResultsJson", error, "startedAt", "endedAt", "createdAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14,$15)`,
        [id, data.workflowId, data.workflowName, triggerType, triggerEventId, status, skipReason, currentStepIndex, attemptCount, inputJson, stepResultsJson, error, startedAt, endedAt, t],
      );
      return getWorkflowRun(id);
    } catch { /* fall through */ }
  }

  const db = await getAdapter();
  db.run(
    `INSERT INTO ${RUNS_TABLE}(id, workflowId, workflowName, triggerType, triggerEventId, status, skipReason, currentStepIndex, attemptCount, inputJson, stepResultsJson, error, startedAt, endedAt, createdAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, data.workflowId, data.workflowName, triggerType, triggerEventId, status, skipReason, currentStepIndex, attemptCount, inputJson, stepResultsJson, error, startedAt, endedAt, t],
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
          triggerEventId: patch.triggerEventId !== undefined ? patch.triggerEventId : existing.triggerEventId,
          skipReason: patch.skipReason !== undefined ? patch.skipReason : existing.skipReason,
          currentStepIndex: patch.currentStepIndex ?? existing.currentStepIndex,
          attemptCount: patch.attemptCount ?? existing.attemptCount ?? 0,
          stepResultsJson: patch.stepResults !== undefined ? JSON.stringify(patch.stepResults) : existingSteps,
          error: patch.error !== undefined ? (patch.error ? capText(patch.error, WORKFLOW_DEFAULTS.outputCapChars) : patch.error) : existing.error,
          startedAt: patch.startedAt !== undefined ? patch.startedAt : existing.startedAt,
          endedAt: patch.endedAt !== undefined ? patch.endedAt : existing.endedAt,
        };
        await pgQuery(
          `UPDATE "${RUNS_TABLE}" SET status=$2, "triggerEventId"=$3, "skipReason"=$4, "currentStepIndex"=$5, "attemptCount"=$6, "stepResultsJson"=$7::jsonb, error=$8, "startedAt"=$9, "endedAt"=$10 WHERE id=$1`,
          [id, merged.status, merged.triggerEventId, merged.skipReason, merged.currentStepIndex, merged.attemptCount, merged.stepResultsJson, merged.error, merged.startedAt, merged.endedAt],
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
    triggerEventId: patch.triggerEventId !== undefined ? patch.triggerEventId : existing.triggerEventId,
    skipReason: patch.skipReason !== undefined ? patch.skipReason : existing.skipReason,
    currentStepIndex: patch.currentStepIndex ?? existing.currentStepIndex,
    attemptCount: patch.attemptCount ?? existing.attemptCount ?? 0,
    stepResultsJson: patch.stepResults !== undefined ? JSON.stringify(patch.stepResults) : existing.stepResultsJson,
    error: patch.error !== undefined ? (patch.error ? capText(patch.error, WORKFLOW_DEFAULTS.outputCapChars) : patch.error) : existing.error,
    startedAt: patch.startedAt !== undefined ? patch.startedAt : existing.startedAt,
    endedAt: patch.endedAt !== undefined ? patch.endedAt : existing.endedAt,
  };
  db.run(
    `UPDATE ${RUNS_TABLE} SET status=?, triggerEventId=?, skipReason=?, currentStepIndex=?, attemptCount=?, stepResultsJson=?, error=?, startedAt=?, endedAt=? WHERE id=?`,
    [merged.status, merged.triggerEventId, merged.skipReason, merged.currentStepIndex, merged.attemptCount, merged.stepResultsJson, merged.error, merged.startedAt, merged.endedAt, id],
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
        `UPDATE "${RUNS_TABLE}" SET status='interrupted', error=COALESCE(error,'Interrupted by server restart'), "endedAt"=COALESCE("endedAt",$1) WHERE status IN ('queued','running')`,
        [t],
      );
      return;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(
    `UPDATE ${RUNS_TABLE} SET status='interrupted', error=COALESCE(error,'Interrupted by server restart'), endedAt=COALESCE(endedAt,?) WHERE status IN ('queued','running')`,
    [t],
  );
}

export async function pruneWorkflowRuns({ maxRuns = WORKFLOW_DEFAULTS.runRetentionMax, maxAgeDays = WORKFLOW_DEFAULTS.runRetentionDays } = {}) {
  const cutoff = new Date(Date.now() - Math.max(1, Number(maxAgeDays) || WORKFLOW_DEFAULTS.runRetentionDays) * 86400000).toISOString();
  const keep = Math.max(1, Number(maxRuns) || WORKFLOW_DEFAULTS.runRetentionMax);
  if (isPostgresEnabled()) {
    try {
      await pgQuery(`DELETE FROM "${RUNS_TABLE}" WHERE "createdAt" < $1 AND status NOT IN (${ACTIVE_RUN_STATUS_SQL})`, [cutoff]);
      await pgQuery(`DELETE FROM "${RUNS_TABLE}" WHERE id IN (SELECT id FROM "${RUNS_TABLE}" WHERE status NOT IN (${ACTIVE_RUN_STATUS_SQL}) ORDER BY "createdAt" DESC OFFSET $1)`, [keep]);
      return;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(`DELETE FROM ${RUNS_TABLE} WHERE createdAt < ? AND status NOT IN (${ACTIVE_RUN_STATUS_SQL})`, [cutoff]);
  const rows = db.all(`SELECT id FROM ${RUNS_TABLE} WHERE status NOT IN (${ACTIVE_RUN_STATUS_SQL}) ORDER BY createdAt DESC LIMIT -1 OFFSET ?`, [keep]) || [];
  for (const row of rows) db.run(`DELETE FROM ${RUNS_TABLE} WHERE id = ?`, [row.id]);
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
