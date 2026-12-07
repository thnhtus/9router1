import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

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
  const a = await getAdapter();
  const t = now();
  a.run(
    `INSERT INTO ${TABLE}(
      id, provider, status, prompt, cwd, logTail,
      delegationContract, delegationLevel, workspaceBaseline, diffSummary, sessionRef, parentRunId,
      createdAt, updatedAt
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id,
      provider,
      "queued",
      prompt,
      cwd || null,
      "",
      delegationContract ? stringifyJson(delegationContract) : null,
      delegationLevel || "full",
      workspaceBaseline ? stringifyJson(workspaceBaseline) : null,
      diffSummary ? stringifyJson(diffSummary) : null,
      sessionRef || null,
      parentRunId || null,
      t,
      t,
    ],
  );
  return getAgentRun(id);
}

export async function getAgentRun(id) {
  const a = await getAdapter();
  const row = a.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]);
  return rowToRun(row);
}

export async function listAgentRuns({ limit = 50 } = {}) {
  const a = await getAdapter();
  const rows = a.all(`SELECT * FROM ${TABLE} ORDER BY createdAt DESC LIMIT ?`, [limit]) || [];
  return rows.map(rowToRun);
}

const JSON_FIELDS = new Set(["delegationContract", "workspaceBaseline", "diffSummary"]);

export async function updateAgentRun(id, patch) {
  const a = await getAdapter();
  const allowed = [
    "status", "pid", "exitCode", "error", "logTail", "startedAt", "endedAt", "cwd",
    "delegationContract", "delegationLevel", "workspaceBaseline", "diffSummary", "sessionRef", "parentRunId",
  ];
  const sets = [];
  const vals = [];
  for (const k of allowed) {
    if (patch[k] !== undefined) {
      sets.push(`${k} = ?`);
      if (JSON_FIELDS.has(k)) {
        vals.push(patch[k] ? (typeof patch[k] === "string" ? patch[k] : stringifyJson(patch[k])) : null);
      } else {
        vals.push(patch[k]);
      }
    }
  }
  if (!sets.length) return getAgentRun(id);
  sets.push("updatedAt = ?");
  vals.push(now());
  vals.push(id);
  a.run(`UPDATE ${TABLE} SET ${sets.join(", ")} WHERE id = ?`, vals);
  return getAgentRun(id);
}

export async function appendAgentLog(id, chunk) {
  const a = await getAdapter();
  const row = a.get(`SELECT logTail FROM ${TABLE} WHERE id = ?`, [id]);
  if (!row) return;
  let tail = (row.logTail || "") + chunk;
  if (tail.length > LOG_CAP) tail = tail.slice(tail.length - LOG_CAP);
  a.run(`UPDATE ${TABLE} SET logTail = ?, updatedAt = ? WHERE id = ?`, [tail, now(), id]);
}

// Orphaned rows from a previous process can never finish: mark them on boot.
export async function markInterruptedRuns() {
  const a = await getAdapter();
  const t = now();
  a.run(
    `UPDATE ${TABLE} SET status = 'interrupted', endedAt = ?, updatedAt = ? WHERE status IN ('queued','running','soft_interrupting')`,
    [t, t],
  );
}

export async function deleteAgentRun(id) {
  const a = await getAdapter();
  a.run(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
}
