import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled, supabaseInsert, supabaseGet } from "../supabaseRest.js";

const TABLE = "agentRuns";
const LOG_CAP = 32 * 1024;

const now = () => new Date().toISOString();

function rowToRun(row) {
  if (!row) return null;
  return {
    ...row,
    logTail: row.logTail || "",
    delegationLevel: row.delegationLevel || "full",
    delegationContract: parseJson(row.delegationContract, null),
    workspaceBaseline: parseJson(row.workspaceBaseline, null),
    diffSummary: parseJson(row.diffSummary, null),
    sessionRef: row.sessionRef || null,
    parentRunId: row.parentRunId || null,
  };
}

export async function createAgentRun({
  id,
  provider,
  prompt,
  cwd,
  delegationContract = null,
  delegationLevel = "full",
  workspaceBaseline = null,
  diffSummary = null,
  sessionRef = null,
  parentRunId = null,
}) {
  const t = now();
  const values = [
    id, provider, "queued", prompt, cwd || null, "",
    delegationContract ? stringifyJson(delegationContract) : null,
    delegationLevel || "full",
    workspaceBaseline ? stringifyJson(workspaceBaseline) : null,
    diffSummary ? stringifyJson(diffSummary) : null,
    sessionRef || null,
    parentRunId || null,
    t, t,
  ];
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `INSERT INTO "agentRuns"(id, provider, status, prompt, cwd, "logTail", "delegationContract", "delegationLevel", "workspaceBaseline", "diffSummary", "sessionRef", "parentRunId", "createdAt", "updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        values,
      );
      if (res?.rows) return rowToRun(res.rows[0]);
    } catch { /* fall through to SQLite */ }
  }
  const a = await getAdapter();
  a.run(
    `INSERT INTO ${TABLE}(
      id, provider, status, prompt, cwd, logTail,
      delegationContract, delegationLevel, workspaceBaseline, diffSummary, sessionRef, parentRunId,
      createdAt, updatedAt
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    values,
  );
  if (supabaseEnabled()) {
    void supabaseInsert("agentRuns", [Object.fromEntries(
      ["id", "provider", "status", "prompt", "cwd", "logTail", "delegationContract", "delegationLevel", "workspaceBaseline", "diffSummary", "sessionRef", "parentRunId", "createdAt", "updatedAt"].map((k, i) => [k, values[i]])
    )]).catch(() => {});
  }
  return getAgentRun(id);
}

export async function getAgentRun(id) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "agentRuns" WHERE id = $1`, [id]);
      if (res) return rowToRun(res.rows[0] || null);
    } catch { /* fall through */ }
  }
  if (supabaseEnabled()) {
    try {
      const rows = await supabaseGet("agentRuns", `select=*&id=eq.${encodeURIComponent(id)}`);
      if (Array.isArray(rows)) return rowToRun(rows[0] || null);
    } catch { /* fall through */ }
  }
  const a = await getAdapter();
  const row = a.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]);
  return rowToRun(row);
}

export async function listAgentRuns({ limit = 50 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 500);
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "agentRuns" ORDER BY "createdAt" DESC LIMIT $1`, [lim]);
      if (res) return res.rows.map(rowToRun);
    } catch { /* fall through */ }
  }
  if (supabaseEnabled()) {
    try {
      const rows = await supabaseGet("agentRuns", `select=*&order=createdAt.desc&limit=${lim}`);
      if (Array.isArray(rows)) return rows.map(rowToRun);
    } catch { /* fall through */ }
  }
  const a = await getAdapter();
  const rows = a.all(`SELECT * FROM ${TABLE} ORDER BY createdAt DESC LIMIT ?`, [lim]) || [];
  return rows.map(rowToRun);
}

const JSON_FIELDS = new Set(["delegationContract", "workspaceBaseline", "diffSummary"]);

export async function updateAgentRun(id, patch) {
  const allowed = [
    "status", "pid", "exitCode", "error", "logTail", "startedAt", "endedAt", "cwd",
    "delegationContract", "delegationLevel", "workspaceBaseline", "diffSummary", "sessionRef", "parentRunId",
  ];
  const fields = [];
  const values = [];
  for (const k of allowed) {
    if (patch[k] !== undefined) {
      fields.push(k);
      if (JSON_FIELDS.has(k)) {
        values.push(patch[k] ? (typeof patch[k] === "string" ? patch[k] : stringifyJson(patch[k])) : null);
      } else {
        values.push(patch[k]);
      }
    }
  }
  if (!fields.length) return getAgentRun(id);
  const updatedAt = now();

  if (isPostgresEnabled()) {
    try {
      const sets = fields.map((k, i) => `"${k}" = $${i + 2}`).join(", ");
      const res = await pgQuery(
        `UPDATE "agentRuns" SET ${sets}, "updatedAt" = $${fields.length + 2} WHERE id = $1 RETURNING *`,
        [id, ...values, updatedAt],
      );
      if (res?.rows) return rowToRun(res.rows[0]);
    } catch { /* fall through */ }
  }

  const a = await getAdapter();
  const sets = fields.map((k) => `${k} = ?`);
  sets.push("updatedAt = ?");
  a.run(`UPDATE ${TABLE} SET ${sets.join(", ")} WHERE id = ?`, [...values, updatedAt, id]);
  return getAgentRun(id);
}

