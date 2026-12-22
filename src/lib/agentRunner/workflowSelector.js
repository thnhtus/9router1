// LLM-based workflow selector for `chat-message` automations.
//
// A workflow that has `autoSelect: true` is NOT fired by keyword/chatFilter matching.
// Instead it joins a candidate pool; when the user sends a normal chat message, one small
// model call picks the single best-fitting workflow from that pool (or none), honouring
// per-workflow cooldowns. Selection failures never break the chat request: they return null.

import { listWorkflows, setWorkflowLastFiredAt, setWorkflowRunMeta } from "../db/repos/agentWorkflowsRepo.js";
import { startWorkflowRun } from "./workflowRunner.js";
import { WORKFLOW_TRIGGER_OUTCOMES, summarizeTriggerInput } from "./workflowConfig.js";

const SELECT_TIMEOUT_MS = 6000;
const FALLBACK_MODEL = "free-tier-rouding";

export function selectorModel() {
  const m = String(process.env.CHAT_WORKFLOW_SELECTOR_MODEL || "").trim();
  return m || FALLBACK_MODEL;
}

function isCoolingDown(wf, now = Date.now()) {
  const cooldownMs = Number(wf.cooldownSeconds || 0) * 1000;
  if (!wf.lastFiredAt || cooldownMs <= 0) return false;
  const last = Date.parse(wf.lastFiredAt);
  return Number.isFinite(last) && now - last < cooldownMs;
}

/** Enabled chat-message workflows that opted into auto-selection and are not cooling down. */
export function autoSelectCandidates(workflows, now = Date.now()) {
  return (Array.isArray(workflows) ? workflows : []).filter(
    (wf) => wf?.enabled && wf.triggerType === "chat-message" && wf.autoSelect && !isCoolingDown(wf, now),
  );
}

function catalogFor(candidates) {
  return candidates.map((wf, i) => ({
    index: i + 1,
    name: wf.name,
    description: String(wf.description || "").slice(0, 400),
    keywordHint: wf.chatFilter || "",
    firstStep: {
      name: wf.steps?.[0]?.name || "",
      type: wf.steps?.[0]?.type || "",
      prompt: String(wf.steps?.[0]?.prompt || "").slice(0, 300),
    },
  }));
}

const SELECTOR_SYSTEM = [
  "You are a request router for a coding agent.",
  "You are given the user's latest message and a catalog of candidate workflows.",
  "Pick the SINGLE workflow whose purpose best fits what the user is asking for.",
  "Reply with JSON only, no prose, no code fences:",
  '{"index": <catalog index>} when one fits, or {"index": 0} when none fits or the fit is weak.',
].join("\n");

async function localApiKey() {
  try {
    const { getApiKeys } = await import("@/lib/localDb.js");
    const active = ((await getApiKeys()) || []).filter((k) => k?.isActive !== false);
    return (active.find((k) => !k?.access?.restricted) || active[0])?.key || null;
  } catch {
    return null;
  }
}

function selfBaseUrl() {
  const port = process.env.PORT || process.env.UPDATER_APP_PORT || 20127;
  return `http://127.0.0.1:${port}`;
}

async function askModel(text, candidates, model) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("selector timeout")), SELECT_TIMEOUT_MS);
  try {
    const headers = {
      "Content-Type": "application/json",
      "x-9r-workflow-select": "1",
    };
    const key = await localApiKey();
    if (key) headers.Authorization = `Bearer ${key}`;
    const res = await fetch(`${selfBaseUrl()}/api/v1/chat/completions`, {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        stream: false,
        temperature: 0,
        messages: [
          { role: "system", content: SELECTOR_SYSTEM },
          { role: "user", content: `Catalog:\n${JSON.stringify(catalogFor(candidates), null, 2)}\n\nUser message:\n${String(text).slice(0, 4000)}` },
        ],
      }),
    });
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    const content = json?.choices?.[0]?.message?.content;
    if (!content) return null;
    const match = String(content).match(/\{[\s\S]*\}/);
    if (!match) return null;
    const parsed = JSON.parse(match[0]);
    const idx = Number(parsed?.index);
    if (!Number.isInteger(idx) || idx < 1 || idx > candidates.length) return null;
    return candidates[idx - 1];
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Pick the best auto-select workflow for this message, or null. */
export async function pickWorkflowForText(text, { model = selectorModel(), workflows = null } = {}) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return null;
  const pool = autoSelectCandidates(workflows || (await listWorkflows()));
  if (pool.length === 0) return null;
  if (pool.length === 1) return pool[0];
  return askModel(trimmed, pool, model);
}

/**
 * Chat-message auto-select entry point used by fireAgentAutomation.
 * Never throws; returns a result record shaped like the filter-based ones.
 */
export async function fireAutoSelectWorkflow(payload = {}, deps = null) {
  const d = deps || {};
  const list = d.listWorkflows || listWorkflows;
  const start = d.startWorkflowRun || startWorkflowRun;
  const stamp = d.setWorkflowLastFiredAt || setWorkflowLastFiredAt;
  const pick = d.pickWorkflowForText || pickWorkflowForText;
  const canStartWorkflowRun = d.canStartWorkflowRun || (async () => ({ ok: true }));
  const recordEvent = d.recordEvent || (async () => null);
  const inputSummary = d.inputSummary || summarizeTriggerInput(payload);

  try {
    const workflows = await list();
    const wf = await pick(payload.text ?? payload.input ?? "", { workflows });
    if (!wf) {
      await recordEvent({ workflowId: null, workflowName: null, triggerType: "chat-message", outcome: WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_NO_MATCH, reason: "No auto-select workflow matched", inputSummary });
      return { kind: "workflow", fired: false, autoSelected: true, reason: "no-match", outcome: WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_NO_MATCH };
    }

    const gate = await canStartWorkflowRun(wf);
    if (!gate.ok) {
      await recordEvent({ workflowId: wf.id, workflowName: wf.name, triggerType: "chat-message", outcome: gate.outcome, reason: gate.reason, inputSummary });
      return { id: wf.id, name: wf.name, kind: "workflow", fired: false, autoSelected: true, reason: gate.reason, outcome: gate.outcome };
    }

    const run = await start(wf.id, {
      input: { text: payload.text ?? payload.input ?? "", model: payload.model || "", sessionId: payload.sessionId || "" },
      triggerType: "chat-message",
    });
    await stamp(wf.id, new Date().toISOString());
    await setWorkflowRunMeta(wf.id, { lastRunStatus: run?.status || "queued", lastFiredAt: new Date().toISOString() }).catch(() => {});
    await recordEvent({ workflowId: wf.id, workflowName: wf.name, triggerType: "chat-message", outcome: WORKFLOW_TRIGGER_OUTCOMES.FIRED, reason: "Auto-selected workflow fired", runId: run?.id || null, inputSummary });
    return { id: wf.id, name: wf.name, kind: "workflow", fired: true, autoSelected: true, workflowRunId: run.id, outcome: WORKFLOW_TRIGGER_OUTCOMES.FIRED };
  } catch (err) {
    return { kind: "workflow", fired: false, autoSelected: true, reason: String(err?.message || err), outcome: WORKFLOW_TRIGGER_OUTCOMES.FAILED };
  }
}
