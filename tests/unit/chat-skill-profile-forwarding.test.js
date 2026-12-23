import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  clearDelegationDedupCache,
  clearDelegationScanHistory,
} from "../../open-sse/services/delegationDetector.js";

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  updateSettings: vi.fn(async (patch) => patch),
  getComboModels: vi.fn(async () => null),
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(async () => ({ shouldFallback: true })),
  handleChatCore: vi.fn(),
  enforceKeyAccess: vi.fn(async () => null),
  resolveSmartChoice: vi.fn(async () => ({ choice: "openai/model-a", level: 1 })),
  consumeEscalationBudget: vi.fn(),
  attachRunDelegationMeta: vi.fn(),
  pickSkillsEmbedding: vi.fn(async () => ({ names: ["skill-zzz"], confidence: 0.9, source: "embedding", catalogVersion: "v1" })),
  pickSkillsLLM: vi.fn(async () => ({ names: ["skill-lll"], confidence: 1, source: "llm", catalogVersion: "v1" })),
  buildSkillPrompt: vi.fn(async () => "PROMPT TEXT"),
  setSkillPrompt: vi.fn(),
  recordSkillPick: vi.fn(async () => {}),
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
  updateSettings: mocks.updateSettings,
  getModelAliases: async () => ({}),
  getComboByName: async () => null,
  getProviderNodes: async () => [],
  getCombos: async () => [],
  getProviderConnections: async () => [],
  getProviderConnectionById: async () => null,
  getCustomModels: async () => [],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: async () => null }));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: vi.fn() }));
vi.mock("@/sse/services/model.js", () => ({
  getModelInfo: async (m) => {
    const [provider, ...rest] = String(m).split("/");
    return { provider: provider || "openai", model: rest.join("/") || m };
  },
  getComboModels: mocks.getComboModels,
}));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: mocks.getProviderCredentials,
  markAccountUnavailable: mocks.markAccountUnavailable,
  clearAccountError: vi.fn(),
  extractApiKey: (request) => {
    const a = request.headers.get("Authorization");
    return a?.startsWith("Bearer ") ? a.slice(7) : request.headers.get("x-api-key");
  },
  isValidApiKey: async () => true,
}));
vi.mock("@/sse/services/keyAccess.js", async () => {
  const actual = await vi.importActual("@/sse/services/keyAccess.js");
  return {
    ...actual,
    getKeyAccessContext: async () => ({ allowedModels: [] }),
    enforceKeyAccess: mocks.enforceKeyAccess,
    filterAdapterModels: async (_k, models) => models,
  };
});
vi.mock("@/sse/services/systemoneRouter.js", () => ({
  resolveSmartChoice: mocks.resolveSmartChoice,
  consumeEscalationBudget: mocks.consumeEscalationBudget,
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_p, c) => c,
  updateProviderCredentials: vi.fn(),
}));
vi.mock("@/lib/modelAgent/requestTrace.js", async () => {
  const actual = await vi.importActual("@/lib/modelAgent/requestTrace.js");
  return {
    ...actual,
    attachRunDelegationMeta: mocks.attachRunDelegationMeta,
  };
});
vi.mock("open-sse/handlers/chatCore.js", () => ({ handleChatCore: mocks.handleChatCore }));
vi.mock("@/lib/piSkills.js", () => ({
  hasClientSkillCatalog: () => false,
  pickSkillsLLM: mocks.pickSkillsLLM,
  pickSkillsEmbedding: mocks.pickSkillsEmbedding,
  buildSkillPrompt: mocks.buildSkillPrompt,
  setSkillPrompt: mocks.setSkillPrompt,
  getSkillPrompt: vi.fn(() => null),
  hasSkillPrompt: vi.fn(() => false),
}));
vi.mock("@/lib/skillPickStats.js", () => ({ recordSkillPick: mocks.recordSkillPick }));

const { handleChat } = await import("../../src/sse/handlers/chat.js");

