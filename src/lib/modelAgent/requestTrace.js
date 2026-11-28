// Correlates each 9router chat request spawned by a model-agent run back to its parent run.
// The trace travels through AsyncLocalStorage set on the chat handler entry, so callers
// deeper in the pipeline (chatCore, usage stats) record without threading ids around.
import { AsyncLocalStorage } from "node:async_hooks";
import { appendModelAgentRequest } from "../db/repos/modelAgentRunsRepo.js";

const als = (globalThis.__modelAgentTraceAls ??= new AsyncLocalStorage());
const RUN_HEADER = "x-9r-model-agent-run";
const RUN_RE = /^mrun-[a-z0-9-]{1,80}$/i;

export function runWithModelAgentTrace(headers, fn) {
  const raw = typeof headers?.get === "function" ? headers.get(RUN_HEADER) : headers?.[RUN_HEADER];
  if (typeof raw !== "string" || !RUN_RE.test(raw)) return fn();
  return als.run({ runId: raw, startedAt: Date.now(), requestId: null, seq: 0 }, fn);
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
  const settled = settleModelAgentRequest({
    status: patch.status || "succeeded",
    tokens: patch.tokens || 0,
    latencyMs: Math.max(0, Date.now() - (trace.requestStartedAt || Date.now())),
    error: patch.error || "",
    ...patch,
  });
  trace.requestId = null;
  trace.requestStartedAt = null;
  return settled;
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
