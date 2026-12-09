import { NextResponse } from "next/server";
import { listWorkflowRunsForUi } from "@/lib/agentRunner/workflowRunner.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const limitParam = Number(request.nextUrl.searchParams.get("limit"));
    const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 200) : 50;
    const runs = await listWorkflowRunsForUi(limit);
    return NextResponse.json({ runs });
  } catch (error) {
    console.log("Error listing workflow runs:", error);
    return NextResponse.json({ error: "Failed to list workflow runs" }, { status: 500 });
  }
}
