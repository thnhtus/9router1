import { NextResponse } from "next/server";
import { getWorkflowRunForUi, deleteWorkflowRun } from "@/lib/agentRunner/workflowRunner.js";
import { listTriggerEvents } from "@/lib/db/repos/agentWorkflowEventsRepo.js";

export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  try {
    const { runId } = await params;
    const run = await getWorkflowRunForUi(runId);
    if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });

    let triggerEvent = null;
    if (run.triggerEventId) {
      const events = await listTriggerEvents({ workflowId: run.workflowId, limit: 50 }).catch(() => []);
      triggerEvent = events.find((e) => e.id === run.triggerEventId) || null;
    }
    return NextResponse.json({ ...run, triggerEvent });
  } catch (error) {
    console.log("Error fetching workflow run:", error);
    return NextResponse.json({ error: "Failed to fetch workflow run" }, { status: 500 });
  }
}

export async function DELETE(_request, { params }) {
  try {
    const { runId } = await params;
    await deleteWorkflowRun(runId);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error deleting workflow run:", error);
    return NextResponse.json({ error: "Failed to delete workflow run" }, { status: 500 });
  }
}
