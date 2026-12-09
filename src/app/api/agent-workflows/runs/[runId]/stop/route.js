import { NextResponse } from "next/server";
import { stopWorkflowRun } from "@/lib/agentRunner/workflowRunner.js";

export const dynamic = "force-dynamic";

export async function POST(_request, { params }) {
  try {
    const { runId } = await params;
    const run = await stopWorkflowRun(runId);
    if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(run);
  } catch (error) {
    console.log("Error stopping workflow run:", error);
    return NextResponse.json({ error: "Failed to stop workflow run" }, { status: 500 });
  }
}
