// Migration 014: tag every mcpCallHourly row with its recorder (`source`).
//
// Both recorders used to share one key, so a Hub call and the model-output
// estimate of the same call could be double counted. The table is rebuilt with
// `source` in the primary key; pre-existing rows were written by both paths, so
// they are kept under "hub" (the dashboard's total) rather than guessed apart.
const migration = {
  version: 14,
  name: "mcp-call-hourly-source",
  up(db) {
    const cols = db.all("PRAGMA table_info(mcpCallHourly)");
    if (!cols?.length) return; // table created later by syncSchemaFromTables
    const names = new Set(cols.map((c) => c?.name));
    if (names.has("source")) return;

    db.exec(`
      CREATE TABLE mcpCallHourly_new (
        hour TEXT NOT NULL,
        server TEXT NOT NULL,
        tool TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'hub',
        calls INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (hour, server, tool, source)
      );
      INSERT INTO mcpCallHourly_new(hour, server, tool, source, calls)
        SELECT hour, server, tool, 'hub', calls FROM mcpCallHourly;
      DROP TABLE mcpCallHourly;
      ALTER TABLE mcpCallHourly_new RENAME TO mcpCallHourly;
    `);
  },
};

export default migration;
