import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { ACTIVE_RUN_STATUS_SQL, queryRunSummary } from "../helpers/runSummary.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { isHeavyOffloadEnabled, isOffloadEnabled, markBackendError, markBackendSuccess, resolveBackend } from "../storage/resolver.js";
import { enqueueObservability } from "../storage/observabilityQueue.js";
import { supaDelete, supaGet, supaPatch, supaUpsert } from "../storage/remote.js";
import { retentionCutoffIso } from "../storage/mapping.js";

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
    tokensTotal: Number(row.tokensTotal ?? row.tokens_total ?? 0),
    requests: parseRequests(row.requests),
    delegationStatus: row.delegationStatus ?? row.delegation_status ?? null,
    delegationSummary: parseJson(row.delegationSummary ?? row.delegation_summary, null),
    riskMeta: parseJson(row.riskMeta ?? row.risk_meta, null),
  };
}

function remoteEnvConfigured() {
  return isOffloadEnabled() && isHeavyOffloadEnabled("modelAgentRuns") && (isPostgresEnabled() || supabaseEnabled());
}
function remoteConfigured() {
  return remoteEnvConfigured() && resolveBackend("modelAgentRuns") !== "sqlite";
}

let queuePromise = Promise.resolve();
function enqueue(task) {
  const p = queuePromise.then(task).catch(() => {});
  queuePromise = p.then(() => {}, () => {});
  return p;
}

async function queueFailed(op, payload) {
  enqueueObservability("modelAgentRuns", { op, ...payload }, async (p) => {
    if (resolveBackend("modelAgentRuns") === "sqlite") throw new Error("remote backend unavailable");
    const fn = remoteOps[p.op];
    if (!fn) throw new Error(`unknown modelAgentRuns op ${p.op}`);
    await fn(p);
  });
}

async function remoteCreate({ id, model, prompt, status, source, routeModel, endpoint, startedAt }) {
  const t = now();
  const row = {
    id, model, prompt, status, output: "", tokensTotal: 0, requests: [], source: source || "agent",
    routeModel: routeModel || null, endpoint: endpoint || null,
    startedAt: startedAt || t, createdAt: t, updatedAt: t,
  };
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `INSERT INTO "${TABLE}"(id, model, prompt, status, output, "tokensTotal", source, "routeModel", endpoint, "startedAt", "createdAt", "updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$10) ON CONFLICT (id) DO UPDATE SET model=$2,prompt=$3,status=$4,"routeModel"=$8,endpoint=$9,"updatedAt"=$10 RETURNING *`,
        [id, model, prompt, status, "", 0, source || "agent", routeModel || null, endpoint || null, startedAt || t],
      );
      if (res?.rows?.[0]) { markBackendSuccess("modelAgentRuns", "postgres"); return shape(res.rows[0]); }
      throw new Error("postgres modelAgentRuns insert failed");
    } catch (e) {
      markBackendError("modelAgentRuns", "postgres", e);
      if (!supabaseEnabled()) throw e;
    }
  }
  if (supabaseEnabled()) {
    await supaUpsert("modelAgentRuns", [row], { onConflict: "id", resolution: "merge-duplicates" });
    return shape(row);
  }
  throw new Error("no remote backend configured");
}

async function remoteUpdate(id, patch) {
  const updatedAt = now();
  if (isPostgresEnabled()) {
    try {
      const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
      if (!keys.length) return await remoteGet(id);
      const jsonCols = new Set(["delegationSummary", "riskMeta"]);
      const vals = keys.map((k) => jsonCols.has(k) && patch[k] != null && typeof patch[k] !== "string" ? stringifyJson(patch[k]) : patch[k]);
      const sets = keys.map((k, i) => `"${k}" = $${i + 2}`).join(", ");
      const res = await pgQuery(`UPDATE "${TABLE}" SET ${sets}, "updatedAt" = $${keys.length + 2} WHERE id = $1 RETURNING *`, [id, ...vals, updatedAt]);
      if (res?.rows?.[0]) { markBackendSuccess("modelAgentRuns", "postgres"); return shape(res.rows[0]); }
      throw new Error("postgres modelAgentRuns update failed");
    } catch (e) {
      markBackendError("modelAgentRuns", "postgres", e);
      if (!supabaseEnabled()) throw e;
    }
  }
  if (supabaseEnabled()) {
    await supaPatch("modelAgentRuns", `id=eq.${encodeURIComponent(id)}`, { ...patch, updatedAt });
    const row = await remoteGet(id);
    return shape(row);
  }
  throw new Error("no remote backend configured");
}

