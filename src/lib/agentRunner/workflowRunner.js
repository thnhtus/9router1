import {
  getWorkflow,
  getWorkflowRun,
  createWorkflowRun,
  updateWorkflowRun,
  listWorkflowRuns,
  deleteWorkflowRun,
  markInterruptedWorkflowRuns,
  hasActiveWorkflowRun,
  countActiveWorkflowRuns,
  setWorkflowRunMeta,
  pruneWorkflowRuns,
} from "../db/repos/agentWorkflowsRepo.js";
import { createTriggerEvent, pruneTriggerEvents } from "../db/repos/agentWorkflowEventsRepo.js";
import { startModelAgentRun, getModelAgentRunById, stopModelAgentRun } from "../modelAgent/runner.js";
import * as cliRunner from "./runner.js";
import { computeWorkspaceDiff } from "./workspaceGuard.js";
import {
  WORKFLOW_DEFAULTS,
  WORKFLOW_RUN_STATUSES,
  WORKFLOW_STEP_STATUSES,
  WORKFLOW_TRIGGER_OUTCOMES,
  ACTIVE_WORKFLOW_RUN_STATUSES,
  capText,
  clampInt,
  isTransientWorkflowError,
  isNonRetryableWorkflowError,
} from "./workflowConfig.js";

export const WORKFLOW_TRIGGERS = ["manual", "webhook", "combo-fail", "task-done", "delegation-alert", "chat-message", "schedule"];

const ACTIVE_MODEL_STATUSES = new Set(["queued", "running"]);
const ACTIVE_CLI_STATUSES = new Set(["queued", "running", "soft_interrupting"]);
const POLL_INTERVAL_MS = WORKFLOW_DEFAULTS.pollMs;

if (!global._agentWorkflowState) {
  global._agentWorkflowState = { active: new Map(), bootRecovered: false };
}
const state = global._agentWorkflowState;

