const migration = {
  version: 4,
  name: "response-cache",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS responseCache (
        key TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        sourceFormat TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        status INTEGER NOT NULL DEFAULT 200,
        headers TEXT NOT NULL DEFAULT '{}',
        usage TEXT DEFAULT NULL,
        savedCost REAL NOT NULL DEFAULT 0,
        bytes INTEGER NOT NULL DEFAULT 0,
        createdAt INTEGER NOT NULL,
        expiresAt INTEGER NOT NULL,
        lastAccessedAt INTEGER NOT NULL
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_responseCache_expiresAt ON responseCache(expiresAt)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_responseCache_lastAccessedAt ON responseCache(lastAccessedAt)`);
  },
};

export default migration;