async function remoteGet(id) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "${TABLE}" WHERE id = $1`, [id]);
      if (res?.rows?.[0]) { markBackendSuccess("modelAgentRuns", "postgres"); return shape(res.rows[0]); }
      if (res) return null;
    } catch (e) { markBackendError("modelAgentRuns", "postgres", e); }
  }
  if (supabaseEnabled()) {
    const rows = await supaGet("modelAgentRuns", `select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
    if (Array.isArray(rows) && rows[0]) return shape(rows[0]);
  }
  return null;
}

const remoteOps = {
  create: remoteCreate,
  update: ({ id, patch }) => remoteUpdate(id, patch),
  increment: async ({ id, tokens }) => {
    if (!tokens) return null;
    if (isPostgresEnabled()) {
      try {
        const res = await pgQuery(`UPDATE "${TABLE}" SET "tokensTotal" = COALESCE("tokensTotal",0) + $1, "updatedAt" = $2 WHERE id = $3 RETURNING *`, [tokens, now(), id]);
        if (res?.rows?.[0]) return shape(res.rows[0]);
        throw new Error("postgres increment failed");
      } catch (e) {
        markBackendError("modelAgentRuns", "postgres", e);
        if (!supabaseEnabled()) throw e;
      }
    }
    const existing = await remoteGet(id);
    if (!existing) return null;
    return remoteUpdate(id, { tokensTotal: Number(existing.tokensTotal || 0) + Number(tokens) });
  },
  appendOutput: async ({ id, chunk }) => {
    if (!chunk) return "";
    const existing = await remoteGet(id);
    if (!existing) return null;
    let text = (existing.output || "") + chunk;
    if (text.length > OUTPUT_CAP) text = text.slice(text.length - OUTPUT_CAP);
    await remoteUpdate(id, { output: text });
    return text;
  },
  appendRequest: async ({ runId, req }) => {
    if (!runId || !req?.id) return null;
    const existing = await remoteGet(runId);
    if (!existing) return null;
    const list = parseRequests(existing.requests);
    const idx = list.findIndex((r) => r.id === req.id);
    if (idx >= 0) list[idx] = { ...list[idx], ...req }; else list.push(req);
    if (list.length > REQ_CAP) list.splice(0, list.length - REQ_CAP);
    await remoteUpdate(runId, { requests: list });
    return list;
  },
  delete: async ({ id }) => {
    if (isPostgresEnabled()) {
      const res = await pgQuery(`DELETE FROM "${TABLE}" WHERE id = $1`, [id]);
      if (res) return true;
    }
    if (supabaseEnabled()) {
      await supaDelete("modelAgentRuns", `id=eq.${encodeURIComponent(id)}`);
      return true;
    }
    throw new Error("no remote backend configured");
  },
  markInterrupted: async () => {
    const t = now();
    if (isPostgresEnabled()) {
      const res = await pgQuery(`UPDATE "${TABLE}" SET status = 'interrupted', "endedAt" = $1, "updatedAt" = $2 WHERE status IN ('queued','running')`, [t, t]);
      if (res) return true;
    }
    if (supabaseEnabled()) {
      await supaPatch("modelAgentRuns", "status=in.(queued,running)", { status: "interrupted", endedAt: t, updatedAt: t });
      return true;
    }
    throw new Error("no remote backend configured");
  },
};

async function runRemoteOrQueue(op, payload) {
  if (resolveBackend("modelAgentRuns") === "sqlite") {
    await queueFailed(op, payload);
    throw new Error("remote backend in backoff");
  }
  try {
    return await remoteOps[op](payload);
  } catch (e) {
    markBackendError("modelAgentRuns", isPostgresEnabled() ? "postgres" : "supabase", e);
    await queueFailed(op, payload).catch(() => {});
    throw e;
  }
}

