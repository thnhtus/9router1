import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { ACTIVE_RUN_STATUS_SQL, queryRunSummary } from "../helpers/runSummary.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled, supabaseInsert, supabaseGet } from "../supabaseRest.js";

const TABLE = "modelAgentRuns";
const OUTPUT_CAP = 64 * 1024;
const REQ_CAP = 80;
const now = () => new Date().toISOString();

function parseRequests(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string" || !raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch { return []; }
}

function shape(row) {
  if (!row) return null;
  return {
    ...row,
    output: row.output || "",
    tokensTotal: Number(row.tokensTotal || 0),
    requests: parseRequests(row.requests),
    delegationStatus: row.delegationStatus || null,
    delegationSummary: parseJson(row.delegationSummary, null),
    riskMeta: parseJson(row.riskMeta, null),
  };
}

export async function createModelAgentRun({ id, model, prompt }) {
  const t = now();
  const values = [id, model, prompt, "queued", "", 0, t, t];
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `INSERT INTO "${TABLE}"(id, model, prompt, status, output, "tokensTotal", "createdAt", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        values,
      );
      if (res?.rows) return shape(res.rows[0]);
    } catch { /* fall through to SQLite */ }
  }
  const db = await getAdapter();
  db.run(
    `INSERT INTO ${TABLE}(id, model, prompt, status, output, tokensTotal, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?)`,
    values,
  );
  if (supabaseEnabled()) {
    void supabaseInsert("modelAgentRuns", [{
      id, model, prompt, status: "queued", output: "", tokensTotal: 0,
      createdAt: values[6], updatedAt: values[7],
    }]).catch(() => {});
  }
  return getModelAgentRun(id);
}

/** Lightweight row for an auto-tracked real chat request (no runner, no output capture). */
export async function createChatModelAgentRun({ id, model, prompt, endpoint = "", routeModel = "" }) {
  if (isPostgresEnabled()) {
    try {
      const t = now();
      await pgQuery(`INSERT INTO "${TABLE}" (id, model, prompt, status, output, tokensTotal, source, routeModel, endpoint, startedAt, createdAt, updatedAt) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$10) ON CONFLICT (id) DO UPDATE SET model=$2,prompt=$3,status=$4,routeModel=$8,endpoint=$9,updatedAt=$10`,
        [id, model, prompt, "running", "", 0, "chat", routeModel, endpoint, t],
      );
      return getModelAgentRun(id);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const t = now();
  db.run(
    `INSERT INTO ${TABLE}(id, model, prompt, status, output, tokensTotal, source, routeModel, endpoint, startedAt, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, model, prompt, "running", "", 0, "chat", routeModel, endpoint, t, t, t],
  );
  return getModelAgentRun(id);
}

