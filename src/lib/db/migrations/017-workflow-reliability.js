const migration = {
  version: 17,
  name: "workflow-reliability",
  up(db) {
    const wfCols = db.all("PRAGMA table_info(agentWorkflows)") || [];
    const wfNames = new Set(wfCols.map((c) => c?.name).filter(Boolean));
    const addWf = (name, ddl) => {
      if (wfNames.has(name)) return;
      try { db.exec(`ALTER TABLE agentWorkflows ADD COLUMN ${name} ${ddl}`); } catch { /* duplicate/driver */ }
    };
    addWf("scheduleCron", "TEXT");
    addWf("scheduleTimezone", "TEXT NOT NULL DEFAULT 'server-local'");
    addWf("maxStepTimeoutMs", "INTEGER NOT NULL DEFAULT 120000");
    addWf("maxRunTimeoutMs", "INTEGER NOT NULL DEFAULT 300000");
    addWf("maxRetries", "INTEGER NOT NULL DEFAULT 2");
    addWf("concurrencyPolicy", "TEXT NOT NULL DEFAULT 'skip-when-active'");
    addWf("lastRunStatus", "TEXT");
    addWf("nextRunAt", "TEXT");

    const runCols = db.all("PRAGMA table_info(agentWorkflowRuns)") || [];
    const runNames = new Set(runCols.map((c) => c?.name).filter(Boolean));
    const addRun = (name, ddl) => {
      if (runNames.has(name)) return;
      try { db.exec(`ALTER TABLE agentWorkflowRuns ADD COLUMN ${name} ${ddl}`); } catch { /* duplicate/driver */ }
    };
    addRun("triggerEventId", "TEXT");
    addRun("skipReason", "TEXT");
    addRun("attemptCount", "INTEGER NOT NULL DEFAULT 0");

    db.exec(`
      CREATE TABLE IF NOT EXISTS agentWorkflowTriggerEvents (
        id TEXT PRIMARY KEY,
        workflowId TEXT,
        workflowName TEXT,
        triggerType TEXT NOT NULL,
        outcome TEXT NOT NULL,
        reason TEXT NOT NULL,
        runId TEXT,
        inputSummary TEXT,
        metaJson TEXT NOT NULL DEFAULT '{}',
        createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_awte_created ON agentWorkflowTriggerEvents(createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_awte_workflow ON agentWorkflowTriggerEvents(workflowId, createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_awte_trigger ON agentWorkflowTriggerEvents(triggerType, createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_awte_outcome ON agentWorkflowTriggerEvents(outcome, createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_awr_trigger_created ON agentWorkflowRuns(triggerType, createdAt DESC);
    `);
  },
};

export default migration;
