import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { queryRunSummary } from "../helpers/runSummary.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { isOffloadEnabled, markBackendError, markBackendSuccess, resolveBackend } from "../storage/resolver.js";
import { enqueueOutbox, registerOutboxHandler } from "../storage/outbox.js";
import { supaDelete, supaGet, supaPatch, supaUpsert } from "../storage/remote.js";

const TABLE = "agentRuns";
const ENTITY = "agentRuns";
const LOG_CAP = 32 * 1024;
const now = () => new Date().toISOString();
const JSON_FIELDS = new Set(["delegationContract", "workspaceBaseline", "diffSummary"]);

function parseMaybe(v, fallback) {
  if (v == null) return fallback;
  if (typeof v === "object") return v;
  return parseJson(v, fallback);
}
function rowToRun(row) {
  if (!row) return null;
  return {
    ...row,
    logTail: row.logTail ?? row.log_tail ?? "",
    delegationLevel: row.delegationLevel ?? row.delegation_level ?? "full",
    delegationContract: parseMaybe(row.delegationContract ?? row.delegation_contract, null),
    workspaceBaseline: parseMaybe(row.workspaceBaseline ?? row.workspace_baseline, null),
    diffSummary: parseMaybe(row.diffSummary ?? row.diff_summary, null),
    sessionRef: row.sessionRef ?? row.session_ref ?? null,
    parentRunId: row.parentRunId ?? row.parent_run_id ?? null,
    exitCode: row.exitCode ?? row.exit_code ?? null,
    startedAt: row.startedAt ?? row.started_at ?? null,
    endedAt: row.endedAt ?? row.ended_at ?? null,
    createdAt: row.createdAt ?? row.created_at,
    updatedAt: row.updatedAt ?? row.updated_at,
    pid: row.pid ?? null,
  };
}

function remoteEnvConfigured() { return isOffloadEnabled() && (isPostgresEnabled() || supabaseEnabled()); }
function remoteConfigured() { return remoteEnvConfigured() && resolveBackend(ENTITY) !== "sqlite"; }

function toRemoteRow(row) {
  return {
    id: row.id, provider: row.provider, status: row.status, prompt: row.prompt, cwd: row.cwd ?? null,
    pid: row.pid ?? null, exitCode: row.exitCode ?? null, error: row.error ?? null, logTail: row.logTail ?? "",
    startedAt: row.startedAt ?? null, endedAt: row.endedAt ?? null,
    delegationContract: parseMaybe(row.delegationContract, null), delegationLevel: row.delegationLevel || "full",
    workspaceBaseline: parseMaybe(row.workspaceBaseline, null), diffSummary: parseMaybe(row.diffSummary, null),
    sessionRef: row.sessionRef ?? null, parentRunId: row.parentRunId ?? null,
    createdAt: row.createdAt || now(), updatedAt: row.updatedAt || now(),
  };
}

async function sendRemote(row) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `INSERT INTO "${TABLE}"(id, provider, status, prompt, cwd, "logTail", "delegationContract", "delegationLevel", "workspaceBaseline", "diffSummary", "sessionRef", "parentRunId", "createdAt", "updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (id) DO UPDATE SET provider=EXCLUDED.provider, status=EXCLUDED.status, prompt=EXCLUDED.prompt, cwd=EXCLUDED.cwd, "logTail"=EXCLUDED."logTail", "delegationContract"=EXCLUDED."delegationContract", "delegationLevel"=EXCLUDED."delegationLevel", "workspaceBaseline"=EXCLUDED."workspaceBaseline", "diffSummary"=EXCLUDED."diffSummary", "sessionRef"=EXCLUDED."sessionRef", "parentRunId"=EXCLUDED."parentRunId", "updatedAt"=EXCLUDED."updatedAt"`,
        [row.id, row.provider, row.status, row.prompt, row.cwd ?? null, row.logTail ?? "", row.delegationContract == null ? null : stringifyJson(row.delegationContract), row.delegationLevel || "full", row.workspaceBaseline == null ? null : stringifyJson(row.workspaceBaseline), row.diffSummary == null ? null : stringifyJson(row.diffSummary), row.sessionRef ?? null, row.parentRunId ?? null, row.createdAt, row.updatedAt],
      );
      if (!res) throw new Error("postgres agentRuns write failed");
      markBackendSuccess(ENTITY, "postgres");
      return;
    } catch (e) { markBackendError(ENTITY, "postgres", e); if (!supabaseEnabled()) throw e; }
  }
  if (supabaseEnabled()) {
    const remote = toRemoteRow(row);
    await supaUpsert(ENTITY, [remote], { onConflict: "id", resolution: "merge-duplicates" });
    return;
  }
  throw new Error("no remote backend configured");
}
registerOutboxHandler(ENTITY, async (payload) => { await sendRemote(payload.row); });