export async function incrementModelAgentTokens(id, tokens) {
  if (!tokens) return null;
  if (isPostgresEnabled()) {
    try {
      await pgQuery(`UPDATE "${TABLE}" SET tokensTotal = COALESCE(tokensTotal,0) + $1, updatedAt = $2 WHERE id = $3`, [tokens, now(), id]);
      return null;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(`UPDATE ${TABLE} SET tokensTotal = COALESCE(tokensTotal, 0) + ?, updatedAt = ? WHERE id = ?`, [tokens, now(), id]);
  return getModelAgentRun(id);
}

export async function getModelAgentRun(id) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "${TABLE}" WHERE id = $1`, [id]);
      if (res?.rows?.[0]) return shape(res.rows[0]);
    } catch { /* fall through */ }
  }
  if (supabaseEnabled()) {
    try {
      const rows = await supabaseGet(TABLE, `select=*&id=eq.${encodeURIComponent(id)}`);
      if (Array.isArray(rows) && rows[0]) return shape(rows[0]);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]);
  if (!row) return null;
  return shape(row);
}

export async function listModelAgentRuns({ limit = 50 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 500);
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "${TABLE}" ORDER BY "createdAt" DESC LIMIT $1`, [lim]);
      if (res?.rows) return res.rows.map(shape);
    } catch { /* fall through */ }
  }
  if (supabaseEnabled()) {
    try {
      const rows = await supabaseGet(TABLE, `select=*&order=createdAt.desc&limit=${lim}`);
      if (Array.isArray(rows)) return rows.map(shape);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${TABLE} ORDER BY createdAt DESC LIMIT ?`, [lim]) || [];
  return rows.map(shape);
}

export async function updateModelAgentRun(id, patch) {
  const allowed = ["status", "error", "tokensTotal", "startedAt", "endedAt", "output", "requests", "delegationStatus", "delegationSummary", "riskMeta"];
  const jsonCols = new Set(["delegationSummary", "riskMeta"]);
  const fields = [];
  const values = [];
  for (const k of allowed) {
    if (patch[k] !== undefined) {
      fields.push(k);
      if (jsonCols.has(k)) {
        values.push(patch[k] === null ? null : (typeof patch[k] === "string" ? patch[k] : stringifyJson(patch[k])));
      } else {
        values.push(patch[k]);
      }
    }
  }
  if (!fields.length) return getModelAgentRun(id);
  const updatedAt = now();

  if (isPostgresEnabled()) {
    try {
      const sets = fields.map((k, i) => `"${k}" = $${i + 2}`).join(", ");
      const res = await pgQuery(
        `UPDATE "${TABLE}" SET ${sets}, "updatedAt" = $${fields.length + 2} WHERE id = $1 RETURNING *`,
        [id, ...values, updatedAt],
      );
      if (res?.rows?.[0]) return shape(res.rows[0]);
    } catch { /* fall through */ }
  }

  const db = await getAdapter();
  const sets = fields.map((k) => `${k} = ?`);
  sets.push("updatedAt = ?");
  db.run(`UPDATE ${TABLE} SET ${sets.join(", ")} WHERE id = ?`, [...values, updatedAt, id]);
  return getModelAgentRun(id);
}

export async function appendModelAgentOutput(id, chunk) {
  if (!chunk) return null;
  const updatedAt = now();
  if (isPostgresEnabled()) {
    try {
      // Concat in SQL so concurrent appends can't clobber each other, then trim to cap.
      const res = await pgQuery(
        `UPDATE "${TABLE}" SET output = (COALESCE(output,'') || $2)::text, "updatedAt" = $3
         WHERE id = $1 RETURNING output`,
        [id, chunk, updatedAt],
      );
      if (res?.rows?.[0]) {
        const text = res.rows[0].output || "";
        if (text.length > OUTPUT_CAP) {
          const trimmed = text.slice(text.length - OUTPUT_CAP);
          await pgQuery(`UPDATE "${TABLE}" SET output = $2 WHERE id = $1`, [id, trimmed]);
          return trimmed;
        }
        return text;
      }
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT output FROM ${TABLE} WHERE id = ?`, [id]);
  if (!row) return null;
  let text = (row.output || "") + chunk;
  if (text.length > OUTPUT_CAP) text = text.slice(text.length - OUTPUT_CAP);
  db.run(`UPDATE ${TABLE} SET output = ?, updatedAt = ? WHERE id = ?`, [text, updatedAt, id]);
  return text;
}

