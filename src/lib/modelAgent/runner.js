import {
  createModelAgentRun, getModelAgentRun, listModelAgentRuns, updateModelAgentRun,
  appendModelAgentOutput, markInterruptedModelAgentRuns, deleteModelAgentRun,
} from "../db/repos/modelAgentRunsRepo.js";

const DEFAULT_MAX_CONCURRENCY = 3;
const DEFAULT_TIMEOUT_MS = 3 * 60 * 1000;
const MAX_PROMPT_CHARS = 32000;

if (!global._modelAgentState) {
  global._modelAgentState = { running: new Map(), queue: [], bootRecovered: false };
}
const state = global._modelAgentState;

const newId = () => `mrun-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function maxConcurrency() {
  const n = Number(process.env.MODEL_AGENT_MAX_CONCURRENCY);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), 16) : DEFAULT_MAX_CONCURRENCY;
}

function timeoutMs() {
  const n = Number(process.env.MODEL_AGENT_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 5000 ? n : DEFAULT_TIMEOUT_MS;
}

async function localKey() {
  const { getApiKeys } = await import("@/lib/localDb.js");
  const active = ((await getApiKeys()) || []).filter((k) => k?.isActive !== false);
  return (active.find((k) => !k?.access?.restricted) || active[0])?.key || null;
}

async function ensureBootRecovery() {
  if (state.bootRecovered) return;
  state.bootRecovered = true;
  await markInterruptedModelAgentRuns();
}

/** Stream one chat completion from 9router itself and append deltas as they arrive. */
async function executeRun(runId, { model, prompt, system }) {
  const entry = state.running.get(runId);
  const key = await localKey();
  const url = `http://127.0.0.1:${process.env.PORT || process.env.UPDATER_APP_PORT || 20127}/api/v1/chat/completions`;
  const messages = system ? [{ role: "system", content: system }, { role: "user", content: prompt }] : [{ role: "user", content: prompt }];
  const headers = { "Content-Type": "application/json", "x-9r-model-agent-run": runId };
  if (key) headers.Authorization = `Bearer ${key}`;

  await updateModelAgentRun(runId, { status: "running", startedAt: new Date().toISOString() });

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ model, messages, stream: true, stream_options: { include_usage: true } }),
    signal: entry?.controller?.signal,
  });

  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 2000);
    throw new Error(`Upstream ${res.status}: ${text || res.statusText}`);
  }

  if (!res.body || !res.headers.get("content-type")?.includes("event-stream")) {
    const json = await res.json();
    const text = json?.choices?.[0]?.message?.content || "";
    await appendModelAgentOutput(runId, text);
    await updateModelAgentRun(runId, { tokensTotal: json?.usage?.total_tokens || 0 });
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let tokens = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let json;
      try { json = JSON.parse(data); } catch { continue; }
      const delta = json?.choices?.[0]?.delta?.content;
      if (delta) await appendModelAgentOutput(runId, delta);
      if (json?.usage?.total_tokens) tokens = json.usage.total_tokens;
    }
  }
  if (tokens) await updateModelAgentRun(runId, { tokensTotal: tokens });
}

async function runOne(job) {
  const { runId } = job;
  const controller = new AbortController();
  const timeout = timeoutMs();
  const timer = setTimeout(() => controller.abort(new Error(`Timed out after ${Math.round(timeout / 1000)}s`)), timeout);
  state.running.set(runId, { controller, timer });
  try {
    await executeRun(runId, job);
    await updateModelAgentRun(runId, { status: "succeeded", endedAt: new Date().toISOString() });
  } catch (err) {
    const aborted = controller.signal.aborted;
    const message = String(err?.message || err);
    await updateModelAgentRun(runId, {
      status: aborted ? "failed" : "failed",
      error: message.slice(0, 2000),
      endedAt: new Date().toISOString(),
    });
  } finally {
    clearTimeout(timer);
    state.running.delete(runId);
    drainQueue();
  }
}

function drainQueue() {
  while (state.running.size < maxConcurrency() && state.queue.length) {
    const job = state.queue.shift();
    runOne(job);
  }
}

export async function startModelAgentRun({ model, prompt, system }) {
  await ensureBootRecovery();
  if (!model || typeof model !== "string") throw new Error("model is required");
  if (!prompt || typeof prompt !== "string") throw new Error("prompt is required");
  if (prompt.length > MAX_PROMPT_CHARS) throw new Error(`prompt exceeds ${MAX_PROMPT_CHARS} characters`);

  const id = newId();
  await createModelAgentRun({ id, model, prompt });
  state.queue.push({ runId: id, model, prompt, system });
  drainQueue();
  return getModelAgentRun(id);
}

export async function stopModelAgentRun(id) {
  const short = String(id).replace(/^mrun-/, "");
  const full = state.running.has(id) ? id : `mrun-${short}`;
  const entry = state.running.get(full);
  if (entry) {
    entry.controller.abort(new Error("Stopped by user"));
    await updateModelAgentRun(full, { status: "stopped", endedAt: new Date().toISOString() });
    return getModelAgentRun(full);
  }
  state.queue = state.queue.filter((j) => j.runId !== id);
  const run = await getModelAgentRun(id);
  if (run && (run.status === "queued" || run.status === "running")) {
    return updateModelAgentRun(id, { status: "stopped", endedAt: new Date().toISOString() });
  }
  return run;
}

export async function getModelAgentRunById(id) {
  return getModelAgentRun(id);
}

export async function listModelAgentRunsForUi(limit = 50) {
  await ensureBootRecovery();
  return listModelAgentRuns({ limit });
}

export function modelAgentStats() {
  return { running: state.running.size, queued: state.queue.length, maxConcurrency: maxConcurrency(), timeoutMs: timeoutMs() };
}

export { deleteModelAgentRun };
