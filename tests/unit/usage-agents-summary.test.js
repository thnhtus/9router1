import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  summarizeModelAgentRuns: vi.fn(),
  listActiveModelAgentRuns: vi.fn(),
  summarizeAgentRuns: vi.fn(),
  listActiveAgentRuns: vi.fn(),
  listWorkflows: vi.fn(),
  summarizeWorkflowRuns: vi.fn(),
  listActiveWorkflowRuns: vi.fn(),
  countUnacknowledgedAlerts: vi.fn(),
}));

vi.mock("@/lib/db/repos/modelAgentRunsRepo.js", () => ({
  summarizeModelAgentRuns: mocks.summarizeModelAgentRuns,
  listActiveModelAgentRuns: mocks.listActiveModelAgentRuns,
}));
vi.mock("@/lib/db/repos/agentRunsRepo.js", () => ({
  summarizeAgentRuns: mocks.summarizeAgentRuns,
  listActiveAgentRuns: mocks.listActiveAgentRuns,
}));
vi.mock("@/lib/db/repos/agentWorkflowsRepo.js", () => ({
  listWorkflows: mocks.listWorkflows,
  summarizeWorkflowRuns: mocks.summarizeWorkflowRuns,
  listActiveWorkflowRuns: mocks.listActiveWorkflowRuns,
}));
vi.mock("@/lib/db/repos/delegationAlertsRepo.js", () => ({
  countUnacknowledgedAlerts: mocks.countUnacknowledgedAlerts,
}));

import { GET } from "../../src/app/api/usage/agents-summary/route.js";

describe("GET /api/usage/agents-summary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("aggregates model agents, cli agents, workflows, and unacked alerts without a 200-row cap", async () => {
    const nowIso = new Date().toISOString();

    mocks.summarizeModelAgentRuns.mockResolvedValue({
      total: 2500,
      active: 1,
      succeeded: 2100,
      failed: 50,
      tokens: 1500000,
    });
    mocks.listActiveModelAgentRuns.mockResolvedValue([
      { id: "m2", model: "worker", status: "running", startedAt: nowIso, createdAt: nowIso },
    ]);
    mocks.summarizeAgentRuns.mockResolvedValue({
      total: 2,
      active: 0,
      succeeded: 1,
      failed: 1,
      tokens: 0,
    });
    mocks.listActiveAgentRuns.mockResolvedValue([]);
    mocks.listWorkflows.mockResolvedValue([
      { id: "w1", enabled: true, triggerType: "chat-message" },
      { id: "w2", enabled: true, triggerType: "manual" },
      { id: "w3", enabled: false, triggerType: "chat-message" },
    ]);
    mocks.summarizeWorkflowRuns.mockResolvedValue({
      total: 1,
      active: 0,
      succeeded: 1,
      failed: 0,
      tokens: 0,
    });
    mocks.listActiveWorkflowRuns.mockResolvedValue([]);
    mocks.countUnacknowledgedAlerts.mockResolvedValue(2);

    const res = await GET({ nextUrl: new URL("http://localhost/api/usage/agents-summary?period=24h") });
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(mocks.summarizeModelAgentRuns).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
    expect(data.period).toBe("24h");
    expect(data.modelAgents).toEqual({ total: 2500, active: 1, succeeded: 2100, failed: 50, tokens: 1500000 });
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
    expect(data.totalRuns).toBe(2503);
    expect(data.activeRuns).toBe(1);
    expect(data.succeededRuns).toBe(2102);
    expect(data.failedRuns).toBe(51);
    expect(data.unackedAlerts).toBe(2);
    expect(data.activeItems).toEqual([
      { id: "m2", kind: "model-agent", label: "worker", status: "running", startedAt: nowIso },
    ]);
  });

  it("passes null cutoff for period=all", async () => {
    const empty = { total: 0, active: 0, succeeded: 0, failed: 0, tokens: 0 };
    mocks.summarizeModelAgentRuns.mockResolvedValue(empty);
    mocks.summarizeAgentRuns.mockResolvedValue(empty);
    mocks.summarizeWorkflowRuns.mockResolvedValue(empty);
    mocks.listActiveModelAgentRuns.mockResolvedValue([]);
    mocks.listActiveAgentRuns.mockResolvedValue([]);
    mocks.listActiveWorkflowRuns.mockResolvedValue([]);
    mocks.listWorkflows.mockResolvedValue([]);
    mocks.countUnacknowledgedAlerts.mockResolvedValue(0);

    const res = await GET({ nextUrl: new URL("http://localhost/api/usage/agents-summary?period=all") });
    expect(res.status).toBe(200);
    expect(mocks.summarizeModelAgentRuns).toHaveBeenCalledWith(null);
    expect(mocks.summarizeAgentRuns).toHaveBeenCalledWith(null);
    expect(mocks.summarizeWorkflowRuns).toHaveBeenCalledWith(null);
  });
});
