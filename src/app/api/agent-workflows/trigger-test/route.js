import { NextResponse } from "next/server";
import { getWorkflowByNameOrId } from "@/lib/db/repos/agentWorkflowsRepo.js";
import { fireAgentAutomation } from "@/lib/agentRunner/automations.js";
import { summarizeTriggerInput } from "@/lib/agentRunner/workflowConfig.js";
import { createTriggerEvent } from "@/lib/db/repos/agentWorkflowEventsRepo.js";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const workflowId = body.workflowId || body.id || body.name;
    const triggerType = body.triggerType;
    const sampleInput = body.sampleInput && typeof body.sampleInput === "object" ? body.sampleInput : {};
    if (!workflowId) return NextResponse.json({ error: "workflowId is required" }, { status: 400 });
    if (!triggerType) return NextResponse.json({ error: "triggerType is required" }, { status: 400 });

    const wf = await getWorkflowByNameOrId(workflowId);
    if (!wf) return NextResponse.json({ error: "Workflow not found" }, { status: 404 });
    if (wf.triggerType !== triggerType) {
      return NextResponse.json({ error: `Workflow triggerType is ${wf.triggerType}, not ${triggerType}` }, { status: 400 });
    }

    // Use automation path for realistic outcome recording; it will also record events.
    const results = await fireAgentAutomation(triggerType, sampleInput);
    const match = (results || []).find((r) => r.id === wf.id || r.name === wf.name) || (results || [])[0] || null;
    if (!match) {
      // no match/no-op (e.g. chat filter miss) - record explicit rejected/no-match style event
      const event = await createTriggerEvent({
        workflowId: wf.id,
        workflowName: wf.name,
        triggerType,
        outcome: "skipped-no-match",
        reason: "Trigger evaluated but workflow did not fire (no-match or filtered)",
        inputSummary: summarizeTriggerInput(sampleInput),
      }).catch(() => null);
      return NextResponse.json({ ok: true, outcome: "skipped-no-match", reason: "No fire result returned", workflowId: wf.id, event });
    }

    return NextResponse.json({
      ok: true,
      outcome: match.outcome || (match.fired ? "fired" : "skipped-no-match"),
      reason: match.reason || null,
      workflowId: wf.id,
      runId: match.workflowRunId || match.runId || null,
      result: match,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
