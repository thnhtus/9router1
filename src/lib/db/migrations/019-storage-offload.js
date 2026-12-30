// Migration 019: durable outbox table for remote storage offload fallback.
const migration = {
  version: 19,
  name: "storage-offload",
  up(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS storage_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity TEXT NOT NULL,
      op TEXT NOT NULL,
      row_key TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT NOT NULL,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_storage_outbox_key ON storage_outbox(entity, op, row_key)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_storage_outbox_due ON storage_outbox(next_retry_at)`);
  },
};
export default migration;
