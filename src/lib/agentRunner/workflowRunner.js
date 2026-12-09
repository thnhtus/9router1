import {
  getWorkflow,
  getWorkflowRun,
  createWorkflowRun,
  updateWorkflowRun,
  listWorkflowRuns,
  deleteWorkflowRun,
  markInterruptedWorkflowRuns,
} from "../db/repos/agentWorkflowsRepo.js";
import { startModelAgentRun, getModelAgentRunById, stopModelAgentRun } from "../modelAgent/runner.js";
import * as cliRunner from "./runner.js";
import { computeWorkspaceDiff } from "./workspaceGuard.js";

export const WORKFLOW_TRIGGERS = ["manual", "webhook", "combo-fail", "task-done", "delegation-alert", "chat-message"];

const ACTIVE_MODEL_STATUSES = new Set(["queued", "running"]);
const ACTIVE_CLI_STATUSES = new Set(["queued", "running", "soft_interrupting"]);
const POLL_INTERVAL_MS = 500;

if (!global._agentWorkflowState) {
  global._agentWorkflowState = { active: new Map(), bootRecovered: false };
}
const state = global._agentWorkflowState;

async function ensureBootRecovery() {
  if (state.bootRecovered) return;
  state.bootRecovered = true;
  await markInterruptedWorkflowRuns();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatDiffSummary(diff) {
  if (!diff || !diff.available || !Array.isArray(diff.files) || diff.files.length === 0) {
    return "";
  }
  const counts = diff.counts || {};
  const header = `Diff summary (in-scope: ${counts.inScope || 0}, out-of-scope: ${counts.outOfScope || 0}, forbidden: ${counts.forbidden || 0}):`;
  const lines = diff.files.slice(0, 50).map((f) => `- [${f.scopeClass}] ${f.path} (${f.changeType})`);
  return [header, ...lines].join("\n");
}

/**
 * Resolve template placeholders in step prompts / system messages.
 * Supports: {input}, {prevOutput}, {prevDiff}, {prevError}, {prevStatus},
 * {step.<n>.output}, {step.<n>.diff}, and flat keys from input payload.
 */
export function interpolateWorkflowTemplate(template, ctx = {}) {
  if (!template) return "";
  const inputObj = ctx.input && typeof ctx.input === "object" ? ctx.input : { text: String(ctx.input || "") };
  const inputText = typeof ctx.input === "string"
    ? ctx.input
    : (inputObj.input ?? inputObj.text ?? inputObj.prompt ?? JSON.stringify(inputObj));

  return String(template).replace(/\{([a-zA-Z0-9_.]+)\}/g, (_, key) => {
    if (key === "input") return String(inputText ?? "");
    if (key === "prevOutput") return String(ctx.prevOutput ?? "");
    if (key === "prevDiff") return String(ctx.prevDiff ?? "");
    if (key === "prevError") return String(ctx.prevError ?? "");
    if (key === "prevStatus") return String(ctx.prevStatus ?? "");

    if (key.startsWith("step.")) {
      const parts = key.split(".");
      const idx = Number(parts[1]);
      const field = parts[2] || "output";
      const stepRes = Array.isArray(ctx.stepResults) ? ctx.stepResults[idx] : null;
      if (!stepRes) return "";
      if (field === "output") return String(stepRes.output ?? "");
      if (field === "diff") return String(stepRes.diffSummary ?? "");
      if (field === "error") return String(stepRes.error ?? "");
      if (field === "status") return String(stepRes.status ?? "");
      return "";
    }

    if (key.startsWith("payload.")) {
      const pKey = key.slice("payload.".length);
      return inputObj[pKey] == null ? "" : String(inputObj[pKey]);
    }

    return inputObj[key] == null ? "" : String(inputObj[key]);
  });
}

async function waitForModelRun(runId, control, deps) {
  while (!control.stopped) {
    const run = await deps.getModelAgentRunById(runId);
    if (!run) throw new Error(`Model agent run ${runId} disappeared`);
    if (!ACTIVE_MODEL_STATUSES.has(run.status)) {
      return run;
    }
    await sleep(deps.pollMs ?? POLL_INTERVAL_MS);
  }
  return await deps.getModelAgentRunById(runId);
}

async function waitForCliRun(runId, control, deps) {
  while (!control.stopped) {
    const run = await deps.getAgentRun(runId);
    if (!run) throw new Error(`CLI agent run ${runId} disappeared`);
    if (!ACTIVE_CLI_STATUSES.has(run.status)) {
      return run;
    }
    await sleep(deps.pollMs ?? POLL_INTERVAL_MS);
  }
  return await deps.getAgentRun(runId);
}

function getDefaultDeps() {
  return {
    startModelAgentRun,
    getModelAgentRunById,
    stopModelAgentRun,
    startAgentRun: cliRunner.startAgentRun,
    getAgentRun: cliRunner.getRun,
    stopAgentRun: cliRunner.stopAgentRun,
    resolveSafeCwd: cliRunner.resolveSafeCwd,
    computeWorkspaceDiff,
    pollMs: POLL_INTERVAL_MS,
  };
}

async function executeWorkflow(workflowRunId, workflow, input, deps) {
  const control = state.active.get(workflowRunId) || { stopped: false, currentChild: null };
  state.active.set(workflowRunId, control);

  const steps = Array.isArray(workflow.steps) ? workflow.steps : [];
  const stepResults = steps.map((s, idx) => ({
    stepIndex: idx,
    stepId: s.id || `step-${idx + 1}`,
    name: s.name || `Step ${idx + 1}`,
    type: s.type,
    target: s.type === "model-agent" ? s.model : s.agent,
    status: "pending",
    childRunId: null,
    output: "",
    diffSummary: "",
    error: null,
    startedAt: null,
    endedAt: null,
  }));

  await updateWorkflowRun(workflowRunId, {
    status: "running",
    startedAt: new Date().toISOString(),
    stepResults,
  });

  let prevOutput = "";
  let prevDiff = "";
  let prevError = "";
  let prevStatus = "";

  try {
    for (let i = 0; i < steps.length; i++) {
      if (control.stopped) {
        await updateWorkflowRun(workflowRunId, {
          status: "stopped",
          currentStepIndex: i,
          stepResults,
          endedAt: new Date().toISOString(),
        });
        return;
      }

      const step = steps[i];
      const result = stepResults[i];
      result.status = "running";
      result.startedAt = new Date().toISOString();
      await updateWorkflowRun(workflowRunId, { currentStepIndex: i, stepResults });

      const ctx = { input, prevOutput, prevDiff, prevError, prevStatus, stepResults };
      const renderedPrompt = interpolateWorkflowTemplate(step.prompt, ctx);

      try {
        if (step.type === "model-agent") {
          const renderedSystem = step.system ? interpolateWorkflowTemplate(step.system, ctx) : undefined;
          const child = await deps.startModelAgentRun({
            model: step.model,
            prompt: renderedPrompt,
            system: renderedSystem,
          });
          result.childRunId = child.id;
          control.currentChild = { type: "model-agent", id: child.id };
          await updateWorkflowRun(workflowRunId, { stepResults });

          const finalChild = await waitForModelRun(child.id, control, deps);
          result.output = finalChild?.output || "";
          result.status = finalChild?.status || "failed";
          result.error = finalChild?.error || null;
        } else if (step.type === "cli-agent") {
          const hasContract = Boolean(
            step.delegationLevel ||
            (Array.isArray(step.inScope) && step.inScope.length) ||
            (Array.isArray(step.outOfScope) && step.outOfScope.length) ||
            (Array.isArray(step.constraints) && step.constraints.length),
          );
          const payload = {
            provider: step.agent,
            cwd: step.cwd || undefined,
            prompt: renderedPrompt,
          };
          if (hasContract) {
            payload.delegationLevel = step.delegationLevel || "partial";
            payload.delegationContract = {
              goal: renderedPrompt,
              inScope: Array.isArray(step.inScope) ? step.inScope : [],
              outOfScope: Array.isArray(step.outOfScope) ? step.outOfScope : [],
              constraints: Array.isArray(step.constraints) ? step.constraints : [],
              ambiguityProtocol: step.ambiguityProtocol || "stop-and-ask",
              autoInterruptOnViolation: Boolean(step.autoInterruptOnViolation),
            };
          }
          const spawned = await deps.startAgentRun(payload);
          const childRun = spawned?.run || spawned;
          result.childRunId = childRun.id;
          control.currentChild = { type: "cli-agent", id: childRun.id };
          await updateWorkflowRun(workflowRunId, { stepResults });

          const finalChild = await waitForCliRun(childRun.id, control, deps);
          result.output = finalChild?.logTail || "";
          result.status = finalChild?.status || "failed";
          result.error = finalChild?.error || null;

          const safeCwd = deps.resolveSafeCwd(finalChild?.cwd);
          if (safeCwd && finalChild?.workspaceBaseline) {
            try {
              const diff = await deps.computeWorkspaceDiff(
                safeCwd,
                finalChild.workspaceBaseline,
                finalChild.delegationContract,
                { includePatch: false },
              );
              result.diffSummary = formatDiffSummary(diff);
            } catch {
              result.diffSummary = "";
            }
          }
        } else {
          throw new Error(`Unsupported step type: ${step.type}`);
        }
      } catch (stepErr) {
        result.status = "failed";
        result.error = stepErr?.message || String(stepErr);
      } finally {
        result.endedAt = new Date().toISOString();
        control.currentChild = null;
      }

      if (control.stopped) {
        if (result.status === "running") result.status = "stopped";
        await updateWorkflowRun(workflowRunId, {
          status: "stopped",
          currentStepIndex: i,
          stepResults,
          endedAt: new Date().toISOString(),
        });
        return;
      }

      prevOutput = result.output || "";
      prevDiff = result.diffSummary || "";
      prevError = result.error || "";
      prevStatus = result.status || "";

      await updateWorkflowRun(workflowRunId, { stepResults });

      const stepFailed = result.status !== "succeeded";
      if (stepFailed && step.onFailure !== "continue") {
        await updateWorkflowRun(workflowRunId, {
          status: result.status === "stopped" ? "stopped" : "failed",
          error: result.error || `Step "${result.name}" finished with status ${result.status}`,
          endedAt: new Date().toISOString(),
        });
        return;
      }
    }

    await updateWorkflowRun(workflowRunId, {
      status: "succeeded",
      endedAt: new Date().toISOString(),
    });
  } catch (err) {
    await updateWorkflowRun(workflowRunId, {
      status: "failed",
      error: err?.message || String(err),
      endedAt: new Date().toISOString(),
    });
  } finally {
    state.active.delete(workflowRunId);
  }
}

export async function startWorkflowRun(workflowId, { input = {}, triggerType = "manual", awaitCompletion = false } = {}, customDeps = null) {
  await ensureBootRecovery();
  const workflow = await getWorkflow(workflowId);
  if (!workflow) throw new Error("Workflow not found");
  if (!Array.isArray(workflow.steps) || workflow.steps.length === 0) {
    throw new Error("Workflow has no steps");
  }

  const run = await createWorkflowRun({
    workflowId: workflow.id,
    workflowName: workflow.name,
    triggerType,
    status: "queued",
    input,
  });

  const deps = { ...getDefaultDeps(), ...(customDeps || {}) };
  const control = { stopped: false, currentChild: null };
  state.active.set(run.id, control);

  const execPromise = executeWorkflow(run.id, workflow, input, deps);
  if (awaitCompletion) {
    await execPromise;
    return await getWorkflowRun(run.id);
  }

  execPromise.catch(() => {});
  return run;
}

export async function stopWorkflowRun(workflowRunId, customDeps = null) {
  await ensureBootRecovery();
  const run = await getWorkflowRun(workflowRunId);
  if (!run) return null;

  const deps = { ...getDefaultDeps(), ...(customDeps || {}) };
  const control = state.active.get(workflowRunId);
  if (control) {
    control.stopped = true;
    const child = control.currentChild;
    if (child?.type === "model-agent") {
      await deps.stopModelAgentRun(child.id).catch(() => {});
    } else if (child?.type === "cli-agent") {
      await deps.stopAgentRun(child.id).catch(() => {});
    }
  }

  return await updateWorkflowRun(workflowRunId, {
    status: "stopped",
    endedAt: new Date().toISOString(),
  });
}

export async function listWorkflowRunsForUi(limit = 50) {
  await ensureBootRecovery();
  return listWorkflowRuns(limit);
}

export async function getWorkflowRunForUi(id) {
  await ensureBootRecovery();
  return getWorkflowRun(id);
}

export { deleteWorkflowRun };
