const migration = {
  version: 7,
  name: "response-cache-v3",
  up(db) {
    const cols = db.all(`PRAGMA table_info(responseCache)`);
    const existing = new Set((cols || []).map((c) => c?.name));

    if (!existing.has("bodyEncoding")) {
      db.exec(`ALTER TABLE responseCache ADD COLUMN bodyEncoding TEXT NOT NULL DEFAULT 'none'`);
    }
    if (!existing.has("rawBytes")) {
      db.exec(`ALTER TABLE responseCache ADD COLUMN rawBytes INTEGER NOT NULL DEFAULT 0`);
    }
    if (!existing.has("hitCount")) {
      db.exec(`ALTER TABLE responseCache ADD COLUMN hitCount INTEGER NOT NULL DEFAULT 0`);
    }

    db.exec(`CREATE INDEX IF NOT EXISTS idx_responseCache_provider_model ON responseCache(provider, model)`);

    db.exec(`
      CREATE TABLE IF NOT EXISTS responseCacheTelemetry (
        hourKey TEXT PRIMARY KEY,
        hits INTEGER NOT NULL DEFAULT 0,
        l1Hits INTEGER NOT NULL DEFAULT 0,
        l2Hits INTEGER NOT NULL DEFAULT 0,
        misses INTEGER NOT NULL DEFAULT 0,
        bypasses INTEGER NOT NULL DEFAULT 0,
        singleflightJoined INTEGER NOT NULL DEFAULT 0,
        savedPromptTokens INTEGER NOT NULL DEFAULT 0,
        savedCompletionTokens INTEGER NOT NULL DEFAULT 0,
        savedCost REAL NOT NULL DEFAULT 0,
        updatedAt INTEGER NOT NULL
      )
    `);
  },
};

export default migration;
