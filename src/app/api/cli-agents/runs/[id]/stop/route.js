import { NextResponse } from "next/server";
import { stopAgentRun } from "@/lib/agentRunner/runner.js";

export const dynamic = "force-dynamic";

export async function POST(_request, { params }) {
  try {
    const { id } = await params;
    const run = await stopAgentRun(id);
    if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(run);
  } catch (error) {
    console.log("Error stopping agent run:", error);
    return NextResponse.json({ error: "Failed to stop agent run" }, { status: 500 });
  }
}