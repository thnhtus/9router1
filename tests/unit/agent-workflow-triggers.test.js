import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkflow, deleteWorkflow, deleteWorkflowRun } from "../../src/lib/db/repos/agentWorkflowsRepo.js";
import { listTriggerEvents } from "../../src/lib/db/repos/agentWorkflowEventsRepo.js";
import { fireAgentAutomation, matchesChatFilter } from "../../src/lib/agentRunner/automations.js";

const createdWorkflowIds = [];
const createdRunIds = [];

async function mkWorkflow(data) {
  const wf = await createWorkflow(data);
  createdWorkflowIds.push(wf.id);
  return wf;
}

afterEach(async () => {
  for (const id of createdRunIds.splice(0)) await deleteWorkflowRun(id).catch(() => {});
  for (const id of createdWorkflowIds.splice(0)) await deleteWorkflow(id).catch(() => {});
});

describe("workflow trigger evaluation", () => {
  it("records disabled outcome", async () => {
    const wf = await mkWorkflow({
      name: `wf-disabled-${Date.now()}`,
      triggerType: "webhook",
      enabled: false,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "openai/gpt-4o", prompt: "{input}" }],
    });
    const res = await fireAgentAutomation("webhook", { hello: "world" });
    const r = res.find((x) => x.id === wf.id);
    expect(r?.fired).toBe(false);
    expect(r?.outcome).toBe("skipped-disabled");
    const events = await listTriggerEvents({ workflowId: wf.id, limit: 10 });
    expect(events[0]?.outcome).toBe("skipped-disabled");
  });

  it("records cooldown outcome", async () => {
    const wf = await mkWorkflow({
      name: `wf-cool-${Date.now()}`,
      triggerType: "task-done",
      enabled: true,
      cooldownSeconds: 3600,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "openai/gpt-4o", prompt: "{input}" }],
    });
    // first fire
    const first = await fireAgentAutomation("task-done", { taskId: "1" });
    const r1 = first.find((x) => x.id === wf.id);
    if (r1?.workflowRunId) createdRunIds.push(r1.workflowRunId);
    expect(r1?.fired).toBe(true);
    // second fire should cooldown
    const second = await fireAgentAutomation("task-done", { taskId: "2" });
    const r2 = second.find((x) => x.id === wf.id);
    expect(r2?.fired).toBe(false);
    expect(r2?.outcome).toBe("skipped-cooldown");
  });

  it("does not fire chat-message when filter does not match (no noisy result)", async () => {
    const wf = await mkWorkflow({
      name: `wf-nomatch-${Date.now()}`,
      triggerType: "chat-message",
      chatFilter: "@auto",
      enabled: true,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "openai/gpt-4o", prompt: "{input}" }],
    });
    const res = await fireAgentAutomation("chat-message", { text: "hello", input: "hello" });
    const r = res.find((x) => x.id === wf.id);
    expect(r).toBeUndefined(); // by design: no-match chat filters are silent
  });

  it("fires combo-fail trigger type for matching workflow", async () => {
    const wf = await mkWorkflow({
      name: `wf-combo-${Date.now()}`,
      triggerType: "combo-fail",
      enabled: true,
      cooldownSeconds: 0,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "openai/gpt-4o", prompt: "{err}" }],
    });
    const res = await fireAgentAutomation("combo-fail", { combo: "test", err: "all failed" });
    const r = res.find((x) => x.id === wf.id);
    if (r?.workflowRunId) createdRunIds.push(r.workflowRunId);
    expect(r?.fired).toBe(true);
  });

  it("matches chat filter helper", () => {
    expect(matchesChatFilter("@auto", "hi @auto there")).toBe(true);
    expect(matchesChatFilter("/fix/i", "FIX it")).toBe(true);
  });
});

