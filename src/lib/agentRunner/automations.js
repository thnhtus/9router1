import { listAutomations, setLastFiredAt } from "../db/repos/agentAutomationsRepo.js";
import { listWorkflows, setWorkflowLastFiredAt } from "../db/repos/agentWorkflowsRepo.js";
import { startAgentRun } from "./runner.js";
import { startWorkflowRun } from "./workflowRunner.js";
import { fireAutoSelectWorkflow } from "./workflowSelector.js";

export const AUTOMATION_TRIGGERS = ["webhook", "combo-fail", "task-done", "delegation-alert", "chat-message"];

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

/**
 * Fire all enabled automations registered for a trigger. Cooldown is per automation and
 * checked before spawning. Failures are recorded per automation but never propagate:
 * an auto-fix hook must never break the request path that triggered it.
 */
export async function fireAgentAutomation(triggerType, payload = {}) {
  if (!AUTOMATION_TRIGGERS.includes(triggerType)) return [];
  const automations = await listAutomations();
  const results = [];
  for (const auto of automations) {
    if (!auto.enabled || auto.triggerType !== triggerType) continue;
    const cooldownMs = auto.cooldownSeconds * 1000;
    if (auto.lastFiredAt && cooldownMs > 0 && Date.now() - Date.parse(auto.lastFiredAt) < cooldownMs) {
      results.push({ id: auto.id, name: auto.name, fired: false, reason: "cooldown" });
      continue;
    }
    try {
      await setLastFiredAt(auto.id, new Date().toISOString());
      const run = await startAgentRun({
        provider: auto.agent,
        prompt: fillPrompt(auto.prompt, payload),
        cwd: auto.cwd || undefined,
      });
      results.push({ id: auto.id, name: auto.name, fired: true, runId: run.id });
    } catch (err) {
      results.push({ id: auto.id, name: auto.name, fired: false, reason: err.message });
    }
  }

  const workflows = await listWorkflows();
  const autoSelect = workflows.filter((wf) => wf?.autoSelect && wf.triggerType === triggerType);
  for (const wf of workflows) {
    if (!wf.enabled || wf.triggerType !== triggerType) continue;
    if (wf.autoSelect) continue; // handled by auto-select below
    if (triggerType === "chat-message" && !matchesChatFilter(wf.chatFilter, payload.text ?? payload.input)) {
      continue;
    }
    const cooldownMs = wf.cooldownSeconds * 1000;
    if (wf.lastFiredAt && cooldownMs > 0 && Date.now() - Date.parse(wf.lastFiredAt) < cooldownMs) {
      results.push({ id: wf.id, name: wf.name, kind: "workflow", fired: false, reason: "cooldown" });
      continue;
    }
    try {
      await setWorkflowLastFiredAt(wf.id, new Date().toISOString());
      const wfRun = await startWorkflowRun(wf.id, { input: payload, triggerType });
      results.push({ id: wf.id, name: wf.name, kind: "workflow", fired: true, workflowRunId: wfRun.id });
    } catch (err) {
      results.push({ id: wf.id, name: wf.name, kind: "workflow", fired: false, reason: err.message });
    }
  }

  if (autoSelect.length > 0) {
    const autoResult = await fireAutoSelectWorkflow(payload, { listWorkflows: () => autoSelect });
    if (autoResult) results.push(autoResult);
  }

  return results;
}
