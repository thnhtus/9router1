// ⚠️ AGENT/DEV: Bump this by +1 EVERY TIME you change the schema below
// (add/remove/alter a table, column, or index in TABLES). It drives the
// pre-change safety backup in migrate.js: when the stored version is lower,
// one lightweight DB backup is taken before applying schema changes. Forgetting
// to bump only skips that backup — it does NOT break the additive auto-sync.
export const SCHEMA_VERSION = 18;

export const PRAGMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA mmap_size = 30000000;
PRAGMA cache_size = -64000;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
`;

// Declarative current schema. Used by syncSchemaFromTables() to
// auto-add missing tables/columns/indexes after versioned migrations.
// For destructive changes (drop/rename/type-change), write a migration file.
export const TABLES = {
  _meta: {
    columns: {
      key: "TEXT PRIMARY KEY",
      value: "TEXT NOT NULL",
    },
  },
  settings: {
    columns: {
      id: "INTEGER PRIMARY KEY CHECK (id = 1)",
      data: "TEXT NOT NULL",
    },
  },
  providerConnections: {
    columns: {
      id: "TEXT PRIMARY KEY",
      provider: "TEXT NOT NULL",
      authType: "TEXT NOT NULL",
      name: "TEXT",
      email: "TEXT",
      priority: "INTEGER",
      isActive: "INTEGER DEFAULT 1",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_pc_provider ON providerConnections(provider)",
      "CREATE INDEX IF NOT EXISTS idx_pc_provider_active ON providerConnections(provider, isActive)",
      "CREATE INDEX IF NOT EXISTS idx_pc_priority ON providerConnections(provider, priority)",
    ],
  },
  providerNodes: {
    columns: {
      id: "TEXT PRIMARY KEY",
      type: "TEXT",
      name: "TEXT",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_pn_type ON providerNodes(type)"],
  },
  proxyPools: {
    columns: {
      id: "TEXT PRIMARY KEY",
      isActive: "INTEGER DEFAULT 1",
      testStatus: "TEXT",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_pp_active ON proxyPools(isActive)",
      "CREATE INDEX IF NOT EXISTS idx_pp_status ON proxyPools(testStatus)",
    ],
  },
  apiKeys: {
    columns: {
      id: "TEXT PRIMARY KEY",
      key: "TEXT UNIQUE NOT NULL",
      name: "TEXT",
      machineId: "TEXT",
      isActive: "INTEGER DEFAULT 1",
      createdAt: "TEXT NOT NULL",
      // Per-key access control. Additive columns, picked up by
      // syncSchemaFromTables() on boot; existing rows read as unrestricted (0).
      accessRestricted: "INTEGER DEFAULT 0",
      accessAllow: "TEXT",
      // Per-key rate limit + budget (FR-TO-001..FR-TO-004). All default to 0 =
      // unlimited; the sync schema picks these up additively on boot.
      limitRpm: "INTEGER DEFAULT 0",
      limitTokens: "INTEGER DEFAULT 0",
      limitCost: "REAL DEFAULT 0",
      limitPeriod: "TEXT DEFAULT 'daily'",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_ak_key ON apiKeys(key)"],
  },
  combos: {
    columns: {
      id: "TEXT PRIMARY KEY",
      name: "TEXT UNIQUE NOT NULL",
      kind: "TEXT",
      models: "TEXT NOT NULL",
      thinking: "TEXT",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_combo_name ON combos(name)"],
  },
  kv: {
    columns: {
      scope: "TEXT NOT NULL",
      key: "TEXT NOT NULL",
      value: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (scope, key)",
    indexes: ["CREATE INDEX IF NOT EXISTS idx_kv_scope ON kv(scope)"],
  },
  usageHistory: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      timestamp: "TEXT NOT NULL",
      provider: "TEXT",
      model: "TEXT",
      connectionId: "TEXT",
      combo: "TEXT",
      apiKey: "TEXT",
      endpoint: "TEXT",
      promptTokens: "INTEGER DEFAULT 0",
      completionTokens: "INTEGER DEFAULT 0",
      cost: "REAL DEFAULT 0",
      status: "TEXT",
      tokens: "TEXT",
      meta: "TEXT",
      traceId: "TEXT",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_uh_ts ON usageHistory(timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_uh_apikey ON usageHistory(apiKey, timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_uh_provider ON usageHistory(provider)",
      "CREATE INDEX IF NOT EXISTS idx_uh_model ON usageHistory(model)",
      "CREATE INDEX IF NOT EXISTS idx_uh_conn ON usageHistory(connectionId)",
      "CREATE INDEX IF NOT EXISTS idx_uh_combo ON usageHistory(combo)",
    ],
  },
  usageDaily: {
    columns: {
      dateKey: "TEXT PRIMARY KEY",
      data: "TEXT NOT NULL",
    },
  },
  requestDetails: {
    columns: {
      id: "TEXT PRIMARY KEY",
      timestamp: "TEXT NOT NULL",
      provider: "TEXT",
      model: "TEXT",
      connectionId: "TEXT",
      status: "TEXT",
      data: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_rd_ts ON requestDetails(timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_rd_provider ON requestDetails(provider)",
      "CREATE INDEX IF NOT EXISTS idx_rd_model ON requestDetails(model)",
      "CREATE INDEX IF NOT EXISTS idx_rd_conn ON requestDetails(connectionId)",
    ],
  },
  // Jev (System One) routing audit: one row per decision, capped at 1000 (src/lib/jevLogs.js).
  jevLogs: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      createdAt: "TEXT NOT NULL",
      comboName: "TEXT",
      routerModel: "TEXT",
      choice: "TEXT",
      confidence: "REAL",
      latencyMs: "INTEGER",
      status: "INTEGER",
      error: "TEXT",
      request: "TEXT",
      response: "TEXT",
    },
  },
  // Hourly Jev counters, kept forever (small) so stats survive the jevLogs cap and restarts.
  jevHourly: {
    columns: {
      hour: "TEXT NOT NULL", // ISO, truncated to the hour (UTC)
      comboName: "TEXT NOT NULL DEFAULT ''",
      total: "INTEGER NOT NULL DEFAULT 0",
      failed: "INTEGER NOT NULL DEFAULT 0",
      skipped: "INTEGER NOT NULL DEFAULT 0", // requests that bypassed Jev while the breaker was open
      latencySum: "INTEGER NOT NULL DEFAULT 0",
      latencyN: "INTEGER NOT NULL DEFAULT 0",
    },
    primaryKey: "PRIMARY KEY (hour, comboName)",
  },
  // Hourly skill auto-inject counters, kept forever (small rows) so the whole history
  // survives the jevLogs cap. skill = '' on the rollup row that carries request counts.
  // source = 'jev' (smart combo), 'llm' or 'embedding' (direct/non-smart picker).
  skillPickHourly: {
    columns: {
      hour: "TEXT NOT NULL", // ISO, truncated to the hour (UTC)
      source: "TEXT NOT NULL DEFAULT ''",
      skill: "TEXT NOT NULL DEFAULT ''",
      picks: "INTEGER NOT NULL DEFAULT 0", // times this skill was injected
      requests: "INTEGER NOT NULL DEFAULT 0", // pick attempts (rollup row only)
      withSkill: "INTEGER NOT NULL DEFAULT 0", // attempts that injected at least one skill
    },
    primaryKey: "PRIMARY KEY (hour, source, skill)",
  },
  // Hourly token-saver counters (Jev-gated lossy savers + RTK), kept forever (small rows).
  // level = 'L1'..'L4' when Jev classified the turn, '' when no signal (no smart combo).
  tokenSaverHourly: {
    columns: {
      hour: "TEXT NOT NULL", // ISO, truncated to the hour (UTC)
      level: "TEXT NOT NULL DEFAULT ''",
      total: "INTEGER NOT NULL DEFAULT 0", // requests with a Jev signal (or savers applied)
      lossyApplied: "INTEGER NOT NULL DEFAULT 0", // Headroom or Caveman actually ran
      lossyBlocked: "INTEGER NOT NULL DEFAULT 0", // lossy enabled in settings but gated off by Jev
      lossyOff: "INTEGER NOT NULL DEFAULT 0", // lossy savers disabled in settings
      rtkHits: "INTEGER NOT NULL DEFAULT 0",
      headroomSaved: "INTEGER NOT NULL DEFAULT 0", // tokens reported saved by Headroom
      caveman: "INTEGER NOT NULL DEFAULT 0",
      pxpipe: "INTEGER NOT NULL DEFAULT 0",
      custom: "INTEGER NOT NULL DEFAULT 0",
      ponytail: "INTEGER NOT NULL DEFAULT 0",
    },
    primaryKey: "PRIMARY KEY (hour, level)",
  },
  // Hourly per-instruction attribution for user-authored prompt instructions,
  // kept forever (small rows). One row per (hour, instructionId) with request count.
  promptInstructionHourly: {
    columns: {
      hour: "TEXT NOT NULL", // ISO, truncated to the hour (UTC)
      instructionId: "TEXT NOT NULL",
      total: "INTEGER NOT NULL DEFAULT 0", // requests that injected this instruction
    },
    primaryKey: "PRIMARY KEY (hour, instructionId)",
  },
  // Hourly MCP tool-call counters, counted from tool_use/tool_calls in model responses
  // (9router proxy sees model output, not Pi-side execution). Kept forever (small rows).
  // tool = '' on the rollup row that carries per-server call totals.
  mcpCallHourly: {
    columns: {
      hour: "TEXT NOT NULL", // ISO, truncated to the hour (UTC)
      server: "TEXT NOT NULL",
      tool: "TEXT NOT NULL DEFAULT ''",
      // which recorder counted it: "hub" (real forwarded calls) or "proxy"
      // (MCP tool calls the model asked for). Kept apart so nothing counts twice.
      source: "TEXT NOT NULL DEFAULT 'hub'",
      calls: "INTEGER NOT NULL DEFAULT 0",
    },
    primaryKey: "PRIMARY KEY (hour, server, tool, source)",
  },
  // PXPIPE compression events (was DATA_DIR/pxpipe/events.jsonl), capped in src/lib/pxpipe/events.js.
  pxpipeEvents: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      ts: "INTEGER NOT NULL", // epoch ms
      data: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_pxe_ts ON pxpipeEvents(ts)"],
  },
  jevBreakerEvents: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      at: "TEXT NOT NULL",
      kind: "TEXT NOT NULL", // 'open' | 'close'
      failStreak: "INTEGER NOT NULL DEFAULT 0",
      reason: "TEXT",
      until: "TEXT", // open only: when the pause ends
    },
  },
  // Universal Agent Memory (LangGraph-backed). Owner scoping supports multi-agent/multi-project sharing.
  agentMemories: {
    columns: {
      id: "TEXT PRIMARY KEY",
      ownerType: "TEXT NOT NULL", // 'user' | 'agent' | 'team' | 'project'
      ownerId: "TEXT NOT NULL",
      type: "TEXT NOT NULL", // 'episodic' | 'semantic' | 'procedural' | 'preference' | 'working'
      content: "TEXT NOT NULL",
      metadata: "TEXT", // JSON
      embedding: "TEXT", // JSON array
      confidence: "REAL DEFAULT 1.0",
      importance: "REAL DEFAULT 0.5",
      version: "INTEGER DEFAULT 1",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
      lastAccessedAt: "TEXT",
      expiresAt: "TEXT",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_am_owner ON agentMemories(ownerType, ownerId)",
      "CREATE INDEX IF NOT EXISTS idx_am_type ON agentMemories(type)",
      "CREATE INDEX IF NOT EXISTS idx_am_created ON agentMemories(createdAt DESC)",
    ],
  },
  memoryRelations: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      sourceId: "TEXT NOT NULL",
      targetId: "TEXT NOT NULL",
      relationType: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_mr_source ON memoryRelations(sourceId)",
      "CREATE INDEX IF NOT EXISTS idx_mr_target ON memoryRelations(targetId)",
    ],
  },
  memoryEvents: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      sessionId: "TEXT",
      agent: "TEXT",
      kind: "TEXT NOT NULL", // 'capture' | 'extract' | 'consolidate' | 'retrieve'
      payload: "TEXT NOT NULL",
      ts: "INTEGER NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_me_ts ON memoryEvents(ts DESC)"],
  },
  modelAgentRuns: {
    columns: {
      id: "TEXT PRIMARY KEY",
      model: "TEXT NOT NULL",
      prompt: "TEXT NOT NULL",
      status: "TEXT NOT NULL", // queued | running | succeeded | failed | interrupted
      output: "TEXT",
      tokensTotal: "INTEGER DEFAULT 0",
      requests: "TEXT NOT NULL DEFAULT '[]'",
      error: "TEXT",
      source: "TEXT NOT NULL DEFAULT 'agent'", // agent | chat
      routeModel: "TEXT",
      endpoint: "TEXT",
      delegationStatus: "TEXT", // clean | flagged | disabled
      delegationSummary: "TEXT", // JSON
      riskMeta: "TEXT", // JSON
      startedAt: "TEXT",
      endedAt: "TEXT",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_mar_model_status ON modelAgentRuns(model, status)",
      "CREATE INDEX IF NOT EXISTS idx_mar_created ON modelAgentRuns(createdAt DESC)",
    ],
  },
  agentRuns: {
    columns: {
      id: "TEXT PRIMARY KEY",
      provider: "TEXT NOT NULL",
      status: "TEXT NOT NULL", // queued | running | succeeded | failed | timeout | stopped | interrupted
      prompt: "TEXT NOT NULL",
      cwd: "TEXT",
      pid: "INTEGER",
      exitCode: "INTEGER",
      error: "TEXT",
      logTail: "TEXT", // capped ring buffer (last ~32KB)
      startedAt: "TEXT",
      endedAt: "TEXT",
      delegationContract: "TEXT",
      delegationLevel: "TEXT NOT NULL DEFAULT 'full'",
      workspaceBaseline: "TEXT",
      diffSummary: "TEXT",
      sessionRef: "TEXT",
      parentRunId: "TEXT",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_ar_status ON agentRuns(status)",
      "CREATE INDEX IF NOT EXISTS idx_ar_created ON agentRuns(createdAt DESC)",
    ],
  },
  agentRunInterventions: {
    columns: {
      id: "TEXT PRIMARY KEY",
      runId: "TEXT NOT NULL",
      triggerType: "TEXT NOT NULL", // operator-soft-interrupt | auto-violation | loop-warning | hard-stop
      degraded: "INTEGER NOT NULL DEFAULT 0",
      reason: "TEXT",
      stateReport: "TEXT",
      affectedPaths: "TEXT NOT NULL DEFAULT '[]'",
      sessionRef: "TEXT",
      createdAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_ari_run ON agentRunInterventions(runId, createdAt DESC)",
    ],
  },
  delegationAlerts: {
    columns: {
      id: "TEXT PRIMARY KEY",
      sessionKey: "TEXT NOT NULL",
      rig: "TEXT",
      seat: "TEXT",
      alertType: "TEXT NOT NULL", // error-loop | scope-drift | mcp-policy-denied
      severity: "TEXT NOT NULL DEFAULT 'warning'", // warning | high
      signature: "TEXT NOT NULL",
      consecutiveCount: "INTEGER NOT NULL DEFAULT 1",
      affectedTargets: "TEXT NOT NULL DEFAULT '[]'",
      profileSlug: "TEXT",
      toolName: "TEXT",
      summary: "TEXT",
      acknowledged: "INTEGER NOT NULL DEFAULT 0",
      modelAgentRunId: "TEXT",
      createdAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_da_created ON delegationAlerts(createdAt DESC)",
      "CREATE INDEX IF NOT EXISTS idx_da_ack ON delegationAlerts(acknowledged, createdAt DESC)",
      "CREATE INDEX IF NOT EXISTS idx_da_run ON delegationAlerts(modelAgentRunId, createdAt DESC)",
    ],
  },
  agentAutomations: {
    columns: {
      id: "TEXT PRIMARY KEY",
      name: "TEXT NOT NULL",
      triggerType: "TEXT NOT NULL", // webhook | combo-fail | task-done
      agent: "TEXT NOT NULL", // from AGENT_RUNNERS allowlist
      prompt: "TEXT NOT NULL", // may use {combo}, {model}, {err}, {taskId} placeholders
      cwd: "TEXT",
      enabled: "INTEGER NOT NULL DEFAULT 1",
      cooldownSeconds: "INTEGER NOT NULL DEFAULT 300",
      lastFiredAt: "TEXT",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_aa_trigger ON agentAutomations(triggerType, enabled DESC)",
      "CREATE INDEX IF NOT EXISTS idx_aa_name ON agentAutomations(name)",
    ],
  },
  agentWorkflows: {
    columns: {
      id: "TEXT PRIMARY KEY",
      name: "TEXT NOT NULL",
      description: "TEXT",
      triggerType: "TEXT NOT NULL DEFAULT 'manual'", // manual | webhook | combo-fail | task-done | delegation-alert | chat-message | schedule
      chatFilter: "TEXT",
      autoSelect: "INTEGER NOT NULL DEFAULT 0",
      scheduleCron: "TEXT",
      scheduleTimezone: "TEXT NOT NULL DEFAULT 'server-local'",
      enabled: "INTEGER NOT NULL DEFAULT 1",
      cooldownSeconds: "INTEGER NOT NULL DEFAULT 60",
      maxStepTimeoutMs: "INTEGER NOT NULL DEFAULT 120000",
      maxRunTimeoutMs: "INTEGER NOT NULL DEFAULT 300000",
      maxRetries: "INTEGER NOT NULL DEFAULT 2",
      concurrencyPolicy: "TEXT NOT NULL DEFAULT 'skip-when-active'",
      stepsJson: "TEXT NOT NULL",
      lastFiredAt: "TEXT",
      lastRunStatus: "TEXT",
      nextRunAt: "TEXT",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_aw_trigger ON agentWorkflows(triggerType, enabled DESC)",
      "CREATE INDEX IF NOT EXISTS idx_aw_created ON agentWorkflows(createdAt DESC)",
    ],
  },
  agentWorkflowRuns: {
    columns: {
      id: "TEXT PRIMARY KEY",
      workflowId: "TEXT NOT NULL",
      workflowName: "TEXT NOT NULL",
      triggerType: "TEXT NOT NULL DEFAULT 'manual'",
      triggerEventId: "TEXT",
      status: "TEXT NOT NULL", // queued | running | succeeded | failed | stopped | timed_out | interrupted | skipped
      skipReason: "TEXT",
      currentStepIndex: "INTEGER NOT NULL DEFAULT 0",
      attemptCount: "INTEGER NOT NULL DEFAULT 0",
      inputJson: "TEXT",
      stepResultsJson: "TEXT NOT NULL DEFAULT '[]'",
      error: "TEXT",
      startedAt: "TEXT",
      endedAt: "TEXT",
      createdAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_awr_workflow ON agentWorkflowRuns(workflowId, createdAt DESC)",
      "CREATE INDEX IF NOT EXISTS idx_awr_status ON agentWorkflowRuns(status)",
      "CREATE INDEX IF NOT EXISTS idx_awr_created ON agentWorkflowRuns(createdAt DESC)",
      "CREATE INDEX IF NOT EXISTS idx_awr_trigger_created ON agentWorkflowRuns(triggerType, createdAt DESC)",
    ],
  },
  agentWorkflowTriggerEvents: {
    columns: {
      id: "TEXT PRIMARY KEY",
      workflowId: "TEXT",
      workflowName: "TEXT",
      triggerType: "TEXT NOT NULL",
      outcome: "TEXT NOT NULL",
      reason: "TEXT NOT NULL",
      runId: "TEXT",
      inputSummary: "TEXT",
      metaJson: "TEXT NOT NULL DEFAULT '{}'",
      createdAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_awte_created ON agentWorkflowTriggerEvents(createdAt DESC)",
      "CREATE INDEX IF NOT EXISTS idx_awte_workflow ON agentWorkflowTriggerEvents(workflowId, createdAt DESC)",
      "CREATE INDEX IF NOT EXISTS idx_awte_trigger ON agentWorkflowTriggerEvents(triggerType, createdAt DESC)",
      "CREATE INDEX IF NOT EXISTS idx_awte_outcome ON agentWorkflowTriggerEvents(outcome, createdAt DESC)",
    ],
  },
  mcpServers: {
    columns: {
      id: "TEXT PRIMARY KEY",
      slug: "TEXT UNIQUE NOT NULL",
      name: "TEXT NOT NULL",
      transport: "TEXT NOT NULL", // stdio | http | sse | builtin
      enabled: "INTEGER NOT NULL DEFAULT 1",
      config: "TEXT NOT NULL DEFAULT '{}'",
      secretsEncrypted: "TEXT",
      toolFilter: "TEXT NOT NULL DEFAULT '{}'",
      options: "TEXT NOT NULL DEFAULT '{}'",
      cachedTools: "TEXT NOT NULL DEFAULT '[]'",
      lastError: "TEXT",
      lastConnectedAt: "TEXT",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_mcps_enabled ON mcpServers(enabled)",
      "CREATE INDEX IF NOT EXISTS idx_mcps_transport ON mcpServers(transport)",
    ],
  },
  mcpProfiles: {
    columns: {
      id: "TEXT PRIMARY KEY",
      slug: "TEXT UNIQUE NOT NULL",
      name: "TEXT NOT NULL",
      description: "TEXT",
      serverRules: "TEXT NOT NULL DEFAULT '[]'",
      codeMode: "TEXT NOT NULL DEFAULT '{}'",
      scopePolicy: "TEXT NOT NULL DEFAULT '{}'",
      isDefault: "INTEGER NOT NULL DEFAULT 0",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_mcpp_default ON mcpProfiles(isDefault)",
    ],
  },
  codeModeRuns: {
    columns: {
      id: "TEXT PRIMARY KEY",
      profileSlug: "TEXT NOT NULL",
      clientName: "TEXT",
      codeHash: "TEXT",
      codePreview: "TEXT",
      codeFull: "TEXT",
      calls: "INTEGER NOT NULL DEFAULT 0",
      durationMs: "INTEGER NOT NULL DEFAULT 0",
      status: "TEXT NOT NULL",
      errorCode: "TEXT",
      error: "TEXT",
      outputChars: "INTEGER NOT NULL DEFAULT 0",
      truncated: "INTEGER NOT NULL DEFAULT 0",
      createdAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_cmr_created ON codeModeRuns(createdAt DESC)",
      "CREATE INDEX IF NOT EXISTS idx_cmr_profile ON codeModeRuns(profileSlug, createdAt DESC)",
    ],
  },
  mcpOAuthTokens: {
    columns: {
      serverId: "TEXT PRIMARY KEY",
      credentialsEncrypted: "TEXT",
      status: "TEXT NOT NULL DEFAULT 'unauthenticated'",
      issuer: "TEXT",
      scope: "TEXT",
      expiresAt: "TEXT",
      lastRefreshedAt: "TEXT",
      lastError: "TEXT",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_moauth_status ON mcpOAuthTokens(status)",
    ],
  },
  mcpOAuthStates: {
    columns: {
      state: "TEXT PRIMARY KEY",
      serverId: "TEXT NOT NULL",
      codeVerifierEncrypted: "TEXT NOT NULL",
      redirectUri: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      expiresAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_moauth_state_exp ON mcpOAuthStates(expiresAt)",
    ],
  },
  skillsHub: {
    columns: {
      id: "TEXT PRIMARY KEY",
      slug: "TEXT UNIQUE NOT NULL",
      name: "TEXT NOT NULL",
      description: "TEXT NOT NULL DEFAULT ''",
      category: "TEXT NOT NULL DEFAULT 'Other'",
      sourceType: "TEXT NOT NULL DEFAULT 'local'", // local | github | url | builtin | ai
      sourceRef: "TEXT",
      enabled: "INTEGER NOT NULL DEFAULT 1",
      tags: "TEXT NOT NULL DEFAULT '[]'",
      autoScore: "INTEGER NOT NULL DEFAULT 0",
      autoGrade: "TEXT NOT NULL DEFAULT 'C'",
      userRating: "INTEGER",
      signals: "TEXT NOT NULL DEFAULT '[]'",
      resources: "TEXT NOT NULL DEFAULT '[]'",
      contentHash: "TEXT",
      charCount: "INTEGER NOT NULL DEFAULT 0",
      lastCheckedAt: "TEXT",
      updateStatus: "TEXT NOT NULL DEFAULT 'unknown'", // unknown | current | outdated | unreachable | modified
      installedAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_sh_enabled ON skillsHub(enabled)",
      "CREATE INDEX IF NOT EXISTS idx_sh_category ON skillsHub(category)",
    ],
  },
  skillVersions: {
    // Snapshot history per skill for update diff/rollback. Full content is not
    // stored here: backupDir points at a copy under <DATA_DIR>/skill-backups/.
    columns: {
      id: "TEXT PRIMARY KEY",
      skillId: "TEXT NOT NULL",
      slug: "TEXT NOT NULL",
      reason: "TEXT NOT NULL", // install | update | rollback | manual-edit | merge
      sourceRef: "TEXT",
      contentHash: "TEXT NOT NULL",
      files: "TEXT NOT NULL DEFAULT '[]'", // [{ path, sha, bytes }]
      backupDir: "TEXT",
      createdAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_sv_skill ON skillVersions(skillId, createdAt)",
    ],
  },
  skillProfiles: {
    columns: {
      id: "TEXT PRIMARY KEY",
      slug: "TEXT UNIQUE NOT NULL",
      name: "TEXT NOT NULL",
      description: "TEXT",
      skillRules: "TEXT NOT NULL DEFAULT '[]'", // [{ skillId, enabled }]
      isDefault: "INTEGER NOT NULL DEFAULT 0",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_sp_default ON skillProfiles(isDefault)",
    ],
  },
  chatSessions: {
    columns: {
      id: "TEXT PRIMARY KEY",
      title: "TEXT NOT NULL DEFAULT 'New Chat'",
      providerId: "TEXT",
      modelId: "TEXT",
      messages: "TEXT NOT NULL DEFAULT '[]'",
      draft: "TEXT DEFAULT ''",
      isActive: "INTEGER NOT NULL DEFAULT 0",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_cs_updated ON chatSessions(updatedAt DESC)"],
  },
  comboTraces: {
    columns: {
      id: "TEXT PRIMARY KEY",
      combo: "TEXT NOT NULL",
      strategy: "TEXT NOT NULL",
      status: "TEXT NOT NULL",
      cost: "REAL DEFAULT 0",
      attempts: "TEXT NOT NULL DEFAULT '[]'",
      startedAt: "INTEGER NOT NULL",
      endedAt: "INTEGER",
      level: "TEXT",
      levelSource: "TEXT",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_ct_started ON comboTraces(startedAt DESC)"],
  },
  storage_outbox: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      entity: "TEXT NOT NULL",
      op: "TEXT NOT NULL",
      row_key: "TEXT NOT NULL DEFAULT ''",
      payload: "TEXT NOT NULL",
      attempts: "INTEGER NOT NULL DEFAULT 0",
      next_retry_at: "TEXT NOT NULL",
      last_error: "TEXT",
      created_at: "TEXT NOT NULL",
      updated_at: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_storage_outbox_key ON storage_outbox(entity, op, row_key)",
      "CREATE INDEX IF NOT EXISTS idx_storage_outbox_due ON storage_outbox(next_retry_at)",
    ],
  },
  storage_archives: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      bucket: "TEXT NOT NULL",
      object_path: "TEXT NOT NULL UNIQUE",
      entity: "TEXT NOT NULL",
      row_count: "INTEGER NOT NULL DEFAULT 0",
      min_ts: "TEXT",
      max_ts: "TEXT",
      raw_bytes: "INTEGER NOT NULL DEFAULT 0",
      gz_bytes: "INTEGER NOT NULL DEFAULT 0",
      sha256: "TEXT NOT NULL",
      encrypted: "INTEGER NOT NULL DEFAULT 0",
      redacted: "INTEGER NOT NULL DEFAULT 0",
      local_pruned: "INTEGER NOT NULL DEFAULT 0",
      created_at: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_storage_archives_entity_ts ON storage_archives(entity, max_ts DESC)",
    ],
  },
};
export function buildCreateTableSql(name, def) {
  const cols = Object.entries(def.columns).map(([k, v]) => `${k} ${v}`);
  if (def.primaryKey) cols.push(def.primaryKey);
  return `CREATE TABLE IF NOT EXISTS ${name} (${cols.join(", ")})`;
}
