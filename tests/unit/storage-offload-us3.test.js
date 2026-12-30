import { describe, it, expect } from "vitest";
import { rowToTriggerEvent } from "../../src/lib/db/repos/agentWorkflowEventsRepo.js";
import { rowToWorkflowRun } from "../../src/lib/db/repos/agentWorkflowsRepo.js";
import { rowToIntervention } from "../../src/lib/db/repos/agentInterventionsRepo.js";

describe("US3 history record shapes", () => {
  it("decodes canonical snake/camel trigger events", () => {
    const r = rowToTriggerEvent({ id: "e1", workflowId: "w1", workflowName: "wf", triggerType: "manual", outcome: "ok", reason: "", metaJson: "{\"a\":1}", createdAt: "2026-01-01T00:00:00Z" });
    expect(r.meta).toEqual({ a: 1 });
    const snake = rowToTriggerEvent({ id: "e2", workflow_id: "w2", trigger_type: "schedule", outcome: "ok", meta: { b: 2 } });
    expect(snake.workflowId).toBe("w2");
  });
  it("decodes run json objects from Supabase jsonb", () => {
    const r = rowToWorkflowRun({ id: "r1", workflowId: "w", workflowName: "wf", status: "succeeded", inputJson: { x: 1 }, stepResultsJson: [{ ok: true }] });
    expect(r.input).toEqual({ x: 1 });
    expect(r.stepResults[0].ok).toBe(true);
  });
});