export async function markInterruptedModelAgentRuns() {
  const t = now();
  if (isPostgresEnabled()) {
    try {
      await pgQuery(
        `UPDATE "${TABLE}" SET status = 'interrupted', "endedAt" = $1, "updatedAt" = $2 WHERE status IN ('queued','running')`,
        [t, t],
      );
      return;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(
    `UPDATE ${TABLE} SET status = 'interrupted', endedAt = ?, updatedAt = ? WHERE status IN ('queued','running')`,
    [t, t],
  );
}

let appendQueue = Promise.resolve();
function enqueueAppend(updater) {
  const task = appendQueue.then(() => updater()).catch(() => {});
  appendQueue = task.then(() => {}, () => {});
  return task;
}

export async function appendModelAgentRequest(runId, req) {
  if (!runId || !req?.id) return null;
  if (isPostgresEnabled()) {
    try {
      const row = await pgQuery(`SELECT requests FROM "${TABLE}" WHERE id = $1`, [runId]);
      if (!row.rows?.length) return null;
      const list = parseRequests(row.rows[0].requests);
      const idx = list.findIndex((r) => r.id === req.id);
      if (idx >= 0) list[idx] = { ...list[idx], ...req };
      else list.push(req);
      if (list.length > REQ_CAP) list.splice(0, list.length - REQ_CAP);
      await pgQuery(`UPDATE "${TABLE}" SET requests = $1, updatedAt = $2 WHERE id = $3`, [JSON.stringify(list), now(), runId]);
      return list;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  return enqueueAppend(() => {
    const row = db.get(`SELECT requests FROM ${TABLE} WHERE id = ?`, [runId]);
    if (!row) return null;
    const list = parseRequests(row.requests);
    const idx = list.findIndex((r) => r.id === req.id);
    if (idx >= 0) list[idx] = { ...list[idx], ...req };
    else list.push(req);
    if (list.length > REQ_CAP) list.splice(0, list.length - REQ_CAP);
    db.run(`UPDATE ${TABLE} SET requests = ?, updatedAt = ? WHERE id = ?`, [JSON.stringify(list), now(), runId]);
    return list;
  });
}

export async function deleteModelAgentRun(id) {
  if (isPostgresEnabled()) {
    try {
      await pgQuery(`DELETE FROM "${TABLE}" WHERE id = $1`, [id]);
      return;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
}

export async function summarizeModelAgentRuns(cutoffIso = null) {
  if (isPostgresEnabled()) {
    try {
      const period = cutoffIso ? `"createdAt" >= $1` : "1=1";
      const res = await pgQuery(
        `SELECT
           COALESCE(SUM(CASE WHEN ${period} THEN 1 ELSE 0 END), 0) AS total,
           COALESCE(SUM(CASE WHEN status IN ('queued','running') THEN 1 ELSE 0 END), 0) AS active,
           COALESCE(SUM(CASE WHEN ${period} AND status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
           COALESCE(SUM(CASE WHEN ${period} AND status IN ('failed','timeout','error') THEN 1 ELSE 0 END), 0) AS failed,
           COALESCE(SUM(CASE WHEN ${period} THEN COALESCE("tokensTotal"::bigint, 0) ELSE 0 END), 0) AS tokens
         FROM "${TABLE}"`, 
        cutoffIso ? [cutoffIso] : [],
      );
      if (res?.rows?.[0]) {
        const r = res.rows[0];
        return { total: Number(r.total) || 0, active: Number(r.active) || 0, succeeded: Number(r.succeeded) || 0, failed: Number(r.failed) || 0, tokens: Number(r.tokens) || 0 };
      }
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  return queryRunSummary(db, TABLE, { cutoffIso, tokenCol: "tokensTotal" });
}

const CHAT_ACTIVE_MAX_AGE_MS = 15 * 60 * 1000;

export async function listActiveModelAgentRuns() {
  const chatCutoffIso = new Date(Date.now() - CHAT_ACTIVE_MAX_AGE_MS).toISOString();
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `SELECT id, model, source, status, "startedAt", "createdAt"
           FROM "${TABLE}"
          WHERE status IN (${ACTIVE_RUN_STATUS_SQL})
            AND (COALESCE(source, 'agent') != 'chat' OR "createdAt" >= $1)
          ORDER BY "createdAt" DESC`,
        [chatCutoffIso],
      );
      if (res?.rows) return res.rows;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  return db.all(
    `SELECT id, model, source, status, startedAt, createdAt
       FROM ${TABLE}
      WHERE status IN (${ACTIVE_RUN_STATUS_SQL})
        AND (COALESCE(source, 'agent') != 'chat' OR createdAt >= ?)
      ORDER BY createdAt DESC`,
    [chatCutoffIso],
  ) || [];
}

export async function sweepStaleChatModelAgentRuns(beforeIso) {
  const t = now();
  if (isPostgresEnabled()) {
    try {
      await pgQuery(
        `UPDATE "${TABLE}" SET status = 'interrupted', "endedAt" = $1, "updatedAt" = $2 WHERE source = 'chat' AND status IN (${ACTIVE_RUN_STATUS_SQL}) AND "createdAt" < $3`,
        [t, t, beforeIso],
      );
      return;
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  db.run(
    `UPDATE ${TABLE} SET status = 'interrupted', endedAt = ?, updatedAt = ? WHERE source = 'chat' AND status IN (${ACTIVE_RUN_STATUS_SQL}) AND createdAt < ?`,
    [t, t, beforeIso],
  );
}