describe("combo-fail final-failure semantics (spec 042)", () => {
  it("fires once per final combo failure event (not per member drop) and records event", async () => {
    const wf = await mkWorkflow({
      name: `wf-combofinal-${Date.now()}`,
      triggerType: "combo-fail",
      enabled: true,
      cooldownSeconds: 0,
      steps: [{ id: "s1", name: "Triage", type: "model-agent", model: "openai/gpt-4o", prompt: "{err}" }],
    });

    // Simulate ONE final failure emission (as combo handler does after fallback exhausted)
    const res = await fireAgentAutomation("combo-fail", { combo: "mycombo", model: "openai/gpt-4o", err: "all failed", attempts: 3 });
    const matches = res.filter((r) => r.id === wf.id);
    expect(matches.length).toBe(1);
    expect(matches[0].fired).toBe(true);
    if (matches[0].workflowRunId) createdRunIds.push(matches[0].workflowRunId);

    const events = await listTriggerEvents({ workflowId: wf.id, triggerType: "combo-fail", limit: 10 });
    // one event for this fired evaluation
    expect(events.filter((e) => e.outcome === "fired").length).toBeGreaterThanOrEqual(1);
  });

  it("cooldown prevents duplicate combo-fail run within window", async () => {
    const wf = await mkWorkflow({
      name: `wf-combocool-${Date.now()}`,
      triggerType: "combo-fail",
      enabled: true,
      cooldownSeconds: 3600,
      steps: [{ id: "s1", name: "Triage", type: "model-agent", model: "openai/gpt-4o", prompt: "{err}" }],
    });
    const r1 = await fireAgentAutomation("combo-fail", { combo: "c1", err: "fail" });
    const m1 = r1.find((r) => r.id === wf.id);
    if (m1?.workflowRunId) createdRunIds.push(m1.workflowRunId);
    expect(m1?.fired).toBe(true);

    const r2 = await fireAgentAutomation("combo-fail", { combo: "c1", err: "fail again" });
    const m2 = r2.find((r) => r.id === wf.id);
    expect(m2?.fired).toBe(false);
    expect(m2?.outcome).toBe("skipped-cooldown");
  });
});

describe("runs/events API filters (contract)", () => {
  it("filters workflow runs by workflowId/status/triggerType", async () => {
    const wf = await mkWorkflow({
      name: `wf-filter-api-${Date.now()}`,
      triggerType: "webhook",
      enabled: false,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "openai/gpt-4o", prompt: "{input}" }],
    });
    // create a disabled-skip event/run path by firing
    await fireAgentAutomation("webhook", { hello: "world" });

    const { GET: getRuns } = await import("../../src/app/api/agent-workflows/runs/route.js");
    const runsRes = await getRuns(new Request(`http://localhost/api/agent-workflows/runs?workflowId=${encodeURIComponent(wf.id)}&triggerType=webhook&limit=10`));
    expect(runsRes.status).toBe(200);
    const runsJson = await runsRes.json();
    expect(Array.isArray(runsJson.runs)).toBe(true);

    const { GET: getEvents } = await import("../../src/app/api/agent-workflows/events/route.js");
    const eventsRes = await getEvents(new Request(`http://localhost/api/agent-workflows/events?workflowId=${encodeURIComponent(wf.id)}&triggerType=webhook&outcome=skipped-disabled&limit=10`));
    expect(eventsRes.status).toBe(200);
    const eventsJson = await eventsRes.json();
    expect(Array.isArray(eventsJson.events)).toBe(true);
    expect(eventsJson.events.length).toBeGreaterThanOrEqual(1);
    expect(eventsJson.events[0].workflowId).toBe(wf.id);
    expect(eventsJson.events[0].outcome).toBe("skipped-disabled");
  });
});

