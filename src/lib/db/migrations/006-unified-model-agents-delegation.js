function hasColumn(db, table, col) {
  try {
    const rows = db.all(`PRAGMA table_info(${table})`);
    return Array.isArray(rows) && rows.some((r) => r?.name === col);
  } catch {
    return false;
  }
}

function addColumnIfMissing(db, table, col, ddl) {
  if (!hasColumn(db, table, col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
  }
}

const migration = {
  version: 6,
  name: "unified-model-agents-delegation",
  up(db) {
    // Legacy baseline-v1 databases predate the unified model-agent runs table, and no
    // earlier migration CREATEs it (the canonical DDL lives in schema.js). PRAGMA on a
    // missing table yields no columns, so the ALTERs below would throw "no such table:
    // modelAgentRuns". Provision the current table idempotently first: on fresh DBs the
    // CREATE/INDEX are no-ops and the delegation ALTERs skip (columns exist); for an
    // older modelAgentRuns table the CREATE is skipped and only missing columns are added.
    db.exec(`
      CREATE TABLE IF NOT EXISTS modelAgentRuns (
        id TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        prompt TEXT NOT NULL,
        status TEXT NOT NULL,
        output TEXT,
        tokensTotal INTEGER DEFAULT 0,
        requests TEXT NOT NULL DEFAULT '[]',
        error TEXT,
        source TEXT NOT NULL DEFAULT 'agent',
        routeModel TEXT,
        endpoint TEXT,
        delegationStatus TEXT,
        delegationSummary TEXT,
        riskMeta TEXT,
        startedAt TEXT,
        endedAt TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mar_model_status ON modelAgentRuns(model, status);
      CREATE INDEX IF NOT EXISTS idx_mar_created ON modelAgentRuns(createdAt DESC);
    `);

    addColumnIfMissing(db, "modelAgentRuns", "delegationStatus", "TEXT");
    addColumnIfMissing(db, "modelAgentRuns", "delegationSummary", "TEXT");
    addColumnIfMissing(db, "modelAgentRuns", "riskMeta", "TEXT");

    addColumnIfMissing(db, "delegationAlerts", "modelAgentRunId", "TEXT");
    db.exec(`CREATE INDEX IF NOT EXISTS idx_da_run ON delegationAlerts(modelAgentRunId, createdAt DESC)`);
  },
};

export default migration;