export async function appendAgentLog(id, chunk) {
  const a = await getAdapter();
  const row = a.get(`SELECT logTail FROM ${TABLE} WHERE id = ?`, [id]);
  if (!row) return;
  let tail = (row.logTail || "") + chunk;
  if (tail.length > LOG_CAP) tail = tail.slice(tail.length - LOG_CAP);
  const updatedAt = now();
  a.run(`UPDATE ${TABLE} SET logTail = ?, updatedAt = ? WHERE id = ?`, [tail, updatedAt, id]);
  if (isPostgresEnabled()) {
    try {
      await pgQuery(`UPDATE "agentRuns" SET "logTail" = $2, "updatedAt" = $3 WHERE id = $1`, [id, tail, updatedAt]);
    } catch { /* fail-open */ }
  }
}

// Orphaned rows from a previous process can never finish: mark them on boot.
export async function markInterruptedRuns() {
  const t = now();
  if (isPostgresEnabled()) {
    try {
      await pgQuery(
        `UPDATE "agentRuns" SET status = 'interrupted', "endedAt" = $1, "updatedAt" = $2 WHERE status IN ('queued','running','soft_interrupting')`,
        [t, t],
      );
      return;
    } catch { /* fall through */ }
  }
  const a = await getAdapter();
  a.run(
    `UPDATE ${TABLE} SET status = 'interrupted', endedAt = ?, updatedAt = ? WHERE status IN ('queued','running','soft_interrupting')`,
    [t, t],
  );
}

export async function deleteAgentRun(id) {
  if (isPostgresEnabled()) {
    try {
      await pgQuery(`DELETE FROM "agentRuns" WHERE id = $1`, [id]);
      return;
    } catch { /* fall through */ }
  }
  const a = await getAdapter();
  a.run(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
}

/** Aggregate counts. Postgres path mirrors the SQLite rollup so stats stay on the data plane. */
export async function summarizeAgentRuns(cutoffIso = null) {
  if (isPostgresEnabled()) {
    try {
      const period = cutoffIso ? `"createdAt" >= $1` : "1=1";
      const res = await pgQuery(
        `SELECT
           COALESCE(SUM(CASE WHEN ${period} THEN 1 ELSE 0 END), 0) AS total,
           COALESCE(SUM(CASE WHEN status IN ('queued','running','soft_interrupting') THEN 1 ELSE 0 END), 0) AS active,
           COALESCE(SUM(CASE WHEN ${period} AND status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
           COALESCE(SUM(CASE WHEN ${period} AND status IN ('failed','timeout','error') THEN 1 ELSE 0 END), 0) AS failed,
           COALESCE(SUM(CASE WHEN ${period} THEN COALESCE("tokensTotal"::bigint, 0) ELSE 0 END), 0) AS tokens
         FROM "agentRuns"`,
        cutoffIso ? [cutoffIso] : [],
      );
      if (res?.rows?.[0]) {
        const r = res.rows[0];
        return { total: Number(r.total) || 0, active: Number(r.active) || 0, succeeded: Number(r.succeeded) || 0, failed: Number(r.failed) || 0, tokens: Number(r.tokens) || 0 };
      }
    } catch { /* fall through */ }
  }
  const a = await getAdapter();
  const { queryRunSummary } = await import("../helpers/runSummary.js");
  return queryRunSummary(a, TABLE, { cutoffIso });
}

export async function listActiveAgentRuns() {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `SELECT id, provider, status, "startedAt", "createdAt" FROM "agentRuns" WHERE status IN ('queued','running','soft_interrupting') ORDER BY "createdAt" DESC`,
      );
      if (res) return res.rows;
    } catch { /* fall through */ }
  }
  const a = await getAdapter();
  return a.all(
    `SELECT id, provider, status, startedAt, createdAt FROM ${TABLE} WHERE status IN ('queued','running','soft_interrupting') ORDER BY createdAt DESC`,
  ) || [];
}
