// Migration 016: record the request's task difficulty on each combo trace.
//
// Operators need latency per difficulty (L1 trivia … L4 architecture/migration),
// so the level and its classifier provenance are stored as first-class columns
// instead of buried in the attempts JSON. Existing rows keep NULL and the
// dashboard renders them as "—".
const migration = {
  version: 16,
  name: "combo-trace-level",
  up(db) {
    const cols = db.all("PRAGMA table_info(comboTraces)");
    if (!cols?.length) return; // table created later by syncSchemaFromTables
    const names = new Set(cols.map((c) => c?.name));

    const add = (name, ddl) => {
      if (names.has(name)) return;
      try {
        db.exec(`ALTER TABLE comboTraces ADD COLUMN ${name} ${ddl}`);
      } catch {
        // duplicate column / unsupported driver: schema sync covers fresh DBs.
      }
    };

    add("level", "TEXT");
    add("levelSource", "TEXT");
  },
};

export default migration;
