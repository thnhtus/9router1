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
  version: 5,
  name: "bounded-delegation",
  up(db) {
    addColumnIfMissing(db, "agentRuns", "delegationContract", "TEXT");
    addColumnIfMissing(db, "agentRuns", "delegationLevel", "TEXT NOT NULL DEFAULT 'full'");
    addColumnIfMissing(db, "agentRuns", "workspaceBaseline", "TEXT");
    addColumnIfMissing(db, "agentRuns", "diffSummary", "TEXT");
    addColumnIfMissing(db, "agentRuns", "sessionRef", "TEXT");
    addColumnIfMissing(db, "agentRuns", "parentRunId", "TEXT");

    addColumnIfMissing(db, "mcpProfiles", "scopePolicy", "TEXT NOT NULL DEFAULT '{}'");

    db.exec(`
      CREATE TABLE IF NOT EXISTS agentRunInterventions (
        id TEXT PRIMARY KEY,
        runId TEXT NOT NULL,
        triggerType TEXT NOT NULL,
        degraded INTEGER NOT NULL DEFAULT 0,
        reason TEXT,
        stateReport TEXT,
        affectedPaths TEXT NOT NULL DEFAULT '[]',
        sessionRef TEXT,
        createdAt TEXT NOT NULL
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_ari_run ON agentRunInterventions(runId, createdAt DESC)`);

    db.exec(`
      CREATE TABLE IF NOT EXISTS delegationAlerts (
        id TEXT PRIMARY KEY,
        sessionKey TEXT NOT NULL,
        rig TEXT,
        seat TEXT,
        alertType TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'warning',
        signature TEXT NOT NULL,
        consecutiveCount INTEGER NOT NULL DEFAULT 1,
        affectedTargets TEXT NOT NULL DEFAULT '[]',
        profileSlug TEXT,
        toolName TEXT,
        summary TEXT,
        acknowledged INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_da_created ON delegationAlerts(createdAt DESC)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_da_ack ON delegationAlerts(acknowledged, createdAt DESC)`);
  },
};

export default migration;