export async function createModelAgentRun({ id, model, prompt }) {
  if (remoteEnvConfigured()) {
    try {
      return await runRemoteOrQueue("create", { id, model, prompt, status: "queued" }) || shape({ id, model, prompt, status: "queued" });
    } catch {
      return shape({ id, model, prompt, status: "queued", output: "", tokensTotal: 0, requests: [], createdAt: now(), updatedAt: now() });
    }
  }
  const db = await getAdapter();
  const t = now();
  const values = [id, model, prompt, "queued", "", 0, t, t];
  db.run(`INSERT INTO ${TABLE}(id, model, prompt, status, output, tokensTotal, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?)`, values);
  return shape(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function createChatModelAgentRun({ id, model, prompt, endpoint = "", routeModel = "" }) {
  if (remoteEnvConfigured()) {
    try {
      return await runRemoteOrQueue("create", { id, model, prompt, status: "running", source: "chat", routeModel, endpoint }) || shape({ id, model, prompt, status: "running", source: "chat" });
    } catch {
      return shape({ id, model, prompt, status: "running", source: "chat", routeModel, endpoint, output: "", tokensTotal: 0, requests: [], createdAt: now(), updatedAt: now() });
    }
  }
  const db = await getAdapter();
  const t = now();
  db.run(`INSERT INTO ${TABLE}(id, model, prompt, status, output, tokensTotal, source, routeModel, endpoint, startedAt, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, model, prompt, "running", "", 0, "chat", routeModel, endpoint, t, t, t]);
  return shape(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function incrementModelAgentTokens(id, tokens) {
  if (!tokens) return null;
  if (remoteEnvConfigured()) {
    try { await runRemoteOrQueue("increment", { id, tokens }); } catch { /* queued */ }
    return null;
  }
  const db = await getAdapter();
  db.run(`UPDATE ${TABLE} SET tokensTotal = COALESCE(tokensTotal, 0) + ?, updatedAt = ? WHERE id = ?`, [tokens, now(), id]);
  return getModelAgentRun(id);
}

export async function getModelAgentRun(id) {
  if (remoteConfigured()) {
    try {
      const row = await remoteGet(id);
      if (row) return row;
    } catch (e) { console.warn("[modelAgentRunsRepo] remote get failed:", e?.message || e); }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]);
  return shape(row);
}

export async function listModelAgentRuns({ limit = 50 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 500);
  const byId = new Map();
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`SELECT * FROM "${TABLE}" ORDER BY "createdAt" DESC LIMIT $1`, [lim]);
        if (res?.rows) { markBackendSuccess("modelAgentRuns", "postgres"); for (const r of res.rows) byId.set(r.id, shape(r)); }
      }
      if (supabaseEnabled()) {
        const rows = await supaGet("modelAgentRuns", `select=*&order=created_at.desc&limit=${lim}`);
        for (const r of rows || []) if (!byId.has(r.id)) byId.set(r.id, shape(r));
      }
    } catch (e) { markBackendError("modelAgentRuns", isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  const legacy = db.all(`SELECT * FROM ${TABLE} ORDER BY createdAt DESC LIMIT ?`, [lim]) || [];
  for (const r of legacy) if (!byId.has(r.id)) byId.set(r.id, shape(r));
  return [...byId.values()].sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""))).slice(0, lim);
}

export async function updateModelAgentRun(id, patch) {
  const allowed = ["status", "error", "tokensTotal", "startedAt", "endedAt", "output", "requests", "delegationStatus", "delegationSummary", "riskMeta", "source", "routeModel", "endpoint"];
  const clean = {};
  for (const k of allowed) if (patch[k] !== undefined) clean[k] = patch[k];
  if (!Object.keys(clean).length) return getModelAgentRun(id);
  if (remoteEnvConfigured()) {
    try { return await runRemoteOrQueue("update", { id, patch: clean }); }
    catch { return shape({ id, ...clean, updatedAt: now() }); }
  }
  const db = await getAdapter();
  const jsonCols = new Set(["delegationSummary", "riskMeta"]);
  const fields = Object.keys(clean);
  const values = fields.map((k) => jsonCols.has(k) ? (clean[k] == null ? null : stringifyJson(clean[k])) : clean[k]);
  const sets = fields.map((k) => `${k} = ?`).join(", ") + `, updatedAt = ?`;
  db.run(`UPDATE ${TABLE} SET ${sets} WHERE id = ?`, [...values, now(), id]);
  return getModelAgentRun(id);
}

export async function appendModelAgentOutput(id, chunk) {
  if (!chunk) return null;
  if (remoteEnvConfigured()) {
    try { return await runRemoteOrQueue("appendOutput", { id, chunk }); }
    catch { return null; }
  }
  const db = await getAdapter();
  return enqueue(() => {
    const row = db.get(`SELECT output FROM ${TABLE} WHERE id = ?`, [id]);
    if (!row) return null;
    let text = (row.output || "") + chunk;
    if (text.length > OUTPUT_CAP) text = text.slice(text.length - OUTPUT_CAP);
    db.run(`UPDATE ${TABLE} SET output = ?, updatedAt = ? WHERE id = ?`, [text, now(), id]);
    return text;
  });
}

export async function markInterruptedModelAgentRuns() {
  if (remoteEnvConfigured()) {
    try { await runRemoteOrQueue("markInterrupted", {}); return; } catch { return; }
  }
  const db = await getAdapter();
  const t = now();
  db.run(`UPDATE ${TABLE} SET status = 'interrupted', endedAt = ?, updatedAt = ? WHERE status IN ('queued','running')`, [t, t]);
}

export async function appendModelAgentRequest(runId, req) {
  if (!runId || !req?.id) return null;
  if (remoteEnvConfigured()) {
    try { return await runRemoteOrQueue("appendRequest", { runId, req }); }
    catch { return null; }
  }
  const db = await getAdapter();
  return enqueue(() => {
    const row = db.get(`SELECT requests FROM ${TABLE} WHERE id = ?`, [runId]);
    if (!row) return null;
    const list = parseRequests(row.requests);
    const idx = list.findIndex((r) => r.id === req.id);
    if (idx >= 0) list[idx] = { ...list[idx], ...req }; else list.push(req);
    if (list.length > REQ_CAP) list.splice(0, list.length - REQ_CAP);
    db.run(`UPDATE ${TABLE} SET requests = ?, updatedAt = ? WHERE id = ?`, [JSON.stringify(list), now(), runId]);
    return list;
  });
}

export async function deleteModelAgentRun(id) {
  if (remoteEnvConfigured()) {
    try { await runRemoteOrQueue("delete", { id }); return; } catch { return; }
  }
  const db = await getAdapter();
  db.run(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
}

export async function summarizeModelAgentRuns(cutoffIso = null) {
  const remoteStat = { total: 0, active: 0, succeeded: 0, failed: 0, tokens: 0 };
  let gotRemote = false;
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const period = cutoffIso ? `"createdAt" >= $1` : "1=1";
        const res = await pgQuery(
          `SELECT COALESCE(SUM(CASE WHEN ${period} THEN 1 ELSE 0 END),0) AS total,
                  COALESCE(SUM(CASE WHEN status IN ('queued','running') THEN 1 ELSE 0 END),0) AS active,
                  COALESCE(SUM(CASE WHEN ${period} AND status='succeeded' THEN 1 ELSE 0 END),0) AS succeeded,
                  COALESCE(SUM(CASE WHEN ${period} AND status IN ('failed','timeout','error') THEN 1 ELSE 0 END),0) AS failed,
                  COALESCE(SUM(CASE WHEN ${period} THEN COALESCE("tokensTotal"::bigint,0) ELSE 0 END),0) AS tokens
           FROM "${TABLE}"`, cutoffIso ? [cutoffIso] : []);
        if (res?.rows?.[0]) {
          const r = res.rows[0];
          Object.assign(remoteStat, { total: Number(r.total) || 0, active: Number(r.active) || 0, succeeded: Number(r.succeeded) || 0, failed: Number(r.failed) || 0, tokens: Number(r.tokens) || 0 });
          gotRemote = true;
        }
      }
      if (supabaseEnabled()) {
        const query = ["select=status,tokens_total,created_at", "limit=10000", "order=created_at.desc"];
        if (cutoffIso) query.push(`created_at=gte.${encodeURIComponent(cutoffIso)}`);
        const rows = await supaGet("modelAgentRuns", query.join("&"));
        if (Array.isArray(rows)) {
          for (const r of rows) {
            remoteStat.total++;
            if (["queued", "running"].includes(r.status)) remoteStat.active++;
            if (r.status === "succeeded") remoteStat.succeeded++;
            if (["failed", "timeout", "error"].includes(r.status)) remoteStat.failed++;
            remoteStat.tokens += Number(r.tokensTotal ?? r.tokens_total ?? 0) || 0;
          }
          gotRemote = true;
        }
      }
    } catch (e) { markBackendError("modelAgentRuns", isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  const legacy = await queryRunSummary(db, TABLE, { cutoffIso, tokenCol: "tokensTotal" });
  if (gotRemote) {
    return {
      total: remoteStat.total + Number(legacy?.total || 0),
      active: remoteStat.active + Number(legacy?.active || 0),
      succeeded: remoteStat.succeeded + Number(legacy?.succeeded || 0),
      failed: remoteStat.failed + Number(legacy?.failed || 0),
      tokens: remoteStat.tokens + Number(legacy?.tokens || 0),
    };
  }
  return legacy;
}

const CHAT_ACTIVE_MAX_AGE_MS = 15 * 60 * 1000;

export async function listActiveModelAgentRuns() {
  const chatCutoffIso = new Date(Date.now() - CHAT_ACTIVE_MAX_AGE_MS).toISOString();
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(
          `SELECT id, model, source, status, "startedAt", "createdAt" FROM "${TABLE}"
            WHERE status IN (${ACTIVE_RUN_STATUS_SQL})
              AND (COALESCE(source, 'agent') != 'chat' OR "createdAt" >= $1) ORDER BY "createdAt" DESC`,
          [chatCutoffIso]);
        if (res?.rows) { markBackendSuccess("modelAgentRuns", "postgres"); return res.rows; }
      }
      if (supabaseEnabled()) {
        const rows = await supaGet("modelAgentRuns", `select=id,model,source,status,started_at,created_at&status=in.(queued,running)&order=created_at.desc&limit=500`);
        if (Array.isArray(rows)) {
          return rows
            .filter((r) => r.source !== "chat" || !r.createdAt || r.createdAt >= chatCutoffIso)
            .map((r) => ({ id: r.id, model: r.model, source: r.source, status: r.status, startedAt: r.startedAt, createdAt: r.createdAt }));
        }
      }
    } catch (e) { markBackendError("modelAgentRuns", isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  return db.all(
    `SELECT id, model, source, status, startedAt, createdAt FROM ${TABLE}
      WHERE status IN (${ACTIVE_RUN_STATUS_SQL}) AND (COALESCE(source, 'agent') != 'chat' OR createdAt >= ?) ORDER BY createdAt DESC`,
    [chatCutoffIso]) || [];
}

export async function sweepStaleChatModelAgentRuns(beforeIso) {
  const t = now();
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`UPDATE "${TABLE}" SET status='interrupted', "endedAt"=$1, "updatedAt"=$2 WHERE source='chat' AND status IN (${ACTIVE_RUN_STATUS_SQL}) AND "createdAt" < $3`, [t, t, beforeIso]);
        if (res) return;
      }
      if (supabaseEnabled()) {
        const rows = await supaGet("modelAgentRuns", `select=id&source=eq.chat&created_at=lt.${encodeURIComponent(beforeIso)}&status=in.(queued,running)&limit=500`);
        for (const r of rows || []) await supaPatch("modelAgentRuns", `id=eq.${encodeURIComponent(r.id)}`, { status: "interrupted", endedAt: t, updatedAt: t });
        return;
      }
    } catch (e) { markBackendError("modelAgentRuns", isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const db = await getAdapter();
  db.run(`UPDATE ${TABLE} SET status = 'interrupted', endedAt = ?, updatedAt = ? WHERE source = 'chat' AND status IN (${ACTIVE_RUN_STATUS_SQL}) AND createdAt < ?`, [t, t, beforeIso]);
}

/** Delete completed runs older than `days` (never active queued/running). */
export async function pruneOldModelAgentRuns({ days = 30 } = {}) {
  const cutoff = retentionCutoffIso(days);
  const active = ["queued", "running"];
  if (remoteConfigured()) {
    if (isPostgresEnabled()) {
      const res = await pgQuery(`DELETE FROM "${TABLE}" WHERE "createdAt" < $1 AND status NOT IN ('queued','running')`, [cutoff]);
      if (res) return res.rowCount || 0;
    }
    if (supabaseEnabled()) {
      const rows = await supaGet("modelAgentRuns", `select=id,status&created_at=lt.${encodeURIComponent(cutoff)}&limit=1000`);
      const old = (rows || []).filter((r) => !active.includes(r.status));
      for (const r of old) await supaDelete("modelAgentRuns", `id=eq.${encodeURIComponent(r.id)}`);
      return old.length;
    }
  }
  const db = await getAdapter();
  const res = db.run(`DELETE FROM ${TABLE} WHERE createdAt < ? AND status NOT IN ('queued','running')`, [cutoff]);
  return res?.changes || 0;
}

export const __test__ = { OUTPUT_CAP, REQ_CAP };