function writeSqlite(a, row) {
  a.run(
    `INSERT INTO ${TABLE}(id, provider, status, prompt, cwd, logTail, delegationContract, delegationLevel, workspaceBaseline, diffSummary, sessionRef, parentRunId, createdAt, updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET provider=excluded.provider, status=excluded.status, prompt=excluded.prompt, cwd=excluded.cwd, logTail=excluded.logTail, delegationContract=excluded.delegationContract, delegationLevel=excluded.delegationLevel, workspaceBaseline=excluded.workspaceBaseline, diffSummary=excluded.diffSummary, sessionRef=excluded.sessionRef, parentRunId=excluded.parentRunId, updatedAt=excluded.updatedAt`,
    [row.id, row.provider, row.status, row.prompt, row.cwd ?? null, row.logTail ?? "", row.delegationContract == null ? null : stringifyJson(row.delegationContract), row.delegationLevel || "full", row.workspaceBaseline == null ? null : stringifyJson(row.workspaceBaseline), row.diffSummary == null ? null : stringifyJson(row.diffSummary), row.sessionRef ?? null, row.parentRunId ?? null, row.createdAt, row.updatedAt],
  );
}

export async function createAgentRun(data) {
  const t = now();
  const row = toRemoteRow({ ...data, status: "queued", logTail: "", createdAt: t, updatedAt: t });
  if (remoteEnvConfigured()) {
    const fallback = async (err) => {
      if (err) markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", err);
      const a = await getAdapter(); writeSqlite(a, row);
      await enqueueOutbox({ entity: ENTITY, op: "upsert", rowKey: row.id, payload: { row } }).catch(() => {});
    };
    if (!remoteConfigured()) { await fallback(null); return getAgentRun(row.id); }
    try { await sendRemote(row); } catch (e) { await fallback(e); }
    return getAgentRun(row.id);
  }
  const a = await getAdapter(); writeSqlite(a, row);
  return getAgentRun(row.id);
}

