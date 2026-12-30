import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { ACTIVE_RUN_STATUS_SQL, queryRunSummary } from "../helpers/runSummary.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { isOffloadEnabled, markBackendError, markBackendSuccess, resolveBackend } from "../storage/resolver.js";
import { enqueueOutbox, registerOutboxHandler } from "../storage/outbox.js";
import { supaDelete, supaGet, supaPatch, supaUpsert } from "../storage/remote.js";
import { WORKFLOW_DEFAULTS, WORKFLOW_RUN_STATUSES, capText, clampInt, normalizeWorkflowConfig } from "../../agentRunner/workflowConfig.js";
import { isValidCron5, getNextCronRunAt } from "../../agentRunner/workflowScheduler.js";

const WORKFLOWS_TABLE = "agentWorkflows";
const RUNS_TABLE = "agentWorkflowRuns";
const now = () => new Date().toISOString();

function safeParseJson(text, fallback) {
  if (text == null) return fallback;
  if (typeof text === "object") return text;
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

// Workflow/automation definitions stay on SQLite (small, transactional).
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
  const key = String(nameOrId || "").trim();
  if (!key) return null;
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM ${WORKFLOWS_TABLE} WHERE id = ? OR LOWER(name) = LOWER(?) LIMIT 1`, [key, key]);
  return rowToWorkflow(row);
}

export async function createWorkflow(data) {
  const id = uuidv4();
  const t = now();
  const w = normalizeWorkflowWrite(data, null);
  const db = await getAdapter();
  db.run(
    `INSERT INTO ${WORKFLOWS_TABLE}(id, name, description, triggerType, chatFilter, autoSelect, scheduleCron, scheduleTimezone, enabled, cooldownSeconds, maxStepTimeoutMs, maxRunTimeoutMs, maxRetries, concurrencyPolicy, stepsJson, lastFiredAt, lastRunStatus, nextRunAt, createdAt, updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, w.name, w.description, w.triggerType, w.chatFilter, w.autoSelect ? 1 : 0, w.scheduleCron, w.scheduleTimezone, w.enabled ? 1 : 0, w.cooldownSeconds, w.maxStepTimeoutMs, w.maxRunTimeoutMs, w.maxRetries, w.concurrencyPolicy, w.stepsJson, null, null, w.nextRunAt, t, t],
  );
  return getWorkflow(id);
}

export async function updateWorkflow(id, data) {
  const existing = await getWorkflow(id);
  if (!existing) return null;
  const w = normalizeWorkflowWrite(data, existing);
  const db = await getAdapter();
  db.run(
    `UPDATE ${WORKFLOWS_TABLE} SET name=?, description=?, triggerType=?, chatFilter=?, autoSelect=?, scheduleCron=?, scheduleTimezone=?, enabled=?, cooldownSeconds=?, maxStepTimeoutMs=?, maxRunTimeoutMs=?, maxRetries=?, concurrencyPolicy=?, stepsJson=?, nextRunAt=?, updatedAt=? WHERE id=?`,
    [w.name, w.description, w.triggerType, w.chatFilter, w.autoSelect ? 1 : 0, w.scheduleCron, w.scheduleTimezone, w.enabled ? 1 : 0, w.cooldownSeconds, w.maxStepTimeoutMs, w.maxRunTimeoutMs, w.maxRetries, w.concurrencyPolicy, w.stepsJson, w.nextRunAt, now(), id],
  );
  return getWorkflow(id);
}

export async function setWorkflowLastFiredAt(id, ts = now()) {
  const db = await getAdapter();
  db.run(`UPDATE ${WORKFLOWS_TABLE} SET lastFiredAt=?, updatedAt=? WHERE id=?`, [ts, now(), id]);
}

export async function setWorkflowRunMeta(id, patch = {}) {
  const db = await getAdapter();
  const existing = await getWorkflow(id);
  if (!existing) return;
  db.run(
    `UPDATE ${WORKFLOWS_TABLE} SET lastRunStatus=?, nextRunAt=?, lastFiredAt=?, updatedAt=? WHERE id=?`,
    [patch.lastRunStatus ?? existing.lastRunStatus ?? null, patch.nextRunAt !== undefined ? patch.nextRunAt : existing.nextRunAt ?? null, patch.lastFiredAt ?? existing.lastFiredAt ?? null, now(), id],
  );
}

export async function deleteWorkflow(id) {
  const db = await getAdapter();
  db.run(`DELETE FROM ${WORKFLOWS_TABLE} WHERE id = ?`, [id]);
}

