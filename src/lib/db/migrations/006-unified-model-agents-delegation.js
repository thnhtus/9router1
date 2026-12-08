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
    addColumnIfMissing(db, "modelAgentRuns", "delegationStatus", "TEXT");
    addColumnIfMissing(db, "modelAgentRuns", "delegationSummary", "TEXT");
    addColumnIfMissing(db, "modelAgentRuns", "riskMeta", "TEXT");

    addColumnIfMissing(db, "delegationAlerts", "modelAgentRunId", "TEXT");
    db.exec(`CREATE INDEX IF NOT EXISTS idx_da_run ON delegationAlerts(modelAgentRunId, createdAt DESC)`);
  },
};

export default migration;