function baseSettings(overrides = {}) {
  return {
    requireApiKey: false,
    comboStrategy: "fallback",
    skillAutoInject: true,
    skillAutoInjectProfile: "frontend",
    skillPickMode: "embedding",
    skillMaxSkills: 2,
    skillMaxChars: 8000,
    skillMinConfidence: 0.3,
    delegationMonitor: {
      enabled: false,
      loopThreshold: 3,
      maxDistinctFiles: 12,
      loopBreakerNudge: false,
      autoEscalateOnLoop: false,
      escalationModel: "",
    },
    ...overrides,
  };
}

function makeBody(model = "openai/model-a") {
  return {
    model,
    messages: [{ role: "user", content: "please do the zzz test" }],
  };
}

function makeChatRequest(body) {
  return new Request("http://localhost/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer sk-test" },
    body: JSON.stringify(body),
  });
}

describe("chat.js skill auto-inject forwards skillProfileSlug", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearDelegationDedupCache();
    clearDelegationScanHistory();
    mocks.getComboModels.mockReset();
    mocks.getComboModels.mockResolvedValue(null);
    mocks.enforceKeyAccess.mockReset();
    mocks.enforceKeyAccess.mockResolvedValue(null);
    mocks.getProviderCredentials.mockReset();
    mocks.getProviderCredentials.mockResolvedValue({ connectionId: "conn-1", connectionName: "mock" });
    mocks.handleChatCore.mockReset();
    mocks.handleChatCore.mockResolvedValue({
      success: true,
      response: new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
    });
    mocks.getSettings.mockResolvedValue(baseSettings());
  });

  it("embedding mode passes settings.skillAutoInjectProfile as profileSlug to pickSkillsEmbedding and buildSkillPrompt", async () => {
    const res = await handleChat(makeChatRequest(makeBody()));
    expect(res.status).toBe(200);
    expect(mocks.pickSkillsEmbedding).toHaveBeenCalledTimes(1);
    const [q, opts] = mocks.pickSkillsEmbedding.mock.calls[0];
    expect(q).toContain("zzz");
    expect(opts.profileSlug).toBe("frontend");
    expect(opts.topK).toBe(2);
    expect(opts.threshold).toBe(0.3);
    expect(mocks.pickSkillsLLM).not.toHaveBeenCalled();
    expect(mocks.buildSkillPrompt).toHaveBeenCalledWith(
      ["skill-zzz"],
      expect.objectContaining({ profileSlug: "frontend", maxChars: 8000 })
    );
    expect(mocks.setSkillPrompt).toHaveBeenCalledWith(expect.anything(), "PROMPT TEXT");
    expect(mocks.recordSkillPick).toHaveBeenCalled();
  });

  it("llm mode passes settings.skillAutoInjectProfile as profileSlug to pickSkillsLLM", async () => {
    mocks.getSettings.mockResolvedValue(baseSettings({ skillPickMode: "llm" }));
    const res = await handleChat(makeChatRequest(makeBody()));
    expect(res.status).toBe(200);
    expect(mocks.pickSkillsLLM).toHaveBeenCalledTimes(1);
    const [opts] = mocks.pickSkillsLLM.mock.calls[0];
    expect(opts.query).toContain("zzz");
    expect(opts.profileSlug).toBe("frontend");
    expect(opts.topK).toBe(2);
    expect(mocks.pickSkillsEmbedding).not.toHaveBeenCalled();
    expect(mocks.buildSkillPrompt).toHaveBeenCalledWith(
      ["skill-lll"],
      expect.objectContaining({ profileSlug: "frontend", maxChars: 8000 })
    );
  });

  it("smart combo forwards skillProfileSlug to resolveSmartChoice", async () => {
    mocks.getComboModels.mockResolvedValue(["openai/model-a"]);
    mocks.getSettings.mockResolvedValue(baseSettings({ comboStrategy: "smart" }));
    const res = await handleChat(makeChatRequest(makeBody("smart-combo")));
    expect(res.status).toBe(200);
    expect(mocks.resolveSmartChoice).toHaveBeenCalled();
    expect(mocks.resolveSmartChoice.mock.calls[0][0]).toEqual(
      expect.objectContaining({ skillProfileSlug: "frontend" })
    );
    // Smart combo skips the direct auto-inject block.
    expect(mocks.pickSkillsEmbedding).not.toHaveBeenCalled();
  });
});
