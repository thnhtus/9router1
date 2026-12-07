import { NextResponse } from "next/server";
import { getRun } from "@/lib/agentRunner/runner.js";
import { listInterventions } from "@/lib/db/repos/agentInterventionsRepo.js";

export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  try {
    const { id } = await params;
    const run = await getRun(id);
    if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const interventions = await listInterventions(id);
    return NextResponse.json({ interventions });
  } catch (error) {
    console.log("Error listing run interventions:", error);
    return NextResponse.json({ error: "Failed to list interventions" }, { status: 500 });
  }
}
