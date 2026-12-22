import { NextResponse } from "next/server";
import { listTriggerEvents } from "@/lib/db/repos/agentWorkflowEventsRepo.js";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const limit = parseInt(searchParams.get("limit") || "50", 10);
    const workflowId = searchParams.get("workflowId") || undefined;
    const triggerType = searchParams.get("triggerType") || undefined;
    const outcome = searchParams.get("outcome") || undefined;
    const events = await listTriggerEvents({ workflowId, triggerType, outcome, limit });
    return NextResponse.json({ events });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