describe("workflow reliability regressions (spec 055)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("selectorModel defaults to existing worker combo", async () => {
    const { selectorModel } = await import("../../src/lib/agentRunner/workflowSelector.js");
    const prev = process.env.CHAT_WORKFLOW_SELECTOR_MODEL;
    delete process.env.CHAT_WORKFLOW_SELECTOR_MODEL;
    try {
      expect(selectorModel()).toBe("worker");
    } finally {
      if (prev !== undefined) process.env.CHAT_WORKFLOW_SELECTOR_MODEL = prev;
    }
  });

  it("distinguishes selector HTTP 404, timeout, connection error, parse error, and index 0", async () => {
    const { selectWorkflowForText, fireAutoSelectWorkflow } = await import("../../src/lib/agentRunner/workflowSelector.js");
    const workflows = [
      { id: "w1", name: "code-review", triggerType: "chat-message", enabled: true, autoSelect: true, cooldownSeconds: 60, steps: [] },
      { id: "w2", name: "debug-error", triggerType: "chat-message", enabled: true, autoSelect: true, cooldownSeconds: 60, steps: [] },
    ];

    vi.stubGlobal("fetch", vi.fn(async () => new Response("Not Found", { status: 404 })));
    const r404 = await selectWorkflowForText("review this", { workflows });
    expect(r404).toEqual({ workflow: null, outcome: "failed", reason: "selector-http-404" });

    const events = [];
    const fireRes = await fireAutoSelectWorkflow(
      { text: "review this" },
      { listWorkflows: async () => workflows, recordEvent: async (e) => events.push(e) },
    );
    expect(fireRes.outcome).toBe("failed");
    expect(events[0]?.outcome).toBe("failed");
    expect(events[0]?.reason).toBe("selector-http-404");

    vi.stubGlobal("fetch", vi.fn(async () => {
      const err = new Error("selector timeout");
      err.name = "AbortError";
      throw err;
    }));
    expect(await selectWorkflowForText("review this", { workflows })).toEqual({
      workflow: null,
      outcome: "failed",
      reason: "selector-timeout",
    });

    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("fetch failed"); }));
    expect(await selectWorkflowForText("review this", { workflows })).toEqual({
      workflow: null,
      outcome: "failed",
      reason: "selector-error:fetch failed",
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "not json" } }] }), { status: 200 })));
    expect(await selectWorkflowForText("review this", { workflows })).toEqual({
      workflow: null,
      outcome: "failed",
      reason: "selector-parse-error",
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"index":0}' } }] }), { status: 200 })));
    expect(await selectWorkflowForText("hello", { workflows })).toEqual({
      workflow: null,
      outcome: "skipped-no-match",
      reason: "Selector returned index 0",
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"index":2}' } }] }), { status: 200 })));
    expect((await selectWorkflowForText("debug this error", { workflows })).workflow?.id).toBe("w2");
  });

  it("supports legacy pickWorkflowForText DI and single setWorkflowRunMeta call", async () => {
    const { fireAutoSelectWorkflow } = await import("../../src/lib/agentRunner/workflowSelector.js");
    const wf = { id: "w1", name: "code-review", triggerType: "chat-message", enabled: true, autoSelect: true, cooldownSeconds: 0, steps: [] };
    const setWorkflowRunMeta = vi.fn(async () => {});
    const res = await fireAutoSelectWorkflow(
      { text: "review" },
      {
        listWorkflows: async () => [wf],
        pickWorkflowForText: async () => wf,
        startWorkflowRun: async () => ({ id: "r1", status: "queued" }),
        setWorkflowRunMeta,
        recordEvent: async () => {},
      },
    );
    expect(res.fired).toBe(true);
    expect(setWorkflowRunMeta).toHaveBeenCalledTimes(1);
    expect(setWorkflowRunMeta).toHaveBeenCalledWith("w1", expect.objectContaining({ lastFiredAt: expect.any(String) }));
    expect(setWorkflowRunMeta.mock.calls[0][1]).not.toHaveProperty("lastRunStatus");
  });

  it("does not update workflow metadata when startWorkflowRun throws and only writes once on success", async () => {
    const wf = { id: "wf-meta", name: "combo-triage", triggerType: "combo-fail", enabled: true, cooldownSeconds: 0, steps: [] };
    const setWorkflowRunMeta = vi.fn(async () => {});
    const createTriggerEvent = vi.fn(async () => ({}));

    const failRes = await fireAgentAutomation("combo-fail", { combo: "brain" }, {
      listAutomations: async () => [],
      listWorkflows: async () => [wf],
      hasActiveWorkflowRun: async () => false,
      countActiveWorkflowRuns: async () => 0,
      startWorkflowRun: async () => { throw new Error("boom"); },
      setWorkflowRunMeta,
      createTriggerEvent,
    });
    expect(failRes[0]?.outcome).toBe("failed");
    expect(setWorkflowRunMeta).not.toHaveBeenCalled();

    const okRes = await fireAgentAutomation("combo-fail", { combo: "brain" }, {
      listAutomations: async () => [],
      listWorkflows: async () => [wf],
      hasActiveWorkflowRun: async () => false,
      countActiveWorkflowRuns: async () => 0,
      startWorkflowRun: async () => ({ id: "run-ok", status: "queued" }),
      setWorkflowRunMeta,
      createTriggerEvent,
    });
    expect(okRes[0]?.fired).toBe(true);
    expect(setWorkflowRunMeta).toHaveBeenCalledTimes(1);
    expect(setWorkflowRunMeta).toHaveBeenCalledWith("wf-meta", expect.objectContaining({ lastFiredAt: expect.any(String) }));
    expect(setWorkflowRunMeta.mock.calls[0][1]).not.toHaveProperty("lastRunStatus");
  });

  it("skips DB trigger event write for disabled chat-message workflows", async () => {
    const wf = { id: "wf-dis", name: "auto-review", triggerType: "chat-message", enabled: false, cooldownSeconds: 0, steps: [] };
    const createTriggerEvent = vi.fn(async () => ({}));
    const res = await fireAgentAutomation("chat-message", { text: "hello" }, {
      listAutomations: async () => [],
      listWorkflows: async () => [wf],
      createTriggerEvent,
    });
    expect(res[0]?.outcome).toBe("skipped-disabled");
    expect(createTriggerEvent).not.toHaveBeenCalled();
  });
});