async function ensureBootRecovery() {
  if (state.bootRecovered) return;
  state.bootRecovered = true;
  try { await markInterruptedWorkflowRuns(); } catch { /* fail-open */ }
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
  return capText([header, ...lines].join("\n"));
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

async function waitForModelRun(runId, control, deps, deadlineMs) {
  while (!control.stopped) {
    if (deadlineMs && Date.now() > deadlineMs) return { __timeout: true };
    const run = await deps.getModelAgentRunById(runId);
    if (!run) throw new Error(`Model agent run ${runId} disappeared`);
    if (!ACTIVE_MODEL_STATUSES.has(run.status)) return run;
    await sleep(deps.pollMs ?? POLL_INTERVAL_MS);
  }
  return await deps.getModelAgentRunById(runId);
}

async function waitForCliRun(runId, control, deps, deadlineMs) {
  while (!control.stopped) {
    if (deadlineMs && Date.now() > deadlineMs) return { __timeout: true };
    const run = await deps.getAgentRun(runId);
    if (!run) throw new Error(`CLI agent run ${runId} disappeared`);
    if (!ACTIVE_CLI_STATUSES.has(run.status)) return run;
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

function normalizeError(err) {
  return capText(err?.message || String(err || "Unknown error"));
}

function makeStepResult(step, idx) {
  return {
    stepIndex: idx,
    stepId: step.id || `step-${idx + 1}`,
    name: step.name || `Step ${idx + 1}`,
    type: step.type,
    target: step.type === "model-agent" ? step.model : step.agent,
    status: WORKFLOW_STEP_STATUSES.PENDING,
    attempts: 0,
    maxAttempts: 1 + clampInt(step.retries ?? WORKFLOW_DEFAULTS.maxRetries, { min: 0, max: 2, fallback: WORKFLOW_DEFAULTS.maxRetries }),
    childRunId: null,
    output: "",
    diffSummary: "",
    error: null,
    startedAt: null,
    endedAt: null,
    durationMs: null,
  };
}

async function persistRun(workflowRunId, patch, workflow = null) {
  const run = await updateWorkflowRun(workflowRunId, patch);
  if (workflow?.id && patch?.status) {
    await setWorkflowRunMeta(workflow.id, { lastRunStatus: patch.status, ...(patch.endedAt ? {} : {}) }).catch(() => {});
  }
  return run;
}

async function finalizeRun(workflowRunId, workflow, patch) {
  const endedAt = patch.endedAt || new Date().toISOString();
  const final = await updateWorkflowRun(workflowRunId, { ...patch, endedAt });
  await setWorkflowRunMeta(workflow.id, { lastRunStatus: final?.status || patch.status }).catch(() => {});
  pruneWorkflowRuns().catch(() => {});
  pruneTriggerEvents().catch(() => {});
  return final;
}

async function executeStepOnce(step, result, ctx, control, deps, stepDeadlineMs) {
  const renderedPrompt = interpolateWorkflowTemplate(step.prompt, ctx);
  if (step.type === "model-agent") {
    const renderedSystem = step.system ? interpolateWorkflowTemplate(step.system, ctx) : undefined;
    const child = await deps.startModelAgentRun({ model: step.model, prompt: renderedPrompt, system: renderedSystem });
    result.childRunId = child.id;
    control.currentChild = { type: "model-agent", id: child.id };
    const finalChild = await waitForModelRun(child.id, control, deps, stepDeadlineMs);
    if (finalChild?.__timeout) {
      await deps.stopModelAgentRun?.(child.id).catch(() => {});
      return { status: WORKFLOW_STEP_STATUSES.TIMED_OUT, error: "Step timed out" };
    }
    if (control.stopped) return { status: WORKFLOW_STEP_STATUSES.STOPPED, error: result.error || "Stopped" };
    return {
      status: finalChild?.status === "succeeded" ? WORKFLOW_STEP_STATUSES.SUCCEEDED : (finalChild?.status === "stopped" ? WORKFLOW_STEP_STATUSES.STOPPED : WORKFLOW_STEP_STATUSES.FAILED),
      error: finalChild?.error ? capText(finalChild.error) : null,
      output: capText(finalChild?.output || ""),
    };
  }

  if (step.type === "cli-agent") {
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
        goal: String(renderedPrompt || "").slice(0, 4000),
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
    const finalChild = await waitForCliRun(childRun.id, control, deps, stepDeadlineMs);
    if (finalChild?.__timeout) {
      await deps.stopAgentRun?.(childRun.id).catch(() => {});
      return { status: WORKFLOW_STEP_STATUSES.TIMED_OUT, error: "Step timed out" };
    }
    if (control.stopped) return { status: WORKFLOW_STEP_STATUSES.STOPPED, error: result.error || "Stopped" };

    let diffSummary = "";
    const safeCwd = deps.resolveSafeCwd(finalChild?.cwd);
    if (safeCwd && finalChild?.workspaceBaseline) {
      try {
        const diff = await deps.computeWorkspaceDiff(safeCwd, finalChild.workspaceBaseline, finalChild.delegationContract, { includePatch: false });
        diffSummary = formatDiffSummary(diff);
      } catch { diffSummary = ""; }
    }
    return {
      status: finalChild?.status === "succeeded" ? WORKFLOW_STEP_STATUSES.SUCCEEDED : (finalChild?.status === "stopped" ? WORKFLOW_STEP_STATUSES.STOPPED : WORKFLOW_STEP_STATUSES.FAILED),
      error: finalChild?.error ? capText(finalChild.error) : null,
      output: capText(finalChild?.logTail || ""),
      diffSummary,
    };
  }

  throw new Error(`Unsupported step type: ${step.type}`);
}

async function executeWorkflow(workflowRunId, workflow, input, deps) {
  const control = state.active.get(workflowRunId) || { stopped: false, currentChild: null };
  state.active.set(workflowRunId, control);

  const steps = Array.isArray(workflow.steps) ? workflow.steps : [];
  const stepResults = steps.map((s, idx) => makeStepResult(s, idx));
  const runStartedAt = Date.now();
  const runDeadline = runStartedAt + clampInt(workflow.maxRunTimeoutMs ?? WORKFLOW_DEFAULTS.maxRunTimeoutMs, { min: 1000, max: 3_600_000, fallback: WORKFLOW_DEFAULTS.maxRunTimeoutMs });
  const workflowMaxRetries = clampInt(workflow.maxRetries ?? WORKFLOW_DEFAULTS.maxRetries, { min: 0, max: 2, fallback: WORKFLOW_DEFAULTS.maxRetries });

  await persistRun(workflowRunId, {
    status: WORKFLOW_RUN_STATUSES.RUNNING,
    startedAt: new Date().toISOString(),
    stepResults,
  }, workflow);

  let prevOutput = "";
  let prevDiff = "";
  let prevError = "";
  let prevStatus = "";

  try {
    for (let i = 0; i < steps.length; i++) {
      if (control.stopped) {
        await finalizeRun(workflowRunId, workflow, { status: WORKFLOW_RUN_STATUSES.STOPPED, currentStepIndex: i, stepResults, error: "Stopped by operator" });
        return;
      }
      if (Date.now() > runDeadline) {
        const r = stepResults[i];
        if (r && r.status === WORKFLOW_STEP_STATUSES.PENDING) { r.status = WORKFLOW_STEP_STATUSES.TIMED_OUT; r.error = "Workflow timed out"; r.endedAt = new Date().toISOString(); }
        await finalizeRun(workflowRunId, workflow, { status: WORKFLOW_RUN_STATUSES.TIMED_OUT, currentStepIndex: i, stepResults, error: "Workflow timed out" });
        return;
      }

      const step = steps[i];
      const result = stepResults[i];
      result.status = WORKFLOW_STEP_STATUSES.RUNNING;
      result.startedAt = result.startedAt || new Date().toISOString();
      const maxRetries = clampInt(step.retries ?? workflowMaxRetries, { min: 0, max: 2, fallback: workflowMaxRetries });
      result.maxAttempts = 1 + maxRetries;
      const stepTimeoutMs = clampInt(step.timeoutMs ?? workflow.maxStepTimeoutMs ?? WORKFLOW_DEFAULTS.maxStepTimeoutMs, { min: 1000, max: 900_000, fallback: WORKFLOW_DEFAULTS.maxStepTimeoutMs });

      await persistRun(workflowRunId, { currentStepIndex: i, stepResults }, workflow);

      let finalAttempt = null;
      for (let attempt = 1; attempt <= result.maxAttempts; attempt++) {
        if (control.stopped) {
          finalAttempt = { status: WORKFLOW_STEP_STATUSES.STOPPED, error: "Stopped by operator" };
          break;
        }
        if (Date.now() > runDeadline) {
          finalAttempt = { status: WORKFLOW_STEP_STATUSES.TIMED_OUT, error: "Workflow timed out" };
          break;
        }
        result.attempts = attempt;
        const stepDeadline = Math.min(runDeadline, Date.now() + stepTimeoutMs);
        const ctx = { input, prevOutput, prevDiff, prevError, prevStatus, stepResults };
        try {
          finalAttempt = await executeStepOnce(step, result, ctx, control, deps, stepDeadline);
        } catch (err) {
          finalAttempt = { status: WORKFLOW_STEP_STATUSES.FAILED, error: normalizeError(err) };
        } finally {
          control.currentChild = null;
        }

        // timeout from wait loop
        if (finalAttempt?.__timeout) finalAttempt = { status: WORKFLOW_STEP_STATUSES.TIMED_OUT, error: "Step timed out" };

        if (finalAttempt.status === WORKFLOW_STEP_STATUSES.SUCCEEDED) break;
        if (finalAttempt.status === WORKFLOW_STEP_STATUSES.STOPPED) break;
        if (control.stopped) { finalAttempt.status = WORKFLOW_STEP_STATUSES.STOPPED; break; }

        const retryable = finalAttempt.status === WORKFLOW_STEP_STATUSES.TIMED_OUT || isTransientWorkflowError(finalAttempt.error);
        const nonRetryable = isNonRetryableWorkflowError(finalAttempt.error);
        const hasMore = attempt < result.maxAttempts;
        const withinRunBudget = Date.now() < runDeadline;
        if (!(retryable && !nonRetryable && hasMore && withinRunBudget)) break;
        // brief backoff before retry
        await sleep(Math.min(1000 * attempt, 2000));
      }

      result.status = finalAttempt?.status || WORKFLOW_STEP_STATUSES.FAILED;
      result.error = finalAttempt?.error ? capText(finalAttempt.error) : null;
      result.output = capText(finalAttempt?.output || result.output || "");
      result.diffSummary = capText(finalAttempt?.diffSummary || result.diffSummary || "");
      result.endedAt = new Date().toISOString();
      result.durationMs = result.startedAt ? Math.max(0, new Date(result.endedAt).getTime() - new Date(result.startedAt).getTime()) : null;
      if (control.stopped && result.status === WORKFLOW_STEP_STATUSES.RUNNING) result.status = WORKFLOW_STEP_STATUSES.STOPPED;

      prevOutput = result.output || "";
      prevDiff = result.diffSummary || "";
      prevError = result.error || "";
      prevStatus = result.status || "";

      const totalAttempts = stepResults.reduce((n, s) => n + (Number(s.attempts) || 0), 0);
      await persistRun(workflowRunId, { currentStepIndex: i, stepResults, attemptCount: totalAttempts }, workflow);

      if (control.stopped || result.status === WORKFLOW_STEP_STATUSES.STOPPED) {
        await finalizeRun(workflowRunId, workflow, { status: WORKFLOW_RUN_STATUSES.STOPPED, currentStepIndex: i, stepResults, attemptCount: totalAttempts, error: result.error || "Stopped by operator" });
        return;
      }

      if (result.status === WORKFLOW_STEP_STATUSES.TIMED_OUT) {
        if (step.onFailure === "continue") {
          // continue to next step, but mark run failed at end? keep failure semantics simple: continue means continue.
        } else {
          await finalizeRun(workflowRunId, workflow, { status: WORKFLOW_RUN_STATUSES.TIMED_OUT, currentStepIndex: i, stepResults, attemptCount: totalAttempts, error: result.error || `Step "${result.name}" timed out` });
          return;
        }
      }

      const stepFailed = ![WORKFLOW_STEP_STATUSES.SUCCEEDED].includes(result.status);
      if (stepFailed && step.onFailure !== "continue") {
        const status = result.status === WORKFLOW_STEP_STATUSES.TIMED_OUT ? WORKFLOW_RUN_STATUSES.TIMED_OUT : WORKFLOW_RUN_STATUSES.FAILED;
        await finalizeRun(workflowRunId, workflow, {
          status,
          currentStepIndex: i,
          stepResults,
          attemptCount: totalAttempts,
          error: result.error || `Step "${result.name}" finished with status ${result.status}`,
        });
        return;
      }
    }

    const totalAttempts = stepResults.reduce((n, s) => n + (Number(s.attempts) || 0), 0);
    const anyFailed = stepResults.some((s) => ![WORKFLOW_STEP_STATUSES.SUCCEEDED, WORKFLOW_STEP_STATUSES.SKIPPED].includes(s.status) && s.status !== WORKFLOW_STEP_STATUSES.PENDING);
    const anyTimedOut = stepResults.some((s) => s.status === WORKFLOW_STEP_STATUSES.TIMED_OUT);
    await finalizeRun(workflowRunId, workflow, {
      status: anyFailed ? (anyTimedOut ? WORKFLOW_RUN_STATUSES.TIMED_OUT : WORKFLOW_RUN_STATUSES.FAILED) : WORKFLOW_RUN_STATUSES.SUCCEEDED,
      stepResults,
      attemptCount: totalAttempts,
      error: anyFailed ? (stepResults.find((s) => s.error)?.error || "One or more steps failed") : null,
    });
  } catch (err) {
    const totalAttempts = stepResults.reduce((n, s) => n + (Number(s.attempts) || 0), 0);
    await finalizeRun(workflowRunId, workflow, {
      status: WORKFLOW_RUN_STATUSES.FAILED,
      stepResults,
      attemptCount: totalAttempts,
      error: normalizeError(err),
    });
  } finally {
    state.active.delete(workflowRunId);
  }
}

export async function startWorkflowRun(workflowId, { input = {}, triggerType = "manual", awaitCompletion = false, triggerEventId = null } = {}, customDeps = null) {
  await ensureBootRecovery();
  const workflow = await getWorkflow(workflowId);
  if (!workflow) throw new Error("Workflow not found");
  if (!Array.isArray(workflow.steps) || workflow.steps.length === 0) {
    throw new Error("Workflow has no steps");
  }

  // dedupe: same workflow already active
  if (await hasActiveWorkflowRun(workflow.id)) {
    const skipped = await createWorkflowRun({
      workflowId: workflow.id,
      workflowName: workflow.name,
      triggerType,
      triggerEventId,
      status: WORKFLOW_RUN_STATUSES.SKIPPED,
      skipReason: WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_ALREADY_RUNNING,
      input,
      error: "Workflow already has an active run",
      endedAt: new Date().toISOString(),
    });
    await setWorkflowRunMeta(workflow.id, { lastRunStatus: skipped.status }).catch(() => {});
    return skipped;
  }

  // global concurrency cap
  const activeCount = await countActiveWorkflowRuns();
  if (activeCount >= WORKFLOW_DEFAULTS.globalConcurrency) {
    const skipped = await createWorkflowRun({
      workflowId: workflow.id,
      workflowName: workflow.name,
      triggerType,
      triggerEventId,
      status: WORKFLOW_RUN_STATUSES.SKIPPED,
      skipReason: WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_CONCURRENCY_LIMIT,
      input,
      error: `Global workflow concurrency cap reached (${WORKFLOW_DEFAULTS.globalConcurrency})`,
      endedAt: new Date().toISOString(),
    });
    await setWorkflowRunMeta(workflow.id, { lastRunStatus: skipped.status }).catch(() => {});
    return skipped;
  }

  const run = await createWorkflowRun({
    workflowId: workflow.id,
    workflowName: workflow.name,
    triggerType,
    triggerEventId,
    status: WORKFLOW_RUN_STATUSES.QUEUED,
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
    status: WORKFLOW_RUN_STATUSES.STOPPED,
    endedAt: new Date().toISOString(),
  });
}

export async function listWorkflowRunsForUi(limit = 50, filters = {}) {
  await ensureBootRecovery();
  return listWorkflowRuns(limit, filters);
}

export async function getWorkflowRunForUi(id) {
  await ensureBootRecovery();
  return getWorkflowRun(id);
}

export { deleteWorkflowRun };