export async function duplicateWorkflow(id) {
  const existing = await getWorkflow(id);
  if (!existing) return null;
  return createWorkflow({ ...existing, name: `${existing.name}-copy`, enabled: false, lastFiredAt: null, lastRunStatus: null, nextRunAt: null });
}

const RUNS_ENTITY = "agentWorkflowRuns";
const ACTIVE_STATUSES = ["queued", "running"];
function runsRemoteEnv() { return isOffloadEnabled() && (isPostgresEnabled() || supabaseEnabled()); }
function runsRemote() { return runsRemoteEnv() && resolveBackend(RUNS_ENTITY) !== "sqlite"; }

async function sendRunRemote(row) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `INSERT INTO "${RUNS_TABLE}"(id, "workflowId", "workflowName", "triggerType", "triggerEventId", status, "skipReason", "currentStepIndex", "attemptCount", "inputJson", "stepResultsJson", error, "startedAt", "endedAt", "createdAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14,$15)`,
        [row.id, row.workflowId, row.workflowName, row.triggerType, row.triggerEventId ?? null, row.status, row.skipReason ?? null, row.currentStepIndex ?? 0, row.attemptCount ?? 0, row.inputJson ?? "{}", row.stepResultsJson ?? "[]", row.error ?? null, row.startedAt ?? null, row.endedAt ?? null, row.createdAt],
      );
      if (!res) throw new Error("postgres workflow run insert failed");
      markBackendSuccess(RUNS_ENTITY, "postgres");
      return;
    } catch (e) {
      markBackendError(RUNS_ENTITY, "postgres", e);
      if (!supabaseEnabled()) throw e;
    }
  }
  if (supabaseEnabled()) {
    await supaUpsert(RUNS_ENTITY, [{
      id: row.id, workflowId: row.workflowId, workflowName: row.workflowName, triggerType: row.triggerType,
      triggerEventId: row.triggerEventId ?? null, status: row.status, skipReason: row.skipReason ?? null,
      currentStepIndex: row.currentStepIndex ?? 0, attemptCount: row.attemptCount ?? 0,
      inputJson: safeParseJson(row.inputJson, {}), stepResultsJson: safeParseJson(row.stepResultsJson, []),
      error: row.error ?? null, startedAt: row.startedAt ?? null, endedAt: row.endedAt ?? null, createdAt: row.createdAt,
    }], { onConflict: "id", resolution: "merge-duplicates" });
    return;
  }
  throw new Error("no remote backend configured");
}
registerOutboxHandler(RUNS_ENTITY, async (payload) => { await sendRunRemote(payload.row); });

function writeRunSqlite(db, row) {
  db.run(
    `INSERT INTO ${RUNS_TABLE}(id, workflowId, workflowName, triggerType, triggerEventId, status, skipReason, currentStepIndex, attemptCount, inputJson, stepResultsJson, error, startedAt, endedAt, createdAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET workflowId=excluded.workflowId, workflowName=excluded.workflowName, triggerType=excluded.triggerType, triggerEventId=excluded.triggerEventId, status=excluded.status, skipReason=excluded.skipReason, currentStepIndex=excluded.currentStepIndex, attemptCount=excluded.attemptCount, inputJson=excluded.inputJson, stepResultsJson=excluded.stepResultsJson, error=excluded.error, startedAt=excluded.startedAt, endedAt=excluded.endedAt, createdAt=excluded.createdAt`,
    [row.id, row.workflowId, row.workflowName, row.triggerType, row.triggerEventId ?? null, row.status, row.skipReason ?? null, row.currentStepIndex ?? 0, row.attemptCount ?? 0, row.inputJson ?? "{}", row.stepResultsJson ?? "[]", row.error ?? null, row.startedAt ?? null, row.endedAt ?? null, row.createdAt],
  );
}

