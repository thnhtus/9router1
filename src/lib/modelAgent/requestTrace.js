// Correlates each 9router chat request spawned by a model-agent run back to its parent run.
// The trace travels through AsyncLocalStorage set on the chat handler entry, so callers
// deeper in the pipeline (chatCore, usage stats) record without threading ids around.
import { AsyncLocalStorage } from "node:async_hooks";
import {
  appendModelAgentRequest, createChatModelAgentRun, incrementModelAgentTokens,
  sweepStaleChatModelAgentRuns, updateModelAgentRun,
} from "../db/repos/modelAgentRunsRepo.js";
import { redactDelegationText, redactStringArray } from "../agentRunner/redact.js";

const als = (globalThis.__modelAgentTraceAls ??= new AsyncLocalStorage());
const RUN_HEADER = "x-9r-model-agent-run";
const RUN_RE = /^mrun-[a-z0-9-]{1,80}$/i;

export function runWithModelAgentTrace(headers, fn) {
  const raw = typeof headers?.get === "function" ? headers.get(RUN_HEADER) : headers?.[RUN_HEADER];
  if (typeof raw !== "string" || !RUN_RE.test(raw)) return fn();
  return als.run({ runId: raw, startedAt: Date.now(), requestId: null, seq: 0 }, fn);
}

/** True when this client request is the self-call of a model-agent run. */
export function isModelAgentRunRequest(headers) {
  const raw = typeof headers?.get === "function" ? headers.get(RUN_HEADER) : headers?.[RUN_HEADER];
  return typeof raw === "string" && RUN_RE.test(raw);
}

/**
 * Runs a real chat request inside a trace whose run row is a lightweight observability
 * record (source "chat"), so the same begin/finish hooks fill in per-attempt detail.
 */
export function runInChatTrace(trace, fn) {
  const store = {
    runId: trace.runId,
    startedAt: Date.now(),
    requestId: null,
    seq: 0,
    autoTrack: true,
    settled: false,
    clearIdleTimer: trace.clearIdleTimer || null,
  };
  return als.run(store, async () => {
    try {
      const result = await fn();
      // Settle early-exit responses (e.g. invalid model, all accounts rate-limited)
      // that never reached chatCore's finishModelAgentRequest hook.
      if (!store.settled && result && typeof result.status === "number" && result.status >= 400) {
        finalizeChatRunFromAttempt(store.runId, {
          status: "failed",
          tokens: 0,
          error: `HTTP ${result.status}`,
        }, store);
      } else if (!store.settled && !store.requestId && (!result || typeof result.body?.getReader !== "function")) {
        finalizeChatRunFromAttempt(store.runId, { status: "succeeded", tokens: 0, error: "" }, store);
      }
      return result;
    } catch (err) {
      if (!store.settled) {
        finalizeChatRunFromAttempt(store.runId, {
          status: "failed",
          tokens: 0,
          error: err?.message || String(err),
        }, store);
      }
      throw err;
    }
  });
}

/** Opens a fresh request record for the current run and returns its id. */
export function beginModelAgentRequest(patch = {}) {
  const trace = als.getStore();
  if (!trace) return null;
  trace.seq += 1;
  trace.requestId = `${trace.runId}-r${trace.seq}`;
  trace.requestStartedAt = Date.now();
  appendModelAgentRequest(trace.runId, {
    id: trace.requestId,
    model: patch.model || "",
    provider: patch.provider || "",
    status: "pending",
    tokens: 0,
    latencyMs: 0,
    error: "",
    at: new Date().toISOString(),
    ...patch,
  }).catch(() => {});
  return trace.requestId;
}

/** Merges the outcome of the current request (success/failure) into its record. */
export function settleModelAgentRequest(patch = {}) {
  const trace = als.getStore();
  if (!trace || !trace.requestId) return null;
  const id = trace.requestId;
  appendModelAgentRequest(trace.runId, {
    id,
    ...patch,
    at: patch.at || new Date().toISOString(),
  }).catch(() => {});
  return id;
}

export function finishModelAgentRequest(patch = {}) {
  const trace = als.getStore();
  if (!trace || !trace.requestId) return null;
  const status = patch.status || "succeeded";
  const settled = settleModelAgentRequest({
    status,
    tokens: patch.tokens || 0,
    latencyMs: Math.max(0, Date.now() - (trace.requestStartedAt || Date.now())),
    error: patch.error || "",
    ...patch,
  });
  trace.requestId = null;
  trace.requestStartedAt = null;
  // Auto-tracked chat runs have no runner loop: settle the run from its last attempt,
  // accumulating tokens so a combo's members add up to the request total.
  if (trace.autoTrack) {
    trace.settled = true;
    finalizeChatRunFromAttempt(trace.runId, { status, tokens: patch.tokens || 0, error: patch.error || "" }, trace);
  }
  return settled;
}

