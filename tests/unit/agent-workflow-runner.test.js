import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkflow, deleteWorkflow, deleteWorkflowRun, getWorkflowRun, listWorkflowRuns } from "../../src/lib/db/repos/agentWorkflowsRepo.js";
import { startWorkflowRun, stopWorkflowRun } from "../../src/lib/agentRunner/workflowRunner.js";
import { capText } from "../../src/lib/agentRunner/workflowConfig.js";

const createdWorkflowIds = [];
const createdRunIds = [];

async function mkWorkflow(data) {
  const wf = await createWorkflow(data);
  createdWorkflowIds.push(wf.id);
  return wf;
}

async function mkRun(workflowId, opts, deps) {
  const run = await startWorkflowRun(workflowId, opts, deps);
  if (run?.id) createdRunIds.push(run.id);
  return run;
}

afterEach(async () => {
  for (const id of createdRunIds.splice(0)) await deleteWorkflowRun(id).catch(() => {});
  for (const id of createdWorkflowIds.splice(0)) await deleteWorkflow(id).catch(() => {});
  vi.useRealTimers();
});

describe("workflow runner reliability", () => {
  it("runs a simple model step to succeeded", async () => {
    const wf = await mkWorkflow({
      name: `wf-ok-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "openai/gpt-4o", prompt: "hello {input}" }],
    });

    const run = await mkRun(wf.id, { input: { text: "world" }, triggerType: "manual", awaitCompletion: true }, {
      startModelAgentRun: vi.fn(async () => ({ id: "m1" })),
      getModelAgentRunById: vi.fn(async () => ({ id: "m1", status: "succeeded", output: "E2E_OK" })),
      pollMs: 1,
    });

    expect(run.status).toBe("succeeded");
    expect(run.stepResults[0].output).toContain("E2E_OK");
    expect(run.stepResults[0].attempts).toBe(1);
  });

  it("fails when step fails and onFailure=stop", async () => {
    const wf = await mkWorkflow({
      name: `wf-fail-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "bad/model", prompt: "x" }],
    });
    const run = await mkRun(wf.id, { input: {}, awaitCompletion: true }, {
      startModelAgentRun: vi.fn(async () => ({ id: "m2" })),
      getModelAgentRunById: vi.fn(async () => ({ id: "m2", status: "failed", error: "boom" })),
      pollMs: 1,
    });
    expect(run.status).toBe("failed");
    expect(run.error).toContain("boom");
  });

  it("retries transient failures then succeeds (bounded)", async () => {
    const wf = await mkWorkflow({
      name: `wf-retry-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      maxRetries: 2,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "openai/gpt-4o", prompt: "x" }],
    });
    let calls = 0;
    const run = await mkRun(wf.id, { input: {}, awaitCompletion: true }, {
      startModelAgentRun: vi.fn(async () => ({ id: `m-${++calls}` })),
      getModelAgentRunById: vi.fn(async ({ } = {}) => {
        // first two fail transiently, third succeeds
        if (calls < 3) return { id: `m-${calls}`, status: "failed", error: "timeout network" };
        return { id: `m-${calls}`, status: "succeeded", output: "ok" };
      }),
      pollMs: 1,
    });
    // because we return based on calls count, need to ensure runner called start 3 times
    expect(run.status).toBe("succeeded");
    expect(run.stepResults[0].attempts).toBe(3);
  });

  it("does not retry validation/non-retryable error", async () => {
    const wf = await mkWorkflow({
      name: `wf-noretry-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      maxRetries: 2,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "openai/gpt-4o", prompt: "x" }],
    });
    let starts = 0;
    const run = await mkRun(wf.id, { input: {}, awaitCompletion: true }, {
      startModelAgentRun: vi.fn(async () => { starts++; return { id: "m1" }; }),
      getModelAgentRunById: vi.fn(async () => ({ id: "m1", status: "failed", error: "validation error: bad request" })),
      pollMs: 1,
    });
    expect(run.status).toBe("failed");
    expect(starts).toBe(1);
    expect(run.stepResults[0].attempts).toBe(1);
  });

  it("times out step and marks run timed_out when onFailure=stop", async () => {
    const wf = await mkWorkflow({
      name: `wf-timeout-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      maxStepTimeoutMs: 1000,
      maxRunTimeoutMs: 2000,
      maxRetries: 0,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "openai/gpt-4o", prompt: "x", timeoutMs: 1000, retries: 0 }],
    });
    const run = await mkRun(wf.id, { input: {}, awaitCompletion: true }, {
      startModelAgentRun: vi.fn(async () => ({ id: "m-slow" })),
      getModelAgentRunById: vi.fn(async () => ({ id: "m-slow", status: "running" })),
      stopModelAgentRun: vi.fn(async () => ({ id: "m-slow", status: "stopped" })),
      pollMs: 1,
    });
    expect(["timed_out", "failed"]).toContain(run.status); // may fail due to timeout path
    expect(run.stepResults[0].status).toBe("timed_out");
  });

  it("skips when same workflow already active", async () => {
    const wf = await mkWorkflow({
      name: `wf-active-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "openai/gpt-4o", prompt: "x" }],
    });
    // create active run manually by starting and not awaiting completion with hanging child
    let resolveChild;
    const childPromise = new Promise((r) => { resolveChild = r; });
    const r1 = await mkRun(wf.id, { input: {}, awaitCompletion: false }, {
      startModelAgentRun: vi.fn(async () => ({ id: "m-active" })),
      getModelAgentRunById: vi.fn(async () => {
        await Promise.race([childPromise, new Promise((r) => setTimeout(r, 5))]);
        return { id: "m-active", status: "running" };
      }),
      pollMs: 1,
    });
    expect(["queued", "running"]).toContain(r1.status);

    const r2 = await mkRun(wf.id, { input: {}, awaitCompletion: false }, {
      startModelAgentRun: vi.fn(async () => ({ id: "m2" })),
      getModelAgentRunById: vi.fn(async () => ({ id: "m2", status: "succeeded", output: "ok" })),
      pollMs: 1,
    });
    expect(r2.status).toBe("skipped");
    expect(r2.skipReason).toBe("skipped-already-running");

    // cleanup: stop r1
    await stopWorkflowRun(r1.id, { stopModelAgentRun: vi.fn(async () => ({})), stopAgentRun: vi.fn(async () => ({})) });
    resolveChild?.();
  });
});

