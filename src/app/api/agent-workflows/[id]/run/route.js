import { NextResponse } from "next/server";
import { startWorkflowRun } from "@/lib/agentRunner/workflowRunner.js";

export const dynamic = "force-dynamic";

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) || {};
    const input = body.input !== undefined ? body.input : body;
    const run = await startWorkflowRun(id, {
      input,
      triggerType: body.triggerType || "manual",
    });
    return NextResponse.json({ run }, { status: 202 });
  } catch (error) {
    const msg = error?.message || "Failed to start workflow run";
    const status = msg === "Workflow not found" ? 404 : 400;
    return NextResponse.json({ error: msg }, { status });
  }
}
