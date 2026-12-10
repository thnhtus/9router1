const migration = {
  version: 12,
  name: "state-persistence-to-db",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS chatSessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT 'New Chat',
        providerId TEXT,
        modelId TEXT,
        messages TEXT NOT NULL DEFAULT '[]',
        draft TEXT DEFAULT '',
        isActive INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cs_updated ON chatSessions(updatedAt DESC);

      CREATE TABLE IF NOT EXISTS comboTraces (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        combo TEXT NOT NULL,
        strategy TEXT NOT NULL,
        status TEXT NOT NULL,
        cost REAL DEFAULT 0,
        attempts TEXT NOT NULL DEFAULT '[]',
        startedAt INTEGER NOT NULL,
        endedAt INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_ct_started ON comboTraces(startedAt DESC);
    `);
  },
};

export default migration;