function finalizeChatRunFromAttempt(runId, { status, tokens, error }, traceStore) {
  const failed = status === "failed" || status === "interrupted";
  if (traceStore) traceStore.settled = true;
  if (!failed) traceStore?.clearIdleTimer?.();
  incrementModelAgentTokens(runId, tokens).catch(() => {});
  updateModelAgentRun(runId, {
    status: failed ? "failed" : "succeeded",
    endedAt: new Date().toISOString(),
    ...(failed && error ? { error: String(error).slice(0, 2000) } : {}),
  }).catch(() => {});
}

export function markModelAgentRequestProvider({ provider, model }) {
  const trace = als.getStore();
  if (!trace || !trace.requestId) return;
  appendModelAgentRequest(trace.runId, {
    id: trace.requestId,
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    at: new Date().toISOString(),
  }).catch(() => {});
}

export const getModelAgentTrace = () => als.getStore();

export function attachRunDelegationMeta(scanEntry) {
  const trace = als.getStore();
  if (!trace?.runId || !scanEntry) return;
  try {
    const delegationSummary = {
      scanId: scanEntry.id || null,
      status: scanEntry.status || "clean",
      toolCallCount: Number(scanEntry.toolCallCount || 0),
      toolResultCount: Number(scanEntry.toolResultCount || 0),
      errorResultCount: Number(scanEntry.errorResultCount || 0),
      maxErrorStreak: Number(scanEntry.maxErrorStreak || 0),
      toolsUsed: Array.isArray(scanEntry.toolsUsed) ? scanEntry.toolsUsed.slice(0, 10) : [],
      mutatingFiles: redactStringArray(scanEntry.mutatingFiles || []).slice(0, 20),
      sensitiveHits: redactStringArray(scanEntry.sensitiveHits || []).slice(0, 10),
      alerts: Array.isArray(scanEntry.alerts)
        ? scanEntry.alerts.map((a) => ({
            alertType: a.alertType,
            severity: a.severity,
            summary: redactDelegationText(a.summary || ""),
            affectedTargets: redactStringArray(a.affectedTargets || []),
          }))
        : [],
      interventions: scanEntry.interventions && typeof scanEntry.interventions === "object"
        ? {
            nudged: Boolean(scanEntry.interventions.nudged),
            escalated: Boolean(scanEntry.interventions.escalated),
            escalationTarget: scanEntry.interventions.escalationTarget
              ? redactDelegationText(String(scanEntry.interventions.escalationTarget))
              : null,
            reason: scanEntry.interventions.reason ? String(scanEntry.interventions.reason) : null,
          }
        : null,
      updatedAt: new Date().toISOString(),
    };
    updateModelAgentRun(trace.runId, {
      delegationStatus: scanEntry.status || null,
      delegationSummary,
    }).catch(() => {});
  } catch {}
}

export function attachRunRiskMeta(riskMeta) {
  const trace = als.getStore();
  if (!trace?.runId || !riskMeta) return;
  try {
    updateModelAgentRun(trace.runId, {
      riskMeta: { ...riskMeta, updatedAt: new Date().toISOString() },
    }).catch(() => {});
  } catch {}
}

const CHAT_RUN_IDLE_MS = 15 * 60 * 1000;
const PROCESS_BOOT_ISO = new Date().toISOString();
let chatBootSweepDone = false;

/**
 * Creates the run row for an auto-tracked chat request. Resolves to null when the row
 * could not be created so callers always fall back to an untracked request.
 */
export async function beginChatAutoTrack({ model, prompt, endpoint = "", routeModel = "" }) {
  if (!chatBootSweepDone) {
    chatBootSweepDone = true;
    await sweepStaleChatModelAgentRuns(PROCESS_BOOT_ISO).catch(() => {});
  }
  const runId = `mrun-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await createChatModelAgentRun({ id: runId, model, prompt, endpoint, routeModel });
  } catch {
    return null;
  }
  // A request that dies before chatCore reports back (no credentials, client abort)
  // would otherwise sit at "running" forever; idle runs are swept after the timeout.
  const timer = setTimeout(() => {
    updateModelAgentRun(runId, { status: "interrupted", endedAt: new Date().toISOString() }).catch(() => {});
  }, CHAT_RUN_IDLE_MS);
  timer.unref?.();
  return { runId, clearIdleTimer: () => clearTimeout(timer) };
}
