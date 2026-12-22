import { NextResponse } from "next/server";
import { listWorkflowRunsForUi } from "@/lib/agentRunner/workflowRunner.js";
import { listTriggerEvents } from "@/lib/db/repos/agentWorkflowEventsRepo.js";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const limit = parseInt(searchParams.get("limit") || "50", 10);
    const workflowId = searchParams.get("workflowId") || undefined;
    const status = searchParams.get("status") || undefined;
    const triggerType = searchParams.get("triggerType") || undefined;
    const runs = await listWorkflowRunsForUi(limit, { workflowId, status, triggerType });

    const includeEvents = searchParams.get("includeEvents") === "1" || searchParams.get("includeEvents") === "true";
    let triggerEvents = undefined;
    if (includeEvents) {
      triggerEvents = await listTriggerEvents({ workflowId, triggerType, limit: Math.min(limit, 100) });
    }
    return NextResponse.json({ runs, ...(triggerEvents ? { triggerEvents } : {}) });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
