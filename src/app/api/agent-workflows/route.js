import { NextResponse } from "next/server";
import {
  listWorkflows,
  getWorkflow,
  createWorkflow,
  updateWorkflow,
  deleteWorkflow,
} from "@/lib/db/repos/agentWorkflowsRepo.js";
import { AGENT_RUNNERS, isSupportedAgent } from "@/lib/agentRunner/agents.js";
import { WORKFLOW_TRIGGERS } from "@/lib/agentRunner/workflowRunner.js";

export const dynamic = "force-dynamic";

function validateSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    return ["steps must be a non-empty array"];
  }
  const errors = [];
  steps.forEach((step, idx) => {
    const label = `step[${idx}]`;
    if (!step || typeof step !== "object") {
      errors.push(`${label} must be an object`);
      return;
    }
    if (step.type === "model-agent") {
      if (!step.model || !String(step.model).trim()) errors.push(`${label}.model is required`);
    } else if (step.type === "cli-agent") {
      if (!isSupportedAgent(step.agent)) {
        errors.push(`${label}.agent must be one of ${Object.keys(AGENT_RUNNERS).join(", ")}`);
      }
    } else {
      errors.push(`${label}.type must be model-agent or cli-agent`);
    }
    if (!step.prompt || !String(step.prompt).trim()) {
      errors.push(`${label}.prompt is required`);
    }
  });
  return errors;
}

function validateWorkflow(body, partial = false) {
  const errors = [];
  if (!partial || body.name !== undefined) {
    if (!body.name || !String(body.name).trim()) errors.push("name is required");
  }
  if (body.triggerType !== undefined && !WORKFLOW_TRIGGERS.includes(body.triggerType)) {
    errors.push(`triggerType must be one of ${WORKFLOW_TRIGGERS.join(", ")}`);
  }
  if (body.cooldownSeconds !== undefined) {
    const n = Number(body.cooldownSeconds);
    if (!Number.isFinite(n) || n < 0) errors.push("cooldownSeconds must be a non-negative number");
  }
  if (!partial || body.steps !== undefined) {
    errors.push(...validateSteps(body.steps));
  }
  return errors;
}

export async function GET() {
  try {
    const workflows = await listWorkflows();
    return NextResponse.json({
      workflows,
      triggers: WORKFLOW_TRIGGERS,
      cliAgents: Object.keys(AGENT_RUNNERS),
    });
  } catch (error) {
    console.log("Error listing agent workflows:", error);
    return NextResponse.json({ error: "Failed to list workflows" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = (await request.json().catch(() => ({}))) || {};
    const errors = validateWorkflow(body, false);
    if (errors.length > 0) {
      return NextResponse.json({ error: errors.join("; ") }, { status: 400 });
    }
    const workflow = await createWorkflow({
      name: String(body.name).trim(),
      description: body.description ? String(body.description).trim() : "",
      triggerType: body.triggerType || "manual",
      chatFilter: body.chatFilter ? String(body.chatFilter).trim() : "",
      enabled: body.enabled !== false,
      cooldownSeconds: Number(body.cooldownSeconds ?? 60),
      steps: body.steps,
    });
    return NextResponse.json({ workflow }, { status: 201 });
  } catch (error) {
    console.log("Error creating agent workflow:", error);
    return NextResponse.json({ error: "Failed to create workflow" }, { status: 500 });
  }
}

export async function PATCH(request) {
  try {
    const body = (await request.json().catch(() => ({}))) || {};
    const { id, ...patch } = body;
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
    const existing = await getWorkflow(id);
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const errors = validateWorkflow(patch, true);
    if (errors.length > 0) {
      return NextResponse.json({ error: errors.join("; ") }, { status: 400 });
    }
    const workflow = await updateWorkflow(id, patch);
    return NextResponse.json({ workflow });
  } catch (error) {
    console.log("Error updating agent workflow:", error);
    return NextResponse.json({ error: "Failed to update workflow" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const id = request.nextUrl.searchParams.get("id");
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
    await deleteWorkflow(id);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error deleting agent workflow:", error);
    return NextResponse.json({ error: "Failed to delete workflow" }, { status: 500 });
  }
}
