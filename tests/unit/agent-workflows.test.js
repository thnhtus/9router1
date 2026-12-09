import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createWorkflow,
  getWorkflow,
  updateWorkflow,
  deleteWorkflow,
  deleteWorkflowRun,
  getWorkflowRun,
} from "../../src/lib/db/repos/agentWorkflowsRepo.js";
import {
  interpolateWorkflowTemplate,
  startWorkflowRun,
  stopWorkflowRun,
} from "../../src/lib/agentRunner/workflowRunner.js";
import { fireAgentAutomation } from "../../src/lib/agentRunner/automations.js";

const createdWorkflowIds = [];
const createdRunIds = [];

const addWorkflow = async (data) => {
  const wf = await createWorkflow(data);
  createdWorkflowIds.push(wf.id);
  return wf;
};

afterEach(async () => {
  for (const id of createdRunIds.splice(0)) await deleteWorkflowRun(id);
  for (const id of createdWorkflowIds.splice(0)) await deleteWorkflow(id);
  vi.clearAllMocks();
});

describe("agentWorkflowsRepo", () => {
  it("creates, updates, and deletes workflows", async () => {
    const wf = await addWorkflow({
      name: `wf-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      cooldownSeconds: 45,
      steps: [
        { id: "s1", name: "Plan", type: "model-agent", model: "openai/gpt-4o", prompt: "Plan: {input}" },
        { id: "s2", name: "Code", type: "cli-agent", agent: "pi", prompt: "Implement: {prevOutput}" },
      ],
    });
    expect(wf.enabled).toBe(true);
    expect(wf.steps).toHaveLength(2);

    const updated = await updateWorkflow(wf.id, { enabled: false, cooldownSeconds: 120 });
    expect(updated.enabled).toBe(false);
    expect(updated.cooldownSeconds).toBe(120);
    expect(updated.steps).toHaveLength(2);

    await deleteWorkflow(wf.id);
    expect(await getWorkflow(wf.id)).toBeNull();
  });
});

describe("interpolateWorkflowTemplate", () => {
  it("resolves input, prevOutput, prevDiff, prevError, step outputs, and payload keys", () => {
    const out = interpolateWorkflowTemplate(
      "In={input} | Prev={prevOutput} | Diff={prevDiff} | Err={prevError} | S0={step.0.output} | Combo={combo}",
      {
        input: { text: "Fix bug", combo: "fast-combo" },
        prevOutput: "step1-out",
        prevDiff: "1 file changed",
        prevError: "none",
        stepResults: [{ output: "plan-text" }],
      },
    );
    expect(out).toBe("In=Fix bug | Prev=step1-out | Diff=1 file changed | Err=none | S0=plan-text | Combo=fast-combo");
  });
});

describe("workflowRunner sequential execution", () => {
  it("chains model-agent -> cli-agent (pi) -> model-agent and passes prevOutput and prevDiff", async () => {
    const wf = await addWorkflow({
      name: `pipe-${Date.now()}`,
      triggerType: "manual",
      steps: [
        { id: "s1", name: "Plan", type: "model-agent", model: "openai/gpt-4o", prompt: "Plan for {input}" },
        { id: "s2", name: "Edit", type: "cli-agent", agent: "pi", cwd: "/tmp/proj", delegationLevel: "partial", inScope: ["src/**"], prompt: "Do: {prevOutput}" },
        { id: "s3", name: "Review", type: "model-agent", model: "anthropic/claude-sonnet", prompt: "Review {prevOutput} | {prevDiff}" },
      ],
    });

    const modelPrompts = [];
    const cliPrompts = [];
    let modelCounter = 0;

    const customDeps = {
      pollMs: 5,
      startModelAgentRun: vi.fn(async ({ prompt }) => {
        modelPrompts.push(prompt);
        modelCounter += 1;
        return { id: `mrun-test-${modelCounter}`, status: "running" };
      }),
      getModelAgentRunById: vi.fn(async (id) => ({
        id,
        status: "succeeded",
        output: id === "mrun-test-1" ? "PLAN_OK" : "REVIEW_OK",
        error: null,
      })),
      stopModelAgentRun: vi.fn(),
      startAgentRun: vi.fn(async ({ prompt }) => {
        cliPrompts.push(prompt);
        return { run: { id: "run-test-1", status: "running" } };
      }),
      getAgentRun: vi.fn(async (id) => ({
        id,
        status: "succeeded",
        cwd: "/tmp/proj",
        workspaceBaseline: { vcs: "git" },
        delegationContract: null,
        logTail: "PI_APPLIED",
        error: null,
      })),
      stopAgentRun: vi.fn(),
      resolveSafeCwd: vi.fn((c) => c),
      computeWorkspaceDiff: vi.fn(async () => ({
        available: true,
        counts: { inScope: 1, outOfScope: 0, forbidden: 0 },
        files: [{ path: "src/app.js", changeType: "modified", scopeClass: "in-scope" }],
      })),
    };

    const run = await startWorkflowRun(wf.id, { input: "Add feature X", awaitCompletion: true }, customDeps);
    createdRunIds.push(run.id);

    expect(run.status).toBe("succeeded");
    expect(run.stepResults).toHaveLength(3);
    expect(run.stepResults[0].childRunId).toBe("mrun-test-1");
    expect(run.stepResults[1].childRunId).toBe("run-test-1");
    expect(run.stepResults[2].childRunId).toBe("mrun-test-2");

    expect(modelPrompts[0]).toBe("Plan for Add feature X");
    expect(cliPrompts[0]).toBe("Do: PLAN_OK");
    expect(modelPrompts[1]).toContain("Review PI_APPLIED");
    expect(modelPrompts[1]).toContain("src/app.js");
  });

  it("stops on failure when onFailure=stop", async () => {
    const wf = await addWorkflow({
      name: `fail-stop-${Date.now()}`,
      triggerType: "manual",
      steps: [
        { id: "s1", name: "FailStep", type: "model-agent", model: "openai/gpt-4o", prompt: "Fail", onFailure: "stop" },
        { id: "s2", name: "Skipped", type: "cli-agent", agent: "pi", prompt: "Should not run" },
      ],
    });

    const startAgentRun = vi.fn();
    const run = await startWorkflowRun(
      wf.id,
      { input: "test", awaitCompletion: true },
      {
        pollMs: 5,
        startModelAgentRun: vi.fn(async () => ({ id: "mrun-fail", status: "running" })),
        getModelAgentRunById: vi.fn(async () => ({ id: "mrun-fail", status: "failed", output: "", error: "boom" })),
        startAgentRun,
      },
    );
    createdRunIds.push(run.id);

    expect(run.status).toBe("failed");
    expect(run.error).toBe("boom");
    expect(startAgentRun).not.toHaveBeenCalled();
    expect(run.stepResults[1].status).toBe("pending");
  });

  it("can stop an in-flight workflow run", async () => {
    const wf = await addWorkflow({
      name: `stop-${Date.now()}`,
      triggerType: "manual",
      steps: [
        { id: "s1", name: "LongStep", type: "model-agent", model: "openai/gpt-4o", prompt: "Wait" },
      ],
    });

    const stopModelAgentRun = vi.fn(async () => ({ id: "mrun-long", status: "stopped" }));
    const run = await startWorkflowRun(
      wf.id,
      { input: "test", awaitCompletion: false },
      {
        pollMs: 20,
        startModelAgentRun: vi.fn(async () => ({ id: "mrun-long", status: "running" })),
        getModelAgentRunById: vi.fn(async () => ({ id: "mrun-long", status: "running" })),
        stopModelAgentRun,
      },
    );
    createdRunIds.push(run.id);

    await new Promise((r) => setTimeout(r, 30));
    const stopped = await stopWorkflowRun(run.id, { stopModelAgentRun });
    expect(stopped.status).toBe("stopped");
    expect(stopModelAgentRun).toHaveBeenCalledWith("mrun-long");
    const persisted = await getWorkflowRun(run.id);
    expect(persisted.status).toBe("stopped");
  });
});

describe("fireAgentAutomation workflow integration", () => {
  it("fires matching enabled workflows and respects cooldown", async () => {
    const wf = await addWorkflow({
      name: `hook-wf-${Date.now()}`,
      triggerType: "webhook",
      enabled: true,
      cooldownSeconds: 3600,
      steps: [
        { id: "s1", name: "Triage", type: "model-agent", model: "openai/gpt-4o", prompt: "Triage {taskId}" },
      ],
    });

    const first = await fireAgentAutomation("webhook", { taskId: "TASK-9" });
    const wfResult1 = first.find((r) => r.id === wf.id);
    expect(wfResult1?.fired).toBe(true);
    if (wfResult1?.workflowRunId) createdRunIds.push(wfResult1.workflowRunId);

    const second = await fireAgentAutomation("webhook", { taskId: "TASK-10" });
    const wfResult2 = second.find((r) => r.id === wf.id);
    expect(wfResult2?.fired).toBe(false);
    expect(wfResult2?.reason).toBe("cooldown");
  });
});
