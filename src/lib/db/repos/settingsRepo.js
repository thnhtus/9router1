import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

const DEFAULT_MITM_ROUTER_BASE = "http://localhost:20128";
const DEFAULT_HEADROOM_URL = process.env.HEADROOM_URL || "http://localhost:8787";

const DEFAULT_SETTINGS = {
  cloudEnabled: false,
  tunnelEnabled: false,
  tunnelUrl: "",
  tunnelProvider: "cloudflare",
  tailscaleEnabled: false,
  tailscaleUrl: "",
  stickyRoundRobinLimit: 3,
  providerStrategies: {},
  quotaVisibility: {},
  comboStrategy: "fallback",
  comboStickyRoundRobinLimit: 1,
  comboFailoverFastFailMs: 8000,
  comboFailoverSkipBenched: true,
  comboFailoverDeadThreshold: 3,
  comboFailoverHedgeDelayMs: 1500,
  comboFailoverMaxInFlight: 2,
  comboFailoverProbeThreshold: 20,
  comboFailoverProbeMaxParallel: 4,
  comboStrategies: {},
  capacityAdapter: {
    vision: { enabled: true, roundRobin: false, models: [] },
    pdf: { enabled: false, roundRobin: false, models: [] },
    audioInput: { enabled: true, roundRobin: false, models: [] },
    videoInput: { enabled: false, roundRobin: false, models: [] },
  },
  // Extra candidates Jev may route to for smart combos (cost optimization).
  smartAutoPool: { enabled: false, models: [] },
  // Spec 037: model grouping / fallback behavior.
  modelGrouping: {
    enabled: true,
    fallbackStrategy: "same-group-then-similar",
    contextBuckets: [128000, 200000, 800000],
    capabilityWeights: { vision: 20, reasoning: 15, tools: 15, search: 5 },
    maxGroupsPerCombo: 10,
  },
  requireLogin: true,
  requireApiKey: true,
  tunnelDashboardAccess: true,
  authMode: "password",
  ssoType: "oidc",
  oidcIssuerUrl: "",
  oidcClientId: "",
  oidcClientSecret: "",
  oidcScopes: "openid profile email",
  oidcLoginLabel: "Sign in with OIDC",
  samlEntryPoint: "",
  samlIssuer: "urn:9router:sp",
  samlCert: "",
  samlLoginLabel: "Sign in with SAML SSO",
  samlAttributeEmail: "email",
  samlAttributeName: "name",
  enableObservability: false,
  observabilityMaxRecords: 1000,
  observabilityBatchSize: 20,
  observabilityFlushIntervalMs: 5000,
  // Per-field cap in KB; larger payloads are stored truncated (see requestDetailsRepo truncateField).
  observabilityMaxJsonSize: 4096,
  outboundProxyEnabled: false,
  outboundProxyUrl: "",
  outboundNoProxy: "",
  mitmRouterBaseUrl: DEFAULT_MITM_ROUTER_BASE,
  dnsToolEnabled: {},
  rtkEnabled: true,
  headroomEnabled: false,
  headroomUrl: DEFAULT_HEADROOM_URL,
  headroomCompressUserMessages: false,
  headroomTimeoutMs: 3000,
  cavemanEnabled: false,
  cavemanLevel: "full",
  ponytailEnabled: false,
  ponytailLevel: "full",
  // Context budget: fold old tool results when a prompt exceeds the token ceiling.
  contextBudgetEnabled: true,
  contextBudgetTokens: 60000,
  contextBudgetKeepToolResults: 8,
  contextBudgetFoldCap: 1500,
  contextBudgetFoldHistory: true,
  contextBudgetHistoryCap: 1200,
  contextBudgetKeepHistory: 6,
  // Auto-continue a single-model answer cut off by the output limit (length/max_tokens/max_output_tokens).
  // Mirrors combo length continuation, but for direct model requests.
  autoContinueOnLength: true,
  // Prompt-cache hit-rate warning threshold (ratio 0..1; default 10%).
  promptCacheHitRateWarnThreshold: 0.10,
  // Mirror real chat requests into the Model agents view (source "chat").
  // Off by default: tracking writes one row per chat request, no extra model tokens.
  modelAgentAutoTrack: false,
  // User-authored system prompt, injected independently of the built-in savers.
  customPromptEnabled: false,
  customPrompt: "",
  // Named prompt-instruction library (managed on /dashboard/prompt-instructions).
  // Each entry: { id, name, text, scope: "global"|"provider"|"model", target,
  //   priority:number, enabled:boolean, createdAt, updatedAt }.
  promptInstructions: [],
  promptInstructionsEnabled: false,
  pxpipeEnabled: false,
  memoryEnabled: false,
  memoryEmbeddingModel: "",
  memoryEvalEnabled: false,
  memoryEvalModel: "",
  memoryAutoApprove: false,
  // Mirror harness memory writes (pi memory_write/scratchpad) into agentMemories.
  memoryHarnessIngest: true,
  skillAutoInject: false,
  skillPickMode: "llm",
  skillMaxSkills: 2,
  skillMaxChars: 8000,
  skillMinConfidence: 0.3,
  pxpipeAutoInstall: true,
  pxpipeMinChars: 25000,
  pxpipeTimeoutMs: 15000,
  // Per-provider user header overrides applied at dispatch: { [providerId]: { headers: {..} } }
  providerOverrides: {},
  // Pi skills ratings: { "<rootPath>:<skillName>": { score: 0-100, updatedAt: string } }
  piSkillRatings: {},
  // Passive proxy red-flag monitor (error-loop & scope-drift detection)
  delegationMonitor: {
    enabled: true,
    loopThreshold: 3,
    maxDistinctFiles: 12,
    sensitivePathPatterns: ["**/auth/**", "**/payment*/**", "**/migrations/**", "**/.env*"],
    fireAutomation: false,
    retentionDays: 14,
    loopBreakerNudge: false,
    autoEscalateOnLoop: false,
    escalationModel: "",
  },
};

