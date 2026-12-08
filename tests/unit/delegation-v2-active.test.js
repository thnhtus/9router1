import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  clearDelegationDedupCache,
  clearDelegationScanHistory,
  getDelegationScanHistory,
} from "../../open-sse/services/delegationDetector.js";

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  updateSettings: vi.fn(async (patch) => patch),
  getComboModels: vi.fn(async () => null),
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(async () => ({ shouldFallback: true })),
  handleChatCore: vi.fn(),
  enforceKeyAccess: vi.fn(async () => null),
  resolveSmartChoice: vi.fn(async () => ({ choice: "anthropic/claude-opus", level: 4 })),
  attachRunDelegationMeta: vi.fn(),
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

const { handleChat } = await import("../../src/sse/handlers/chat.js");
const { PATCH: patchSettings } = await import("../../src/app/api/settings/route.js");
const { mergeWithDefaults } = await import("../../src/lib/db/repos/settingsRepo.js");

function makeErrorLoopBody(model = "openai/model-a") {
  return {
    model,
    messages: [
      { role: "assistant", tool_calls: [{ id: "c1", type: "function", function: { name: "bash", arguments: '{"command":"npm test"}' } }] },
      { role: "tool", tool_call_id: "c1", content: "Error: connection refused at 2026-12-08T10:00:00Z" },
      { role: "assistant", tool_calls: [{ id: "c2", type: "function", function: { name: "bash", arguments: '{"command":"npm test"}' } }] },
      { role: "tool", tool_call_id: "c2", content: "Error: connection refused at 2026-12-08T10:00:05Z" },
      { role: "assistant", tool_calls: [{ id: "c3", type: "function", function: { name: "bash", arguments: '{"command":"npm test"}' } }] },
      { role: "tool", tool_call_id: "c3", content: "Error: connection refused at 2026-12-08T10:00:10Z" },
    ],
  };
}

function makeChatRequest(body) {
  return new Request("http://localhost/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer sk-test" },
    body: JSON.stringify(body),
  });
}

