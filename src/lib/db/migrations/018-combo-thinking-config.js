// Migration 018: per-member thinking config on combos.
//
// Stores a JSON object mapping member model string → thinking level (e.g. "high",
// "low", "auto", or null). Existing rows keep NULL and all members inherit the
// request-level thinking setting.
const migration = {
  version: 18,
  name: "combo-thinking-config",
  up(db) {
    const cols = db.all("PRAGMA table_info(combos)");
    if (!cols?.length) return; // table created later by syncSchemaFromTables
    const names = new Set(cols.map((c) => c?.name));
    if (!names.has("thinking")) {
      try {
        db.exec("ALTER TABLE combos ADD COLUMN thinking TEXT");
      } catch {
        // duplicate column / unsupported driver: schema sync covers fresh DBs.
      }
    }
  },
};

export default migration;
