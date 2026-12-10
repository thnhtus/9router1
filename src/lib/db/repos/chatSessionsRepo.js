import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

function rowToSession(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    providerId: row.providerId,
    modelId: row.modelId,
    messages: parseJson(row.messages, []),
    draft: row.draft || "",
    isActive: row.isActive === 1,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listChatSessions() {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM chatSessions ORDER BY updatedAt DESC`);
  return rows.map(rowToSession);
}

export async function getChatSession(id) {
  if (!id) return null;
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM chatSessions WHERE id = ?`, [id]);
  return rowToSession(row);
}

export async function upsertChatSession(session) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const s = {
    id: session.id,
    title: session.title || "New Chat",
    providerId: session.providerId || null,
    modelId: session.modelId || null,
    messages: Array.isArray(session.messages) ? session.messages : [],
    draft: session.draft || "",
    isActive: session.isActive ? 1 : 0,
    createdAt: session.createdAt || now,
    updatedAt: session.updatedAt || now,
  };
  db.run(
    `INSERT INTO chatSessions(id, title, providerId, modelId, messages, draft, isActive, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       title = excluded.title,
       providerId = excluded.providerId,
       modelId = excluded.modelId,
       messages = excluded.messages,
       draft = excluded.draft,
       isActive = excluded.isActive,
       updatedAt = excluded.updatedAt`,
    [s.id, s.title, s.providerId, s.modelId, stringifyJson(s.messages), s.draft, s.isActive, s.createdAt, s.updatedAt]
  );
  return rowToSession({ ...s, messages: stringifyJson(s.messages) });
}

export async function bulkImportChatSessions(sessions) {
  if (!Array.isArray(sessions) || sessions.length === 0) return 0;
  const db = await getAdapter();
  let imported = 0;
  db.transaction(() => {
    for (const session of sessions) {
      if (!session?.id) continue;
      const existing = db.get(`SELECT id FROM chatSessions WHERE id = ?`, [session.id]);
      if (existing) continue;
      const now = new Date().toISOString();
      const s = {
        id: session.id,
        title: session.title || "New Chat",
        providerId: session.providerId || null,
        modelId: session.modelId || null,
        messages: Array.isArray(session.messages) ? session.messages : [],
        draft: session.draft || "",
        isActive: session.isActive ? 1 : 0,
        createdAt: session.createdAt || now,
        updatedAt: session.updatedAt || now,
      };
      db.run(
        `INSERT INTO chatSessions(id, title, providerId, modelId, messages, draft, isActive, createdAt, updatedAt)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [s.id, s.title, s.providerId, s.modelId, stringifyJson(s.messages), s.draft, s.isActive, s.createdAt, s.updatedAt]
      );
      imported += 1;
    }
  });
  return imported;
}

export async function deleteChatSession(id) {
  if (!id) return false;
  const db = await getAdapter();
  const res = db.run(`DELETE FROM chatSessions WHERE id = ?`, [id]);
  return (res?.changes ?? 0) > 0;
}

export async function setActiveChatSession(id) {
  const db = await getAdapter();
  db.transaction(() => {
    db.run(`UPDATE chatSessions SET isActive = 0`);
    if (id) {
      db.run(`UPDATE chatSessions SET isActive = 1 WHERE id = ?`, [id]);
    }
  });
  return true;
}
