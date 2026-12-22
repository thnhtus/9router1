import { NextResponse } from "next/server";
import { listWorkflows, createWorkflow, updateWorkflow, deleteWorkflow, duplicateWorkflow } from "@/lib/db/repos/agentWorkflowsRepo.js";
import { WORKFLOW_TRIGGERS } from "@/lib/agentRunner/workflowConfig.js";
import { isValidCron5 } from "@/lib/agentRunner/workflowScheduler.js";

export async function GET() {
  try {
    const workflows = await listWorkflows();
    return NextResponse.json({ workflows });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

function validateWorkflowPayload(body, { partial = false } = {}) {
  if (!partial || body.triggerType !== undefined) {
    if (body.triggerType !== undefined && !WORKFLOW_TRIGGERS.includes(body.triggerType)) {
      return `triggerType must be one of: ${WORKFLOW_TRIGGERS.join(", ")}`;
    }
  }
  const triggerType = body.triggerType;
  if (!partial) {
    if (!String(body.name || "").trim()) return "name is required";
    if (!Array.isArray(body.steps) || body.steps.length === 0) return "steps must be a non-empty array";
  }
  if (triggerType === "schedule" || (partial && body.scheduleCron !== undefined && body.triggerType === undefined)) {
    // when creating schedule, cron required; when patching scheduleCron, validate it if provided/non-empty
  }
  if ((triggerType === "schedule") && body.scheduleCron !== undefined && body.scheduleCron !== "" && !isValidCron5(body.scheduleCron)) {
    return "scheduleCron must be a valid 5-field cron expression";
  }
  if (!partial && triggerType === "schedule" && !String(body.scheduleCron || "").trim()) {
    return "scheduleCron is required for schedule trigger";
  }
  if (!partial && triggerType === "schedule" && !isValidCron5(body.scheduleCron)) {
    return "scheduleCron must be a valid 5-field cron expression";
  }
  return null;
}

export async function POST(request) {
  try {
    const body = await request.json();
    const err = validateWorkflowPayload(body);
    if (err) return NextResponse.json({ error: err }, { status: 400 });
    const workflow = await createWorkflow(body);
    return NextResponse.json({ workflow });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function PATCH(request) {
  try {
    const body = await request.json();
    const { id, action, ...data } = body;
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
    if (action === "duplicate") {
      const workflow = await duplicateWorkflow(id);
      if (!workflow) return NextResponse.json({ error: "Workflow not found" }, { status: 404 });
      return NextResponse.json({ workflow });
    }
    const err = validateWorkflowPayload(data, { partial: true });
    if (err) return NextResponse.json({ error: err }, { status: 400 });
    const workflow = await updateWorkflow(id, data);
    if (!workflow) return NextResponse.json({ error: "Workflow not found" }, { status: 404 });
    return NextResponse.json({ workflow });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
    await deleteWorkflow(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
