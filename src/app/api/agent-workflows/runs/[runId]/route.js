import { NextResponse } from "next/server";
import { getWorkflowRunForUi, deleteWorkflowRun } from "@/lib/agentRunner/workflowRunner.js";

export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  try {
    const { runId } = await params;
    const run = await getWorkflowRunForUi(runId);
    if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(run);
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
