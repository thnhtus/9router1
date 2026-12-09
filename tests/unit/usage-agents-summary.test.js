import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  listModelAgentRuns: vi.fn(),
  listAgentRuns: vi.fn(),
  listWorkflows: vi.fn(),
  listWorkflowRuns: vi.fn(),
  countUnacknowledgedAlerts: vi.fn(),
}));

vi.mock("@/lib/db/repos/modelAgentRunsRepo.js", () => ({
  listModelAgentRuns: mocks.listModelAgentRuns,
}));
vi.mock("@/lib/db/repos/agentRunsRepo.js", () => ({
  listAgentRuns: mocks.listAgentRuns,
}));
vi.mock("@/lib/db/repos/agentWorkflowsRepo.js", () => ({
  listWorkflows: mocks.listWorkflows,
  listWorkflowRuns: mocks.listWorkflowRuns,
}));
vi.mock("@/lib/db/repos/delegationAlertsRepo.js", () => ({
  countUnacknowledgedAlerts: mocks.countUnacknowledgedAlerts,
}));

import { GET } from "../../src/app/api/usage/agents-summary/route.js";

describe("GET /api/usage/agents-summary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("aggregates model agents, cli agents, workflows, and unacked alerts", async () => {
    const nowIso = new Date().toISOString();
    const oldIso = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();

    mocks.listModelAgentRuns.mockResolvedValue([
      { id: "m1", model: "brain", status: "succeeded", totalTokens: 1200, createdAt: nowIso },
      { id: "m2", model: "worker", status: "running", totalTokens: 300, createdAt: nowIso },
      { id: "m3", model: "brain", status: "failed", totalTokens: 50, createdAt: oldIso },
    ]);
    mocks.listAgentRuns.mockResolvedValue([
      { id: "c1", status: "succeeded", createdAt: nowIso },
      { id: "c2", status: "timeout", createdAt: nowIso },
    ]);
    mocks.listWorkflows.mockResolvedValue([
      { id: "w1", enabled: true, triggerType: "chat-message" },
      { id: "w2", enabled: true, triggerType: "manual" },
      { id: "w3", enabled: false, triggerType: "chat-message" },
    ]);
    mocks.listWorkflowRuns.mockResolvedValue([
      { id: "wr1", status: "succeeded", createdAt: nowIso },
    ]);
    mocks.countUnacknowledgedAlerts.mockResolvedValue(2);

    const res = await GET({ nextUrl: new URL("http://localhost/api/usage/agents-summary?period=24h") });
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(data.period).toBe("24h");
    expect(data.modelAgents).toEqual({ total: 2, active: 1, succeeded: 1, failed: 0, tokens: 1500 });
    expect(data.cliAgents).toEqual({ total: 2, active: 0, succeeded: 1, failed: 1, tokens: 0 });
    expect(data.workflows).toEqual({
      total: 1,
      active: 0,
      succeeded: 1,
      failed: 0,
      tokens: 0,
      configured: 3,
      enabled: 2,
      chatTriggers: 1,
    });
    expect(data.totalRuns).toBe(5);
    expect(data.activeRuns).toBe(1);
    expect(data.succeededRuns).toBe(3);
    expect(data.failedRuns).toBe(1);
    expect(data.unackedAlerts).toBe(2);
    expect(data.activeItems).toEqual([
      { id: "m2", kind: "model-agent", label: "worker", status: "running", startedAt: nowIso },
    ]);
  });
});
