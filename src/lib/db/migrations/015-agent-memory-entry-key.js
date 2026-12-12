// Migration 015: durable dedupe key for harness memory entries.
//
// Harness ingest retries the same memory write after a network error; the
// metadata.entryKey is the idempotency key. A partial unique index makes the
// retry a no-op at the DB level instead of an in-memory LRU that dies on
// restart. Expression indexes need SQLite JSON1 (present in node:sqlite and
// better-sqlite3). Postgres gets the equivalent index in postgres.js DDL.
import { parseJson } from "../helpers/jsonCol.js";

const migration = {
  version: 15,
  name: "agent-memory-entry-key",
  up(db) {
    const cols = db.all("PRAGMA table_info(agentMemories)");
    if (!cols?.length) return; // table created later by syncSchemaFromTables

    try {
      db.all("SELECT json_extract('{\"a\":1}', '$.a') AS v");
    } catch {
      return; // JSON1 unavailable: harness ingest dedupe falls back to unique violations only
    }

    // Collapse pre-existing duplicates first: keep the oldest row per key.
    const rows = db.all("SELECT id, metadata, createdAt FROM agentMemories");
    const keep = new Map(); // entryKey -> oldest row id
    for (const row of rows) {
      const key = parseJson(row.metadata, {})?.entryKey;
      if (!key) continue;
      const prev = keep.get(key);
      if (!prev || String(row.createdAt) < String(prev.createdAt)) keep.set(key, row.id);
    }
    for (const row of rows) {
      const key = parseJson(row.metadata, {})?.entryKey;
      if (key && keep.get(key) !== row.id) db.run("DELETE FROM agentMemories WHERE id = ?", [row.id]);
    }

    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_am_entry_key
        ON agentMemories(json_extract(metadata, '$.entryKey'))
        WHERE json_extract(metadata, '$.entryKey') IS NOT NULL;
    `);
  },
};

export default migration;
