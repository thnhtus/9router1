import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";

const TABLE = "agentAutomations";
const now = () => new Date().toISOString();

export function rowToAutomation(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    triggerType: row.triggerType,
    agent: row.agent,
    prompt: row.prompt,
    cwd: row.cwd || null,
    enabled: !!row.enabled,
    cooldownSeconds: Number(row.cooldownSeconds ?? 300),
    lastFiredAt: row.lastFiredAt || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listAutomations() {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${TABLE} ORDER BY createdAt DESC`);
  return rows.map(rowToAutomation);
}

export async function getAutomation(id) {
  const db = await getAdapter();
  return rowToAutomation(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function getAutomationByName(name) {
  const db = await getAdapter();
  return rowToAutomation(db.get(`SELECT * FROM ${TABLE} WHERE name = ?`, [name]));
}

export async function createAutomation(data) {
  const db = await getAdapter();
  const id = uuidv4();
  const t = now();
  db.run(
    `INSERT INTO ${TABLE}(id, name, triggerType, agent, prompt, cwd, enabled, cooldownSeconds, lastFiredAt, createdAt, updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id,
      data.name,
      data.triggerType,
      data.agent,
      data.prompt,
      data.cwd || null,
      data.enabled ? 1 : 0,
      data.cooldownSeconds ?? 300,
      null,
      t,
      t,
    ],
  );
  return getAutomation(id);
}

export async function updateAutomation(id, data) {
  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]);
  if (!existing) return null;
  const merged = {
    name: data.name ?? existing.name,
    triggerType: data.triggerType ?? existing.triggerType,
    agent: data.agent ?? existing.agent,
    prompt: data.prompt ?? existing.prompt,
    cwd: data.cwd !== undefined ? data.cwd : existing.cwd,
    enabled: data.enabled !== undefined ? (data.enabled ? 1 : 0) : existing.enabled,
    cooldownSeconds: data.cooldownSeconds ?? existing.cooldownSeconds,
  };
  db.run(
    `UPDATE ${TABLE} SET name=?, triggerType=?, agent=?, prompt=?, cwd=?, enabled=?, cooldownSeconds=?, updatedAt=? WHERE id=?`,
    [merged.name, merged.triggerType, merged.agent, merged.prompt, merged.cwd, merged.enabled, merged.cooldownSeconds, now(), id],
  );
  return getAutomation(id);
}

export async function setLastFiredAt(id, ts) {
  const db = await getAdapter();
  db.run(`UPDATE ${TABLE} SET lastFiredAt=?, updatedAt=? WHERE id=?`, [ts, now(), id]);
}

export async function deleteAutomation(id) {
  const db = await getAdapter();
  db.run(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
}