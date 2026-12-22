import { NextResponse } from "next/server";
import { duplicateWorkflow } from "@/lib/db/repos/agentWorkflowsRepo.js";

export async function POST(_request, { params }) {
  try {
    const { id } = await params;
    const workflow = await duplicateWorkflow(id);
    if (!workflow) return NextResponse.json({ error: "Workflow not found" }, { status: 404 });
    return NextResponse.json({ workflow });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