export async function listWorkflowRuns(limit = 50, filters = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 500);
  const where = [];
  const params = [];
  if (filters.workflowId) { where.push("workflowId = ?"); params.push(filters.workflowId); }
  if (filters.status) { where.push("status = ?"); params.push(filters.status); }
  if (filters.triggerType) { where.push("triggerType = ?"); params.push(filters.triggerType); }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  if (runsRemote()) {
    try {
      if (isPostgresEnabled()) {
        const pgWhere = where.length ? `WHERE ${where.join(" AND ")}` : "";
        // values are simple identifiers; use parameterized names via pgQuery below when filters set
        if (!where.length) {
          const res = await pgQuery(`SELECT * FROM "${RUNS_TABLE}" ORDER BY "createdAt" DESC LIMIT $1`, [lim]);
          if (res?.rows?.length) { markBackendSuccess(RUNS_ENTITY, "postgres"); return res.rows.map(rowToWorkflowRun); }
        } else {
          const conds = [];
          const vals = [];
          if (filters.workflowId) { vals.push(filters.workflowId); conds.push(`"workflowId" = $${vals.length}`); }
          if (filters.status) { vals.push(filters.status); conds.push(`status = $${vals.length}`); }
          if (filters.triggerType) { vals.push(filters.triggerType); conds.push(`"triggerType" = $${vals.length}`); }
          const res = await pgQuery(`SELECT * FROM "${RUNS_TABLE}" WHERE ${conds.join(" AND ")} ORDER BY "createdAt" DESC LIMIT $${vals.length + 1}`, [...vals, lim]);
          if (res?.rows?.length) { markBackendSuccess(RUNS_ENTITY, "postgres"); return res.rows.map(rowToWorkflowRun); }
        }
      }
      if (supabaseEnabled()) {
        const qs = ["select=*", "order=created_at.desc", `limit=${lim}`];
        if (filters.workflowId) qs.push(`workflow_id=eq.${encodeURIComponent(filters.workflowId)}`);
        if (filters.status) qs.push(`status=eq.${encodeURIComponent(filters.status)}`);
        if (filters.triggerType) qs.push(`trigger_type=eq.${encodeURIComponent(filters.triggerType)}`);
        const rows = await supaGet(RUNS_ENTITY, qs.join("&"));
        if (Array.isArray(rows) && rows.length) return rows.map(rowToWorkflowRun);
      }
    } catch (e) { markBackendError(RUNS_ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${RUNS_TABLE} ${whereSql} ORDER BY createdAt DESC LIMIT ?`, [...params, lim]);
  return rows.map(rowToWorkflowRun);
}

export async function getWorkflowRun(id) {
  if (runsRemote()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`SELECT * FROM "${RUNS_TABLE}" WHERE id = $1`, [id]);
        if (res?.rows?.[0]) return rowToWorkflowRun(res.rows[0]);
      }
      if (supabaseEnabled()) {
        const rows = await supaGet(RUNS_ENTITY, `select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
        if (rows?.[0]) return rowToWorkflowRun(rows[0]);
      }
    } catch (e) { markBackendError(RUNS_ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  return rowToWorkflowRun(db.get(`SELECT * FROM ${RUNS_TABLE} WHERE id = ?`, [id]));
}

export async function hasActiveWorkflowRun(workflowId) {
  if (runsRemote()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`SELECT id FROM "${RUNS_TABLE}" WHERE "workflowId" = $1 AND status IN (${ACTIVE_RUN_STATUS_SQL}) LIMIT 1`, [workflowId]);
        if (res?.rows) return !!res.rows[0];
      }
      if (supabaseEnabled()) {
        const rows = await supaGet(RUNS_ENTITY, `select=id&workflow_id=eq.${encodeURIComponent(workflowId)}&status=in.(queued,running)&limit=1`);
        if (Array.isArray(rows)) return rows.length > 0;
      }
    } catch (e) { markBackendError(RUNS_ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT id FROM ${RUNS_TABLE} WHERE workflowId = ? AND status IN (${ACTIVE_RUN_STATUS_SQL}) LIMIT 1`, [workflowId]);
  return !!row;
}

export async function countActiveWorkflowRuns() {
  if (runsRemote()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`SELECT COUNT(*)::int AS c FROM "${RUNS_TABLE}" WHERE status IN (${ACTIVE_RUN_STATUS_SQL})`);
        if (res?.rows) return Number(res.rows[0]?.c || 0);
      }
      if (supabaseEnabled()) {
        const rows = await supaGet(RUNS_ENTITY, "select=id&status=in.(queued,running)&limit=1000");
        if (Array.isArray(rows)) return rows.length;
      }
    } catch (e) { markBackendError(RUNS_ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT COUNT(*) as c FROM ${RUNS_TABLE} WHERE status IN (${ACTIVE_RUN_STATUS_SQL})`);
  return Number(row?.c || 0);
}

export async function createWorkflowRun(data) {
  const id = data.id || `wrun-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const t = now();
  const row = {
    id,
    workflowId: data.workflowId, workflowName: data.workflowName,
    triggerType: data.triggerType || "manual", triggerEventId: data.triggerEventId || null,
    status: data.status || WORKFLOW_RUN_STATUSES.QUEUED, skipReason: data.skipReason || null,
    currentStepIndex: data.currentStepIndex ?? 0, attemptCount: Number(data.attemptCount ?? 0),
    inputJson: JSON.stringify(data.input || {}), stepResultsJson: JSON.stringify(data.stepResults || []),
    error: data.error || null, startedAt: data.startedAt || null, endedAt: data.endedAt || null, createdAt: t,
  };
  if (runsRemoteEnv()) {
    const fallback = async (err) => {
      if (err) markBackendError(RUNS_ENTITY, isPostgresEnabled() ? "postgres" : "supabase", err);
      const db = await getAdapter();
      writeRunSqlite(db, row);
      await enqueueOutbox({ entity: RUNS_ENTITY, op: "upsert", rowKey: row.id, payload: { row: { ...row, inputJson: safeParseJson(row.inputJson, {}), stepResultsJson: safeParseJson(row.stepResultsJson, []) } } }).catch(() => {});
    };
    if (!runsRemote()) { await fallback(null); return rowToWorkflowRun(row); }
    try { await sendRunRemote(row); return rowToWorkflowRun(row); } catch (e) { await fallback(e); return rowToWorkflowRun(row); }
  }
  const db = await getAdapter();
  writeRunSqlite(db, row);
  return rowToWorkflowRun(row);
}

export async function updateWorkflowRun(id, patch) {
  const existing = runsRemote() ? await getWorkflowRun(id) : null;
  if (runsRemoteEnv()) {
    const existingRow = existing || await getWorkflowRun(id);
    if (!existingRow) return null;
    const merged = {
      status: patch.status ?? existingRow.status,
      triggerEventId: patch.triggerEventId !== undefined ? patch.triggerEventId : existingRow.triggerEventId,
      skipReason: patch.skipReason !== undefined ? patch.skipReason : existingRow.skipReason,
      currentStepIndex: patch.currentStepIndex ?? existingRow.currentStepIndex,
      attemptCount: patch.attemptCount ?? existingRow.attemptCount ?? 0,
      stepResultsJson: patch.stepResults !== undefined ? patch.stepResults : existingRow.stepResults,
      error: patch.error !== undefined ? (patch.error ? capText(patch.error, WORKFLOW_DEFAULTS.outputCapChars) : patch.error) : existingRow.error,
      startedAt: patch.startedAt !== undefined ? patch.startedAt : existingRow.startedAt,
      endedAt: patch.endedAt !== undefined ? patch.endedAt : existingRow.endedAt,
    };
    const apply = async () => {
      if (isPostgresEnabled()) {
        const res = await pgQuery(
          `UPDATE "${RUNS_TABLE}" SET status=$2, "triggerEventId"=$3, "skipReason"=$4, "currentStepIndex"=$5, "attemptCount"=$6, "stepResultsJson"=$7::jsonb, error=$8, "startedAt"=$9, "endedAt"=$10 WHERE id=$1`,
          [id, merged.status, merged.triggerEventId, merged.skipReason, merged.currentStepIndex, merged.attemptCount, JSON.stringify(merged.stepResultsJson ?? []), merged.error, merged.startedAt, merged.endedAt],
        );
        if (!res) throw new Error("postgres workflow run update failed");
        markBackendSuccess(RUNS_ENTITY, "postgres");
        return;
      }
      if (supabaseEnabled()) {
        await supaPatch(RUNS_ENTITY, `id=eq.${encodeURIComponent(id)}`, {
          status: merged.status, triggerEventId: merged.triggerEventId, skipReason: merged.skipReason,
          currentStepIndex: merged.currentStepIndex, attemptCount: merged.attemptCount,
          stepResultsJson: merged.stepResultsJson, error: merged.error, startedAt: merged.startedAt, endedAt: merged.endedAt,
        });
        return;
      }
      throw new Error("no remote backend configured");
    };
    try {
      if (!runsRemote()) throw new Error("backoff");
      await apply();
      return getWorkflowRun(id);
    } catch (e) {
      markBackendError(RUNS_ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e);
      const db = await getAdapter();
      const row = { ...existingRow, ...merged, stepResultsJson: JSON.stringify(merged.stepResultsJson ?? []), inputJson: JSON.stringify(existingRow.input || {}), createdAt: existingRow.createdAt };
      db.run(`UPDATE ${RUNS_TABLE} SET status=?, triggerEventId=?, skipReason=?, currentStepIndex=?, attemptCount=?, stepResultsJson=?, error=?, startedAt=?, endedAt=? WHERE id=?`,
        [row.status, row.triggerEventId ?? null, row.skipReason ?? null, row.currentStepIndex ?? 0, row.attemptCount ?? 0, row.stepResultsJson, row.error ?? null, row.startedAt ?? null, row.endedAt ?? null, id]);
      await enqueueOutbox({ entity: RUNS_ENTITY, op: "upsert", rowKey: id, payload: { row: { id, workflowId: existingRow.workflowId, workflowName: existingRow.workflowName, triggerType: existingRow.triggerType, triggerEventId: row.triggerEventId, status: row.status, skipReason: row.skipReason, currentStepIndex: row.currentStepIndex, attemptCount: row.attemptCount, inputJson: safeParseJson(row.inputJson, {}), stepResultsJson: merged.stepResultsJson, error: row.error, startedAt: row.startedAt, endedAt: row.endedAt, createdAt: existingRow.createdAt } } }).catch(() => {});
      return getWorkflowRun(id);
    }
  }
  const db = await getAdapter();
  const existingRow = db.get(`SELECT * FROM ${RUNS_TABLE} WHERE id = ?`, [id]);
  if (!existingRow) return null;
  const merged = {
    status: patch.status ?? existingRow.status,
    triggerEventId: patch.triggerEventId !== undefined ? patch.triggerEventId : existingRow.triggerEventId,
    skipReason: patch.skipReason !== undefined ? patch.skipReason : existingRow.skipReason,
    currentStepIndex: patch.currentStepIndex ?? existingRow.currentStepIndex,
    attemptCount: patch.attemptCount ?? existingRow.attemptCount ?? 0,
    stepResultsJson: patch.stepResults !== undefined ? JSON.stringify(patch.stepResults) : existingRow.stepResultsJson,
    error: patch.error !== undefined ? (patch.error ? capText(patch.error, WORKFLOW_DEFAULTS.outputCapChars) : patch.error) : existingRow.error,
    startedAt: patch.startedAt !== undefined ? patch.startedAt : existingRow.startedAt,
    endedAt: patch.endedAt !== undefined ? patch.endedAt : existingRow.endedAt,
  };
  db.run(`UPDATE ${RUNS_TABLE} SET status=?, triggerEventId=?, skipReason=?, currentStepIndex=?, attemptCount=?, stepResultsJson=?, error=?, startedAt=?, endedAt=? WHERE id=?`,
    [merged.status, merged.triggerEventId, merged.skipReason, merged.currentStepIndex, merged.attemptCount, merged.stepResultsJson, merged.error, merged.startedAt, merged.endedAt, id]);
  return getWorkflowRun(id);
}

export async function deleteWorkflowRun(id) {
  if (runsRemoteEnv()) {
    try {
      if (!runsRemote()) throw new Error("backoff");
      if (isPostgresEnabled()) {
        const res = await pgQuery(`DELETE FROM "${RUNS_TABLE}" WHERE id = $1`, [id]);
        if (!res) throw new Error("postgres workflow run delete failed");
      } else if (supabaseEnabled()) {
        await supaDelete(RUNS_ENTITY, `id=eq.${encodeURIComponent(id)}`);
      } else throw new Error("no remote backend");
      return;
    } catch (e) { markBackendError(RUNS_ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  db.run(`DELETE FROM ${RUNS_TABLE} WHERE id = ?`, [id]);
}

export async function reconcileStaleWorkflowRunMeta() {
  try {
    const db = await getAdapter();
    const stale = db.all(
      `SELECT id FROM ${WORKFLOWS_TABLE} WHERE lastRunStatus IN (${ACTIVE_RUN_STATUS_SQL})`,
    ) || [];
    for (const row of stale) {
      if (await hasActiveWorkflowRun(row.id)) continue;
      const latestRuns = await listWorkflowRuns(1, { workflowId: row.id });
      const resolvedStatus = latestRuns?.[0]?.status || "interrupted";
      await setWorkflowRunMeta(row.id, { lastRunStatus: resolvedStatus });
    }
  } catch {
    // fail-open: never break boot recovery
  }
}

export async function markInterruptedWorkflowRuns() {
  const t = now();
  let remoteDone = false;
  if (runsRemoteEnv()) {
    try {
      if (!runsRemote()) throw new Error("backoff");
      if (isPostgresEnabled()) {
        const res = await pgQuery(`UPDATE "${RUNS_TABLE}" SET status='interrupted', error=COALESCE(error,'Interrupted by server restart'), "endedAt"=COALESCE("endedAt",$1) WHERE status IN ('queued','running')`, [t]);
        if (!res) throw new Error("postgres markInterrupted failed");
        remoteDone = true;
      } else if (supabaseEnabled()) {
        await supaPatch(RUNS_ENTITY, "status=in.(queued,running)", { status: "interrupted", error: "Interrupted by server restart", endedAt: t });
        remoteDone = true;
      }
    } catch (e) { markBackendError(RUNS_ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  if (!remoteDone) {
    const db = await getAdapter();
    db.run(`UPDATE ${RUNS_TABLE} SET status='interrupted', error=COALESCE(error,'Interrupted by server restart'), endedAt=COALESCE(endedAt,?) WHERE status IN ('queued','running')`, [t]);
  }
  await reconcileStaleWorkflowRunMeta();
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
  if (runsRemote() && supabaseEnabled()) {
    try {
      await supaDelete(RUNS_ENTITY, `created_at=lt.${encodeURIComponent(cutoff)}&status=not.in.(queued,running)`);
      const old = await supaGet(RUNS_ENTITY, `select=id&status=not.in.(queued,running)&order=created_at.desc&offset=${keep}&limit=1000`);
      for (const r of old || []) await supaDelete(RUNS_ENTITY, `id=eq.${encodeURIComponent(r.id)}`);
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
        `SELECT COALESCE(SUM(CASE WHEN ${period} THEN 1 ELSE 0 END),0) AS total,
                COALESCE(SUM(CASE WHEN status IN (${ACTIVE_RUN_STATUS_SQL}) THEN 1 ELSE 0 END),0) AS active,
                COALESCE(SUM(CASE WHEN ${period} AND status='succeeded' THEN 1 ELSE 0 END),0) AS succeeded,
                COALESCE(SUM(CASE WHEN ${period} AND status IN ('failed','timeout','error') THEN 1 ELSE 0 END),0) AS failed
         FROM "${RUNS_TABLE}"`, cutoffIso ? [cutoffIso] : []);
      if (res?.rows?.[0]) {
        const r = res.rows[0];
        return { total: Number(r.total) || 0, active: Number(r.active) || 0, succeeded: Number(r.succeeded) || 0, failed: Number(r.failed) || 0 };
      }
    } catch { /* fall through */ }
  }
  if (runsRemote() && supabaseEnabled()) {
    try {
      const qs = ["select=status,created_at", "limit=10000"];
      if (cutoffIso) qs.push(`created_at=gte.${encodeURIComponent(cutoffIso)}`);
      const rows = await supaGet(RUNS_ENTITY, qs.join("&"));
      if (Array.isArray(rows) && rows.length) {
        const out = { total: 0, active: 0, succeeded: 0, failed: 0 };
        for (const r of rows) {
          out.total++;
          if (ACTIVE_STATUSES.includes(r.status)) out.active++;
          if (r.status === "succeeded") out.succeeded++;
          if (["failed", "timeout", "error"].includes(r.status)) out.failed++;
        }
        return out;
      }
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  return queryRunSummary(db, RUNS_TABLE, { cutoffIso });
}

export async function listActiveWorkflowRuns() {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT id, "workflowName", status, "startedAt", "createdAt" FROM "${RUNS_TABLE}" WHERE status IN (${ACTIVE_RUN_STATUS_SQL}) ORDER BY "createdAt" DESC`);
      if (res?.rows) return res.rows;
    } catch { /* fall through */ }
  }
  if (runsRemote() && supabaseEnabled()) {
    try {
      const rows = await supaGet(RUNS_ENTITY, "select=id,workflow_name,status,started_at,created_at&status=in.(queued,running)&order=created_at.desc&limit=500");
      if (Array.isArray(rows)) return rows.map((r) => ({ id: r.id, workflowName: r.workflowName ?? r.workflow_name, status: r.status, startedAt: r.startedAt ?? r.started_at, createdAt: r.createdAt ?? r.created_at }));
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  return db.all(`SELECT id, workflowName, status, startedAt, createdAt FROM ${RUNS_TABLE} WHERE status IN (${ACTIVE_RUN_STATUS_SQL}) ORDER BY createdAt DESC`) || [];
}
