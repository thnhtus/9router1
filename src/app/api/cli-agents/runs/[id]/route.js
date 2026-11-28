import { NextResponse } from "next/server";
import { getRun, stopAgentRun } from "@/lib/agentRunner/runner.js";
import { deleteAgentRun } from "@/lib/db/repos/agentRunsRepo.js";

export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  try {
    const { id } = await params;
    const run = await getRun(id);
    if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(run);
  } catch (error) {
    console.log("Error fetching agent run:", error);
    return NextResponse.json({ error: "Failed to fetch agent run" }, { status: 500 });
  }
}

// POST /api/cli-agents/runs/:id/stop is handled by the [action] sibling route below.
export async function DELETE(_request, { params }) {
  try {
    const { id } = await params;
    const existing = await getRun(id);
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (existing.status === "running" || existing.status === "queued") await stopAgentRun(id);
    await deleteAgentRun(id);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error deleting agent run:", error);
    return NextResponse.json({ error: "Failed to delete agent run" }, { status: 500 });
  }
}