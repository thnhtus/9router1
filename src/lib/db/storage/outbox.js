import { getAdapter } from "../driver.js";

const handlers = (globalThis.__storageOutboxHandlers ||= new Map());

export function registerOutboxHandler(entity, handler) {
  if (typeof handler === "function") handlers.set(entity, handler);
}

function nowIso() {
  return new Date().toISOString();
}

export async function enqueueOutbox({ entity, op = "upsert", rowKey, payload }) {
  const db = await getAdapter();
  const t = nowIso();
  const key = String(rowKey ?? "");
  db.run(
    `INSERT INTO storage_outbox(entity, op, row_key, payload, attempts, next_retry_at, created_at, updated_at)
     VALUES(?,?,?,?,0,?,?,?)
     ON CONFLICT(entity, op, row_key) DO UPDATE SET
       payload = excluded.payload, next_retry_at = excluded.next_retry_at, updated_at = excluded.updated_at`,
    [entity, op, key, JSON.stringify(payload ?? {}), t, t, t],
  );
  return { entity, op, rowKey: key };
}

export async function pendingOutbox(entity = null) {
  const db = await getAdapter();
  const row = entity
    ? db.get(`SELECT COUNT(*) AS c FROM storage_outbox WHERE entity = ?`, [entity])
    : db.get(`SELECT COUNT(*) AS c FROM storage_outbox`);
  return Number(row?.c || 0);
}

export async function flushOutbox({ limit = 50 } = {}) {
  const db = await getAdapter();
  const now = nowIso();
  const rows = db.all(
    `SELECT * FROM storage_outbox WHERE next_retry_at <= ? ORDER BY id ASC LIMIT ?`,
    [now, Math.max(1, Number(limit) || 50)],
  ) || [];
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    const handler = handlers.get(row.entity);
    if (!handler) {
      failed++;
      await bumpFailure(db, row, new Error(`no outbox handler for ${row.entity}`));
      continue;
    }
    try {
      const payload = row.payload ? JSON.parse(row.payload) : {};
      await handler(payload, row.op, row);
      db.run(`DELETE FROM storage_outbox WHERE id = ?`, [row.id]);
      sent++;
    } catch (err) {
      failed++;
      await bumpFailure(db, row, err);
    }
  }
  return { sent, failed, processed: rows.length };
}

async function bumpFailure(db, row, err) {
  const attempts = Number(row.attempts || 0) + 1;
  const delayMs = Math.min(60_000 * 5, 1000 * 2 ** Math.min(attempts, 12));
  const next = new Date(Date.now() + delayMs).toISOString();
  const msg = String(err?.message || err || "unknown error").slice(0, 300);
  db.run(
    `UPDATE storage_outbox SET attempts = ?, next_retry_at = ?, last_error = ?, updated_at = ? WHERE id = ?`,
    [attempts, next, msg, nowIso(), row.id],
  );
}

export function clearOutboxHandlers() {
  handlers.clear();
}