export async function getAgentRun(id) {
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`SELECT * FROM "${TABLE}" WHERE id = $1`, [id]);
        if (res?.rows?.[0]) return rowToRun(res.rows[0]);
      }
      if (supabaseEnabled()) {
        const rows = await supaGet(ENTITY, `select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
        if (rows?.[0]) return rowToRun(rows[0]);
      }
    } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const a = await getAdapter();
  return rowToRun(a.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function listAgentRuns({ limit = 50 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 500);
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`SELECT * FROM "${TABLE}" ORDER BY "createdAt" DESC LIMIT $1`, [lim]);
        if (res?.rows?.length) return res.rows.map(rowToRun);
      }
      if (supabaseEnabled()) {
        const rows = await supaGet(ENTITY, `select=*&order=created_at.desc&limit=${lim}`);
        if (Array.isArray(rows) && rows.length) return rows.map(rowToRun);
      }
    } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const a = await getAdapter();
  return (a.all(`SELECT * FROM ${TABLE} ORDER BY createdAt DESC LIMIT ?`, [lim]) || []).map(rowToRun);
}

export async function updateAgentRun(id, patch) {
  const allowed = ["status", "pid", "exitCode", "error", "logTail", "startedAt", "endedAt", "cwd", "delegationContract", "delegationLevel", "workspaceBaseline", "diffSummary", "sessionRef", "parentRunId"];
  const clean = {};
  for (const k of allowed) if (patch[k] !== undefined) clean[k] = patch[k];
  if (!Object.keys(clean).length) return getAgentRun(id);
  const updatedAt = now();
  if (remoteEnvConfigured()) {
    const existing = await getAgentRun(id);
    const row = toRemoteRow({ ...(existing || { id, provider: "unknown", status: "queued", prompt: "", createdAt: now() }), ...clean, updatedAt });
    const apply = async () => {
      if (isPostgresEnabled()) {
        const keys = Object.keys(clean);
        const vals = keys.map((k) => JSON_FIELDS.has(k) ? (clean[k] == null ? null : stringifyJson(clean[k])) : clean[k]);
        const sets = keys.map((k, i) => `"${k}" = $${i + 2}`).join(", ");
        const res = await pgQuery(`UPDATE "${TABLE}" SET ${sets}, "updatedAt" = $${keys.length + 2} WHERE id = $1`, [id, ...vals, updatedAt]);
        if (!res) throw new Error("postgres agentRuns update failed");
        markBackendSuccess(ENTITY, "postgres");
        return;
      }
      if (supabaseEnabled()) { await supaPatch(ENTITY, `id=eq.${encodeURIComponent(id)}`, { ...clean, updatedAt }); return; }
      throw new Error("no remote backend configured");
    };
    try {
      if (resolveBackend(ENTITY) === "sqlite") throw new Error("backoff");
      await apply();
      return getAgentRun(id);
    } catch (e) {
      markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e);
      const a = await getAdapter();
      const sets = Object.keys(clean).map((k) => `${k} = ?`).concat("updatedAt = ?");
      const vals = Object.values(clean).map((v, i) => JSON_FIELDS.has(Object.keys(clean)[i]) ? (v == null ? null : stringifyJson(v)) : v);
      a.run(`UPDATE ${TABLE} SET ${sets.join(", ")} WHERE id = ?`, [...vals, updatedAt, id]);
      await enqueueOutbox({ entity: ENTITY, op: "upsert", rowKey: id, payload: { row } }).catch(() => {});
      return getAgentRun(id);
    }
  }
  const a = await getAdapter();
  const keys = Object.keys(clean);
  const vals = keys.map((k) => JSON_FIELDS.has(k) ? (clean[k] == null ? null : stringifyJson(clean[k])) : clean[k]);
  a.run(`UPDATE ${TABLE} SET ${keys.map((k) => `${k} = ?`).join(", ")}, updatedAt = ? WHERE id = ?`, [...vals, updatedAt, id]);
  return getAgentRun(id);
}

export async function appendAgentLog(id, chunk) {
  const existing = await getAgentRun(id);
  if (!existing) return;
  let tail = (existing.logTail || "") + chunk;
  if (tail.length > LOG_CAP) tail = tail.slice(tail.length - LOG_CAP);
  await updateAgentRun(id, { logTail: tail });
}

export async function markInterruptedRuns() {
  const t = now();
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) {
        const res = await pgQuery(`UPDATE "${TABLE}" SET status='interrupted', "endedAt"=$1, "updatedAt"=$2 WHERE status IN ('queued','running','soft_interrupting')`, [t, t]);
        if (res) return;
      }
      if (supabaseEnabled()) {
        const rows = await supaGet(ENTITY, "select=id&status=in.(queued,running,soft_interrupting)&limit=500");
        for (const r of rows || []) await supaPatch(ENTITY, `id=eq.${encodeURIComponent(r.id)}`, { status: "interrupted", endedAt: t, updatedAt: t });
        return;
      }
    } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const a = await getAdapter();
  a.run(`UPDATE ${TABLE} SET status='interrupted', endedAt=?, updatedAt=? WHERE status IN ('queued','running','soft_interrupting')`, [t, t]);
}

export async function deleteAgentRun(id) {
  if (remoteConfigured()) {
    try {
      if (isPostgresEnabled()) { const res = await pgQuery(`DELETE FROM "${TABLE}" WHERE id = $1`, [id]); if (res) return; }
      if (supabaseEnabled()) { await supaDelete(ENTITY, `id=eq.${encodeURIComponent(id)}`); return; }
    } catch (e) { markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", e); }
  }
  const a = await getAdapter();
  a.run(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
}

export async function summarizeAgentRuns(cutoffIso = null) {
  if (isPostgresEnabled()) {
    try {
      const period = cutoffIso ? `"createdAt" >= $1` : "1=1";
      const res = await pgQuery(
        `SELECT COALESCE(SUM(CASE WHEN ${period} THEN 1 ELSE 0 END),0) AS total,
                COALESCE(SUM(CASE WHEN status IN ('queued','running','soft_interrupting') THEN 1 ELSE 0 END),0) AS active,
                COALESCE(SUM(CASE WHEN ${period} AND status='succeeded' THEN 1 ELSE 0 END),0) AS succeeded,
                COALESCE(SUM(CASE WHEN ${period} AND status IN ('failed','timeout','error') THEN 1 ELSE 0 END),0) AS failed,
                COALESCE(SUM(CASE WHEN ${period} THEN COALESCE("tokensTotal"::bigint,0) ELSE 0 END),0) AS tokens
         FROM "agentRuns"`, cutoffIso ? [cutoffIso] : []);
      if (res?.rows?.[0]) {
        const r = res.rows[0];
        return { total: Number(r.total) || 0, active: Number(r.active) || 0, succeeded: Number(r.succeeded) || 0, failed: Number(r.failed) || 0, tokens: Number(r.tokens) || 0 };
      }
    } catch { /* fall through */ }
  }
  if (remoteConfigured() && supabaseEnabled()) {
    try {
      const qs = ["select=status,created_at", "limit=10000"];
      if (cutoffIso) qs.push(`created_at=gte.${encodeURIComponent(cutoffIso)}`);
      const rows = await supaGet(ENTITY, qs.join("&"));
      if (Array.isArray(rows) && rows.length) {
        const out = { total: 0, active: 0, succeeded: 0, failed: 0, tokens: 0 };
        for (const r of rows) {
          out.total++;
          if (["queued", "running", "soft_interrupting"].includes(r.status)) out.active++;
          if (r.status === "succeeded") out.succeeded++;
          if (["failed", "timeout", "error"].includes(r.status)) out.failed++;
        }
        return out;
      }
    } catch { /* fall through */ }
  }
  const a = await getAdapter();
  return queryRunSummary(a, TABLE, { cutoffIso });
}

export async function listActiveAgentRuns() {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT id, provider, status, "startedAt", "createdAt" FROM "agentRuns" WHERE status IN ('queued','running','soft_interrupting') ORDER BY "createdAt" DESC`);
      if (res) return res.rows;
    } catch { /* fall through */ }
  }
  if (remoteConfigured() && supabaseEnabled()) {
    try {
      const rows = await supaGet(ENTITY, "select=id,provider,status,started_at,created_at&status=in.(queued,running,soft_interrupting)&order=created_at.desc&limit=500");
      if (Array.isArray(rows)) return rows.map((r) => ({ id: r.id, provider: r.provider, status: r.status, startedAt: r.startedAt ?? r.started_at, createdAt: r.createdAt ?? r.created_at }));
    } catch { /* fall through */ }
  }
  const a = await getAdapter();
  return a.all(`SELECT id, provider, status, startedAt, createdAt FROM ${TABLE} WHERE status IN ('queued','running','soft_interrupting') ORDER BY createdAt DESC`) || [];
}
