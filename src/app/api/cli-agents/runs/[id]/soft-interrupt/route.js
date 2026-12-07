import { NextResponse } from "next/server";
import { softInterruptAgentRun } from "@/lib/agentRunner/runner.js";

export const dynamic = "force-dynamic";

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) || {};
    const reason = typeof body.reason === "string" && body.reason.trim()
      ? body.reason.trim()
      : "Operator requested soft-interrupt";

    const result = await softInterruptAgentRun(id, reason);
    if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    console.log("Error soft-interrupting agent run:", error);
    return NextResponse.json({ error: error.message || "Failed to soft-interrupt run" }, { status: 500 });
  }
}
