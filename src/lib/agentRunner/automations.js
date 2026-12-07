import { listAutomations, setLastFiredAt } from "../db/repos/agentAutomationsRepo.js";
import { startAgentRun } from "./runner.js";

export const AUTOMATION_TRIGGERS = ["webhook", "combo-fail", "task-done", "delegation-alert"];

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
      const run = await startAgentRun({
        provider: auto.agent,
        prompt: fillPrompt(auto.prompt, payload),
        cwd: auto.cwd || undefined,
      });
      await setLastFiredAt(auto.id, new Date().toISOString());
      results.push({ id: auto.id, name: auto.name, fired: true, runId: run.id });
    } catch (err) {
      results.push({ id: auto.id, name: auto.name, fired: false, reason: err.message });
    }
  }
  return results;
}
