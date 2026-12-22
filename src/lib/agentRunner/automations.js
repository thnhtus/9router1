import { listAutomations, setLastFiredAt } from "../db/repos/agentAutomationsRepo.js";
import { listWorkflows, setWorkflowLastFiredAt, setWorkflowRunMeta, hasActiveWorkflowRun, countActiveWorkflowRuns } from "../db/repos/agentWorkflowsRepo.js";
import { createTriggerEvent } from "../db/repos/agentWorkflowEventsRepo.js";
import { startAgentRun } from "./runner.js";
import { startWorkflowRun } from "./workflowRunner.js";
import { fireAutoSelectWorkflow } from "./workflowSelector.js";
import { WORKFLOW_DEFAULTS, WORKFLOW_TRIGGER_OUTCOMES, summarizeTriggerInput } from "./workflowConfig.js";

export const AUTOMATION_TRIGGERS = ["webhook", "combo-fail", "task-done", "delegation-alert", "chat-message", "schedule"];

export function matchesChatFilter(filter, text) {
  const f = String(filter || "").trim();
  if (!f) return true;
  const target = String(text || "");
  if (f.startsWith("/") && f.lastIndexOf("/") > 0) {
    const lastSlash = f.lastIndexOf("/");
    const pattern = f.slice(1, lastSlash);
    const flags = f.slice(lastSlash + 1);
    try {
      return new RegExp(pattern, flags).test(target);
    } catch {
      // fall back to substring match if regex is invalid
    }
  }
  return target.toLowerCase().includes(f.toLowerCase());
}

// Fill {key} placeholders from the event payload; unknown keys become empty strings.
function fillPrompt(prompt, payload) {
  return String(prompt).replace(/\{(\w+)\}/g, (_, key) => (payload[key] == null ? "" : String(payload[key])));
}

async function recordEventSafe(data) {
  try { const fn = data?._createTriggerEvent || createTriggerEvent; const { _createTriggerEvent, ...rest } = data || {}; return await fn(rest); } catch { return null; }
}

function makeResult(base, extra = {}) {
  return { ...base, ...extra };
}

async function canStartWorkflowRun(wf, deps = {}) {
  const _hasActiveWorkflowRun = deps.hasActiveWorkflowRun || hasActiveWorkflowRun;
  const _countActiveWorkflowRuns = deps.countActiveWorkflowRuns || countActiveWorkflowRuns;
  if (await _hasActiveWorkflowRun(wf.id)) {
    return { ok: false, outcome: WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_ALREADY_RUNNING, reason: "Workflow already has an active run" };
  }
  const active = await _countActiveWorkflowRuns();
  if (active >= WORKFLOW_DEFAULTS.globalConcurrency) {
    return { ok: false, outcome: WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_CONCURRENCY_LIMIT, reason: `Global workflow concurrency cap reached (${WORKFLOW_DEFAULTS.globalConcurrency})` };
  }
  return { ok: true };
}

/**
 * Fire all enabled automations registered for a trigger. Cooldown is per automation and
 * checked before spawning. Failures are recorded per automation but never propagate:
 * an auto-fix hook must never break the request path that triggered it.
 */
