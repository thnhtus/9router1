// Logical off-load entities → backend physical table names + fallback/retention policy.
export const FALLBACK = {
  DURABLE: "durable_sqlite_outbox",
  QUEUE: "bounded_memory_queue",
};

export const TIER = {
  POSTGRES_TIER1: "postgres_tier1",
  SQLITE_LOCAL: "sqlite_local",
};

const def = (supabase, legacy, fallback, retention = null, tier = TIER.POSTGRES_TIER1) => ({
  supabase, legacy, fallback, retention, tier,
});

// Entities kept on local SQLite by default to stay within Supabase Free 500MB limit.
// Opt in to remote offload only via STORAGE_OFFLOAD_HEAVY=true (e.g., Supabase Pro).
export const ENTITIES = {
  requestDetails: def("request_details", "requestDetails", FALLBACK.QUEUE, "observabilityMaxRecords", TIER.SQLITE_LOCAL),
  modelAgentRuns: def("model_agent_runs", "modelAgentRuns", FALLBACK.QUEUE, "30d:completed", TIER.SQLITE_LOCAL),
  comboTraces: def("combo_traces", "comboTraces", FALLBACK.QUEUE, "100:latest", TIER.POSTGRES_TIER1),
  usageHistory: def("usage_history", "usageHistory", FALLBACK.DURABLE, "90d", TIER.SQLITE_LOCAL),
  usageDaily: def("usage_daily", "usageDaily", FALLBACK.DURABLE, "forever", TIER.POSTGRES_TIER1),
  lifetimeCounter: def("app_meta", "appMeta", FALLBACK.DURABLE, "forever", TIER.POSTGRES_TIER1),
  tokenSaverHourly: def("token_saver_hourly", "tokenSaverHourly", FALLBACK.DURABLE, "forever", TIER.POSTGRES_TIER1),
  promptInstructionHourly: def("prompt_instruction_hourly", "promptInstructionHourly", FALLBACK.DURABLE, "forever", TIER.POSTGRES_TIER1),
  skillPickHourly: def("skill_pick_hourly", "skillPickHourly", FALLBACK.DURABLE, "forever", TIER.POSTGRES_TIER1),
  mcpCallHourly: def("mcp_call_hourly", "mcpCallHourly", FALLBACK.DURABLE, "forever", TIER.POSTGRES_TIER1),
  jevHourly: def("jev_hourly", "jevHourly", FALLBACK.DURABLE, "forever", TIER.POSTGRES_TIER1),
  jevBreakerEvents: def("jev_breaker_events", "jevBreakerEvents", FALLBACK.DURABLE, "forever", TIER.POSTGRES_TIER1),
  agentWorkflowTriggerEvents: def("agent_workflow_trigger_events", "agentWorkflowTriggerEvents", FALLBACK.DURABLE, "14d", TIER.POSTGRES_TIER1),
  agentWorkflowRuns: def("agent_workflow_runs", "agentWorkflowRuns", FALLBACK.DURABLE, "14d/500", TIER.POSTGRES_TIER1),
  agentRuns: def("agent_runs", "agentRuns", FALLBACK.DURABLE, "existing", TIER.POSTGRES_TIER1),
  agentRunInterventions: def("agent_run_interventions", "agentRunInterventions", FALLBACK.DURABLE, "existing", TIER.POSTGRES_TIER1),
  delegationAlerts: def("delegation_alerts", "delegationAlerts", FALLBACK.DURABLE, "14d", TIER.POSTGRES_TIER1),
  jevLogs: def("jev_logs", "jevLogs", FALLBACK.QUEUE, "30d", TIER.SQLITE_LOCAL),
};

// Aliases used by legacy storageBackend consumers.
export const ENTITY_ALIASES = {
  usage: "usageHistory",
  mcpCalls: "mcpCallHourly",
  agentMemories: "agentMemories",
};

export function entityConfig(name) {
  return ENTITIES[name] || null;
}

export const RETENTION = {
  modelAgentRuns: { completedDays: 30 },
  comboTraces: { maxRows: 100 },
  usageHistory: { days: 90 },
  workflowTriggerEvents: { days: 14 },
  jevLogs: { days: 30 },
  thoughtSignatures: { ttlDays: 7, maxRows: 10000 },
  requestDetailsFallbackMax: 200,
};

export function retentionDaysFromEnv(envName, fallbackDays) {
  const n = Number(process.env[envName]);
  return Number.isFinite(n) && n > 0 ? n : fallbackDays;
}
