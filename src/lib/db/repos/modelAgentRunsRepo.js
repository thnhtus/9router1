import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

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
  const db = await getAdapter();
  const t = now();
  db.run(
    `INSERT INTO ${TABLE}(id, model, prompt, status, output, tokensTotal, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?)`,
    [id, model, prompt, "queued", "", 0, t, t],
  );
  return getModelAgentRun(id);
}

/** Lightweight row for an auto-tracked real chat request (no runner, no output capture). */
export async function createChatModelAgentRun({ id, model, prompt, endpoint = "", routeModel = "" }) {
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
  const db = await getAdapter();
  db.run(`UPDATE ${TABLE} SET tokensTotal = COALESCE(tokensTotal, 0) + ?, updatedAt = ? WHERE id = ?`, [tokens, now(), id]);
  return getModelAgentRun(id);
}

export async function getModelAgentRun(id) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]);
  if (!row) return null;
  return shape(row);
}

export async function listModelAgentRuns({ limit = 50 } = {}) {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${TABLE} ORDER BY createdAt DESC LIMIT ?`, [limit]) || [];
  return rows.map(shape);
}

export async function updateModelAgentRun(id, patch) {
  const db = await getAdapter();
  const allowed = ["status", "error", "tokensTotal", "startedAt", "endedAt", "output", "requests", "delegationStatus", "delegationSummary", "riskMeta"];
  const jsonCols = new Set(["delegationSummary", "riskMeta"]);
  const sets = [];
  const vals = [];
  for (const k of allowed) {
    if (patch[k] !== undefined) {
      sets.push(`${k} = ?`);
      if (jsonCols.has(k)) {
        vals.push(patch[k] === null ? null : (typeof patch[k] === "string" ? patch[k] : stringifyJson(patch[k])));
      } else {
        vals.push(patch[k]);
      }
    }
  }
  if (!sets.length) return getModelAgentRun(id);
  sets.push("updatedAt = ?");
  vals.push(now(), id);
  db.run(`UPDATE ${TABLE} SET ${sets.join(", ")} WHERE id = ?`, vals);
  return getModelAgentRun(id);
}

export async function appendModelAgentOutput(id, chunk) {
  if (!chunk) return null;
  const db = await getAdapter();
  const row = db.get(`SELECT output FROM ${TABLE} WHERE id = ?`, [id]);
  if (!row) return null;
  let text = (row.output || "") + chunk;
  if (text.length > OUTPUT_CAP) text = text.slice(text.length - OUTPUT_CAP);
  db.run(`UPDATE ${TABLE} SET output = ?, updatedAt = ? WHERE id = ?`, [text, now(), id]);
  return text;
}

export async function markInterruptedModelAgentRuns() {
  const db = await getAdapter();
  const t = now();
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
  const db = await getAdapter();
  db.run(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
}
