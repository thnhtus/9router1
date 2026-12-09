const migration = {
  version: 9,
  name: "semantic-cache-safety",
  up(db) {
    const cols = db.all(`PRAGMA table_info(responseCache)`);
    const existing = new Set((cols || []).map((c) => c?.name));

    if (!existing.has("systemHash")) {
      db.exec(`ALTER TABLE responseCache ADD COLUMN systemHash TEXT DEFAULT NULL`);
    }
  },
};

export default migration;
