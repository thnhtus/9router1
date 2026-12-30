// Migration 023: local SQLite tracking table for Supabase Storage archives & backups (spec 052).
const migration = {
  version: 23,
  name: "storage-archives",
  up(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS storage_archives (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bucket TEXT NOT NULL,
      object_path TEXT NOT NULL UNIQUE,
      entity TEXT NOT NULL,
      row_count INTEGER NOT NULL DEFAULT 0,
      min_ts TEXT,
      max_ts TEXT,
      raw_bytes INTEGER NOT NULL DEFAULT 0,
      gz_bytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL,
      encrypted INTEGER NOT NULL DEFAULT 0,
      redacted INTEGER NOT NULL DEFAULT 0,
      local_pruned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_storage_archives_entity_ts ON storage_archives(entity, max_ts DESC)`);
  },
};
export default migration;
