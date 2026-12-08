const migration = {
  version: 8,
  name: "response-cache-v4",
  up(db) {
    const cols = db.all(`PRAGMA table_info(responseCache)`);
    const existing = new Set((cols || []).map((c) => c?.name));

    if (!existing.has("embedding")) {
      db.exec(`ALTER TABLE responseCache ADD COLUMN embedding TEXT DEFAULT NULL`);
    }
    if (!existing.has("promptText")) {
      db.exec(`ALTER TABLE responseCache ADD COLUMN promptText TEXT DEFAULT NULL`);
    }
  },
};

export default migration;