export async function fireAgentAutomation(triggerType, payload = {}, deps = null) {
  if (!AUTOMATION_TRIGGERS.includes(triggerType)) return [];
  const d = deps || {};
  const _listAutomations = d.listAutomations || listAutomations;
  const _setLastFiredAt = d.setLastFiredAt || setLastFiredAt;
  const _listWorkflows = d.listWorkflows || listWorkflows;
  const _setWorkflowLastFiredAt = d.setWorkflowLastFiredAt || setWorkflowLastFiredAt;
  const _setWorkflowRunMeta = d.setWorkflowRunMeta || setWorkflowRunMeta;
  const _hasActiveWorkflowRun = d.hasActiveWorkflowRun || hasActiveWorkflowRun;
  const _countActiveWorkflowRuns = d.countActiveWorkflowRuns || countActiveWorkflowRuns;
  const _createTriggerEvent = d.createTriggerEvent || createTriggerEvent;
  const _startAgentRun = d.startAgentRun || startAgentRun;
  const _startWorkflowRun = d.startWorkflowRun || startWorkflowRun;
  const _fireAutoSelectWorkflow = d.fireAutoSelectWorkflow || fireAutoSelectWorkflow;

  const automations = await _listAutomations();
  const results = [];
  const inputSummary = summarizeTriggerInput(payload);

  for (const auto of automations) {
    if (!auto.enabled || auto.triggerType !== triggerType) continue;
    const cooldownMs = (Number(auto.cooldownSeconds) || 0) * 1000;
    if (auto.lastFiredAt && cooldownMs > 0 && Date.now() - Date.parse(auto.lastFiredAt) < cooldownMs) {
      results.push(makeResult({ id: auto.id, name: auto.name, fired: false, reason: "cooldown", outcome: WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_COOLDOWN }));
      continue;
    }
    try {
      await _setLastFiredAt(auto.id, new Date().toISOString());
      const run = await _startAgentRun({
        provider: auto.agent,
        prompt: fillPrompt(auto.prompt, payload),
        cwd: auto.cwd || undefined,
      });
      results.push(makeResult({ id: auto.id, name: auto.name, fired: true, runId: run.id, outcome: WORKFLOW_TRIGGER_OUTCOMES.FIRED }));
    } catch (err) {
      results.push(makeResult({ id: auto.id, name: auto.name, fired: false, reason: err.message, outcome: WORKFLOW_TRIGGER_OUTCOMES.FAILED }));
    }
  }

  const workflows = await _listWorkflows();
  const autoSelect = workflows.filter((wf) => wf?.autoSelect && wf.triggerType === triggerType && wf.enabled);

  for (const wf of workflows) {
    if (wf.triggerType !== triggerType) continue;
    if (!wf.enabled) {
      await (d.recordEventSafe || recordEventSafe)({ workflowId: wf.id, workflowName: wf.name, triggerType, outcome: WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_DISABLED, reason: "Workflow disabled", inputSummary, _createTriggerEvent });
      results.push(makeResult({ id: wf.id, name: wf.name, kind: "workflow", fired: false, reason: "disabled", outcome: WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_DISABLED }));
      continue;
    }
    if (wf.autoSelect) continue; // handled by auto-select below

    if (triggerType === "chat-message" && !matchesChatFilter(wf.chatFilter, payload.text ?? payload.input)) {
      continue; // normal no-match; do not spam events for every workflow
    }

    const cooldownMs = (Number(wf.cooldownSeconds) || 0) * 1000;
    if (wf.lastFiredAt && cooldownMs > 0 && Date.now() - Date.parse(wf.lastFiredAt) < cooldownMs) {
      await (d.recordEventSafe || recordEventSafe)({ workflowId: wf.id, workflowName: wf.name, triggerType, outcome: WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_COOLDOWN, reason: "Cooldown active", inputSummary, _createTriggerEvent });
      results.push(makeResult({ id: wf.id, name: wf.name, kind: "workflow", fired: false, reason: "cooldown", outcome: WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_COOLDOWN }));
      continue;
    }

    const gate = await canStartWorkflowRun(wf, { hasActiveWorkflowRun: _hasActiveWorkflowRun, countActiveWorkflowRuns: _countActiveWorkflowRuns });
    if (!gate.ok) {
      await (d.recordEventSafe || recordEventSafe)({ workflowId: wf.id, workflowName: wf.name, triggerType, outcome: gate.outcome, reason: gate.reason, inputSummary, _createTriggerEvent });
      results.push(makeResult({ id: wf.id, name: wf.name, kind: "workflow", fired: false, reason: gate.reason, outcome: gate.outcome }));
      continue;
    }

    try {
      await _setWorkflowLastFiredAt(wf.id, new Date().toISOString());
      const wfRun = await _startWorkflowRun(wf.id, { input: payload, triggerType });
      await _setWorkflowRunMeta(wf.id, { lastRunStatus: wfRun?.status || "queued", lastFiredAt: new Date().toISOString() }).catch(() => {});
      await (d.recordEventSafe || recordEventSafe)({ workflowId: wf.id, workflowName: wf.name, triggerType, outcome: WORKFLOW_TRIGGER_OUTCOMES.FIRED, reason: "Trigger fired", runId: wfRun?.id || null, inputSummary, _createTriggerEvent });
      results.push(makeResult({ id: wf.id, name: wf.name, kind: "workflow", fired: true, workflowRunId: wfRun.id, outcome: WORKFLOW_TRIGGER_OUTCOMES.FIRED }));
    } catch (err) {
      await (d.recordEventSafe || recordEventSafe)({ workflowId: wf.id, workflowName: wf.name, triggerType, outcome: WORKFLOW_TRIGGER_OUTCOMES.FAILED, reason: err.message, inputSummary, _createTriggerEvent });
      results.push(makeResult({ id: wf.id, name: wf.name, kind: "workflow", fired: false, reason: err.message, outcome: WORKFLOW_TRIGGER_OUTCOMES.FAILED }));
    }
  }

  if (autoSelect.length > 0) {
    const autoResult = await _fireAutoSelectWorkflow(payload, { listWorkflows: () => autoSelect, canStartWorkflowRun: (wf) => canStartWorkflowRun(wf, { hasActiveWorkflowRun: _hasActiveWorkflowRun, countActiveWorkflowRuns: _countActiveWorkflowRuns }), recordEvent: (data) => (d.recordEventSafe || recordEventSafe)({ ...data, _createTriggerEvent }), inputSummary });
    if (autoResult) results.push(autoResult);
  }

  return results;
}