describe("workflow config helpers", () => {
  it("caps text", () => {
    expect(capText("hello", 10)).toBe("hello");
    const capped = capText("x".repeat(100), 30);
    expect(capped.length).toBeLessThanOrEqual(30);
    expect(capped).toContain("[truncated]");
  });
});

describe("workflow repo filters/retention/duplicate", () => {
  it("filters runs and prunes old terminal runs", async () => {
    const wf = await mkWorkflow({
      name: `wf-filter-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "openai/gpt-4o", prompt: "x" }],
    });
    const run = await mkRun(wf.id, { input: {}, awaitCompletion: true }, {
      startModelAgentRun: vi.fn(async () => ({ id: "m-ok" })),
      getModelAgentRunById: vi.fn(async () => ({ id: "m-ok", status: "succeeded", output: "ok" })),
      pollMs: 1,
    });
    const runs = await listWorkflowRuns(10, { workflowId: wf.id, status: "succeeded", triggerType: "manual" });
    expect(runs.some((r) => r.id === run.id)).toBe(true);

    // prune should not delete active/recent terminal beyond cap in a destructive way for this fresh run
    const { pruneWorkflowRuns } = await import("../../src/lib/db/repos/agentWorkflowsRepo.js");
    await pruneWorkflowRuns({ maxRuns: 500, maxAgeDays: 14 });
    const stillThere = await getWorkflowRun(run.id);
    expect(stillThere?.id).toBe(run.id);
  });

  it("duplicates workflow with independent identity", async () => {
    const wf = await mkWorkflow({
      name: `wf-dup-${Date.now()}`,
      triggerType: "schedule",
      scheduleCron: "*/5 * * * *",
      enabled: true,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "openai/gpt-4o", prompt: "x" }],
    });
    const { duplicateWorkflow } = await import("../../src/lib/db/repos/agentWorkflowsRepo.js");
    const copy = await duplicateWorkflow(wf.id);
    if (copy?.id) createdWorkflowIds.push(copy.id);
    expect(copy).toBeTruthy();
    expect(copy.id).not.toBe(wf.id);
    expect(copy.name).toContain(wf.name);
    expect(copy.enabled).toBe(false);
    expect(copy.steps?.length).toBe(1);
  });
});

describe("workflow runner reliability regressions (spec 055)", () => {
  it("cancels orphaned model-agent child run when step times out and swallows stop errors", async () => {
    const wf = await mkWorkflow({
      name: `wf-model-stop-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      maxStepTimeoutMs: 1000,
      maxRunTimeoutMs: 2000,
      maxRetries: 0,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "worker", prompt: "x", timeoutMs: 1000, retries: 0 }],
    });
    const stopModelAgentRun = vi.fn(async () => { throw new Error("already exited"); });
    const run = await mkRun(wf.id, { input: {}, awaitCompletion: true }, {
      startModelAgentRun: vi.fn(async () => ({ id: "m-timeout" })),
      getModelAgentRunById: vi.fn(async () => ({ id: "m-timeout", status: "running" })),
      stopModelAgentRun,
      pollMs: 1,
    });
    expect(stopModelAgentRun).toHaveBeenCalledTimes(1);
    expect(stopModelAgentRun).toHaveBeenCalledWith("m-timeout");
    expect(run.status).toBe("timed_out");
    expect(run.stepResults[0].status).toBe("timed_out");
  });

  it("cancels orphaned cli-agent child run on timeout and caps delegationContract.goal to 4000 chars", async () => {
    const wf = await mkWorkflow({
      name: `wf-cli-stop-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      maxStepTimeoutMs: 1000,
      maxRunTimeoutMs: 2000,
      maxRetries: 0,
      steps: [{ id: "s1", name: "S1", type: "cli-agent", agent: "pi", delegationLevel: "partial", prompt: "{input}", timeoutMs: 1000, retries: 0 }],
    });
    const startAgentRun = vi.fn(async () => ({ run: { id: "c-timeout" } }));
    const stopAgentRun = vi.fn(async () => ({}));
    const run = await mkRun(wf.id, { input: { text: "a".repeat(5500) }, awaitCompletion: true }, {
      startAgentRun,
      getAgentRun: vi.fn(async () => ({ id: "c-timeout", status: "running" })),
      stopAgentRun,
      resolveSafeCwd: () => null,
      pollMs: 1,
    });
    expect(startAgentRun).toHaveBeenCalledTimes(1);
    expect(startAgentRun.mock.calls[0][0].delegationContract.goal.length).toBe(4000);
    expect(stopAgentRun).toHaveBeenCalledTimes(1);
    expect(stopAgentRun).toHaveBeenCalledWith("c-timeout");
    expect(run.status).toBe("timed_out");
  });

  it("does not retry workspace mutating-run lock errors", async () => {
    const wf = await mkWorkflow({
      name: `wf-lock-noretry-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      maxRetries: 2,
      steps: [{ id: "s1", name: "S1", type: "cli-agent", agent: "pi", prompt: "x" }],
    });
    let starts = 0;
    const run = await mkRun(wf.id, { input: {}, awaitCompletion: true }, {
      startAgentRun: vi.fn(async () => {
        starts++;
        throw new Error("Workspace already has an active mutating run (run-123)");
      }),
      pollMs: 1,
    });
    expect(starts).toBe(1);
    expect(run.status).toBe("failed");
    expect(run.stepResults[0].attempts).toBe(1);
  });

  it("reconciles stale lastRunStatus='running' workflow rows when no active run exists", async () => {
    const { setWorkflowRunMeta, getWorkflow, reconcileStaleWorkflowRunMeta } = await import("../../src/lib/db/repos/agentWorkflowsRepo.js");
    const wf = await mkWorkflow({
      name: `wf-stale-meta-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      steps: [{ id: "s1", name: "S1", type: "model-agent", model: "worker", prompt: "x" }],
    });
    await setWorkflowRunMeta(wf.id, { lastRunStatus: "running" });
    await reconcileStaleWorkflowRunMeta();
    const after = await getWorkflow(wf.id);
    expect(after?.lastRunStatus).toBe("interrupted");
  });
});