async function readRaw() {
  const db = await getAdapter();
  const row = db.get(`SELECT data FROM settings WHERE id = 1`);
  return row ? parseJson(row.data, {}) : {};
}

// Merge raw settings with defaults; backward-compat for missing keys
export function mergeWithDefaults(raw) {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  for (const [key, defVal] of Object.entries(DEFAULT_SETTINGS)) {
    if (merged[key] === undefined) {
      if (
        key === "outboundProxyEnabled" &&
        typeof merged.outboundProxyUrl === "string" &&
        merged.outboundProxyUrl.trim()
      ) {
        merged[key] = true;
      } else {
        merged[key] = defVal;
      }
    }
  }
  if (merged.capacityAdapter && typeof merged.capacityAdapter === "object") {
    for (const capKey of Object.keys(merged.capacityAdapter)) {
      const entry = merged.capacityAdapter[capKey];
      if (Array.isArray(entry?.models)) {
        entry.models = entry.models.map((m) =>
          m === "oc/mimo-v2.5-free" ? "oc/mimo-v2.6-flash-free" : m
        );
      }
    }
  }
  if (merged.delegationMonitor && typeof merged.delegationMonitor === "object" && !Array.isArray(merged.delegationMonitor)) {
    merged.delegationMonitor = { ...DEFAULT_SETTINGS.delegationMonitor, ...merged.delegationMonitor };
  } else {
    merged.delegationMonitor = { ...DEFAULT_SETTINGS.delegationMonitor };
  }
  if (merged.modelGrouping && typeof merged.modelGrouping === "object" && !Array.isArray(merged.modelGrouping)) {
    const mg = { ...DEFAULT_SETTINGS.modelGrouping, ...merged.modelGrouping };
    mg.capabilityWeights = { ...DEFAULT_SETTINGS.modelGrouping.capabilityWeights, ...(merged.modelGrouping.capabilityWeights || {}) };
    merged.modelGrouping = mg;
  } else {
    merged.modelGrouping = { ...DEFAULT_SETTINGS.modelGrouping, capabilityWeights: { ...DEFAULT_SETTINGS.modelGrouping.capabilityWeights } };
  }
  return merged;
}

export async function getSettings() {
  const raw = await readRaw();
  return mergeWithDefaults(raw);
}

// Atomic read-merge-write inside transaction (prevents losing concurrent updates)
export async function updateSettings(updates) {
  const db = await getAdapter();
  let next;
  db.transaction(function () {
    const row = db.get(`SELECT data FROM settings WHERE id = 1`);
    const current = row ? parseJson(row.data, {}) : {};
    next = { ...current, ...updates };
    db.run(
      `INSERT INTO settings(id, data) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
      [stringifyJson(next)],
    );
  });
  return mergeWithDefaults(next);
}

export async function isCloudEnabled() {
  const settings = await getSettings();
  return settings.cloudEnabled === true;
}

export async function getCloudUrl() {
  const settings = await getSettings();
  return (
    settings.cloudUrl ||
    process.env.CLOUD_URL ||
    process.env.NEXT_PUBLIC_CLOUD_URL ||
    ""
  );
}

export async function exportSettings() {
  return await readRaw();
}