describe("Delegation v2 Active Guardrails & Once-Per-Request Scan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearDelegationDedupCache();
    clearDelegationScanHistory();
    mocks.getComboModels.mockResolvedValue(null);
    mocks.enforceKeyAccess.mockResolvedValue(null);
    mocks.getProviderCredentials.mockReset();
    mocks.handleChatCore.mockReset();
    mocks.getSettings.mockResolvedValue({
      requireApiKey: false,
      comboStrategy: "fallback",
      delegationMonitor: {
        enabled: true,
        loopThreshold: 3,
        maxDistinctFiles: 12,
        loopBreakerNudge: false,
        autoEscalateOnLoop: false,
        escalationModel: "",
      },
    });
    mocks.getProviderCredentials.mockResolvedValue({ connectionId: "conn-1", connectionName: "mock" });
    mocks.handleChatCore.mockResolvedValue({
      success: true,
      response: new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
    });
  });

  it("scans once per request even when retrying across multiple accounts", async () => {
    mocks.getProviderCredentials
      .mockResolvedValueOnce({ connectionId: "conn-1", connectionName: "acc-1" })
      .mockResolvedValueOnce({ connectionId: "conn-2", connectionName: "acc-2" })
      .mockResolvedValueOnce(null);

    mocks.handleChatCore
      .mockResolvedValueOnce({ success: false, status: 429, error: "rate limit" })
      .mockResolvedValueOnce({
        success: true,
        response: new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
      });

    const res = await handleChat(makeChatRequest(makeErrorLoopBody()));
    expect(res.status).toBe(200);
    expect(mocks.handleChatCore).toHaveBeenCalledTimes(2);
    const hist = getDelegationScanHistory(10);
    expect(hist.stats.totalScans).toBe(1);
    expect(hist.items).toHaveLength(1);
  });

  it("injects [Delegation Loop-Breaker] nudge when loopBreakerNudge is enabled", async () => {
    mocks.getSettings.mockResolvedValue({
      requireApiKey: false,
      comboStrategy: "fallback",
      delegationMonitor: {
        enabled: true,
        loopThreshold: 3,
        loopBreakerNudge: true,
        autoEscalateOnLoop: false,
        escalationModel: "",
      },
    });

    const res = await handleChat(makeChatRequest(makeErrorLoopBody()));
    expect(res.status).toBe(200);
    const callArg = mocks.handleChatCore.mock.calls[0][0];
    expect(callArg.customPromptEnabled).toBe(true);
    expect(callArg.customPrompt).toContain("[Delegation Loop-Breaker]");
    const hist = getDelegationScanHistory(10);
    expect(hist.items[0].interventions).toEqual({
      nudged: true,
      escalated: false,
      escalationTarget: null,
      reason: "error-loop",
    });
  });

  it("auto-escalates non-smart request to escalationModel when allowed by enforceKeyAccess, and skips when denied or self-targeted", async () => {
    mocks.getSettings.mockResolvedValue({
      requireApiKey: false,
      comboStrategy: "fallback",
      delegationMonitor: {
        enabled: true,
        loopThreshold: 3,
        loopBreakerNudge: false,
        autoEscalateOnLoop: true,
        escalationModel: "anthropic/claude-opus",
      },
    });

    // 1. Allowed -> escalates
    await handleChat(makeChatRequest(makeErrorLoopBody("openai/model-a")));
    expect(mocks.enforceKeyAccess).toHaveBeenCalledWith(expect.anything(), "anthropic/claude-opus");
    expect(mocks.handleChatCore.mock.calls[0][0].body.model).toBe("anthropic/claude-opus");
    expect(getDelegationScanHistory(10).items[0].interventions).toEqual({
      nudged: false,
      escalated: true,
      escalationTarget: "anthropic/claude-opus",
      reason: "error-loop",
    });

    // 2. Denied -> stays on original model
    mocks.enforceKeyAccess
      .mockResolvedValueOnce(null) // initial keyAccess check on openai/model-a
      .mockResolvedValueOnce(new Response("Forbidden", { status: 403 })); // escalationModel denied
    await handleChat(makeChatRequest(makeErrorLoopBody("openai/model-a")));
    expect(mocks.handleChatCore.mock.calls[1][0].body.model).toBe("openai/model-a");
    expect(getDelegationScanHistory(10).items[0].interventions).toBeNull();

    // 3. Self-escalation -> already on escalationModel, no re-escalation
    await handleChat(makeChatRequest(makeErrorLoopBody("anthropic/claude-opus")));
    expect(mocks.handleChatCore.mock.calls[2][0].body.model).toBe("anthropic/claude-opus");
    expect(getDelegationScanHistory(10).items[0].interventions).toBeNull();
  });

  it("passes forceMinLevel=4 to resolveSmartChoice for smart combos when autoEscalateOnLoop is enabled", async () => {
    mocks.getComboModels.mockImplementation(async (name) =>
      name === "smart-combo" ? ["openai/model-a", "anthropic/claude-opus"] : null
    );
    mocks.getSettings.mockResolvedValue({
      requireApiKey: false,
      comboStrategy: "smart",
      delegationMonitor: {
        enabled: true,
        loopThreshold: 3,
        loopBreakerNudge: true,
        autoEscalateOnLoop: true,
        escalationModel: "",
      },
    });

    await handleChat(makeChatRequest(makeErrorLoopBody("smart-combo")));
    expect(mocks.resolveSmartChoice).toHaveBeenCalledWith(
      expect.objectContaining({ forceMinLevel: 4, escalationReason: "error-loop" })
    );
    const hist = getDelegationScanHistory(10);
    expect(hist.items[0].interventions).toEqual({
      nudged: true,
      escalated: true,
      escalationTarget: "L4-floor",
      reason: "error-loop",
    });
  });

  it("provides delegationMonitor v2 defaults and validates PATCH /api/settings", async () => {
    const merged = mergeWithDefaults({});
    expect(merged.delegationMonitor.loopBreakerNudge).toBe(false);
    expect(merged.delegationMonitor.autoEscalateOnLoop).toBe(false);
    expect(merged.delegationMonitor.escalationModel).toBe("");

    const badNudge = await patchSettings(
      new Request("http://localhost/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delegationMonitor: { loopBreakerNudge: "yes" } }),
      })
    );
    expect(badNudge.status).toBe(400);

    const badEsc = await patchSettings(
      new Request("http://localhost/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delegationMonitor: { autoEscalateOnLoop: 1 } }),
      })
    );
    expect(badEsc.status).toBe(400);

    const badModel = await patchSettings(
      new Request("http://localhost/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delegationMonitor: { escalationModel: "x".repeat(201) } }),
      })
    );
    expect(badModel.status).toBe(400);

    const ok = await patchSettings(
      new Request("http://localhost/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          delegationMonitor: {
            loopBreakerNudge: true,
            autoEscalateOnLoop: true,
            escalationModel: "  anthropic/claude-opus  ",
          },
        }),
      })
    );
    expect(ok.status).toBe(200);
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      delegationMonitor: {
        loopBreakerNudge: true,
        autoEscalateOnLoop: true,
        escalationModel: "anthropic/claude-opus",
      },
    });
  });
});
