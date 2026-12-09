const migration = {
  version: 10,
  name: "agent-workflows",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agentWorkflows (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        triggerType TEXT NOT NULL DEFAULT 'manual',
        enabled INTEGER NOT NULL DEFAULT 1,
        cooldownSeconds INTEGER NOT NULL DEFAULT 60,
        stepsJson TEXT NOT NULL,
        lastFiredAt TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_aw_trigger ON agentWorkflows(triggerType, enabled DESC);
      CREATE INDEX IF NOT EXISTS idx_aw_created ON agentWorkflows(createdAt DESC);

      CREATE TABLE IF NOT EXISTS agentWorkflowRuns (
        id TEXT PRIMARY KEY,
        workflowId TEXT NOT NULL,
        workflowName TEXT NOT NULL,
        triggerType TEXT NOT NULL DEFAULT 'manual',
        status TEXT NOT NULL,
        currentStepIndex INTEGER NOT NULL DEFAULT 0,
        inputJson TEXT,
        stepResultsJson TEXT NOT NULL DEFAULT '[]',
        error TEXT,
        startedAt TEXT,
        endedAt TEXT,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_awr_workflow ON agentWorkflowRuns(workflowId, createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_awr_status ON agentWorkflowRuns(status);
      CREATE INDEX IF NOT EXISTS idx_awr_created ON agentWorkflowRuns(createdAt DESC);
    `);
  },
};

export default migration;
