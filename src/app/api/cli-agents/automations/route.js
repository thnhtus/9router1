import { NextResponse } from "next/server";
import {
  listAutomations, createAutomation, updateAutomation, deleteAutomation, getAutomation,
} from "@/lib/db/repos/agentAutomationsRepo.js";
import { AUTOMATION_TRIGGERS, fireAgentAutomation } from "@/lib/agentRunner/automations.js";
import { AGENT_RUNNERS, isSupportedAgent } from "@/lib/agentRunner/agents.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const rows = await listAutomations();
    return NextResponse.json({
      automations: rows,
      triggers: AUTOMATION_TRIGGERS,
      agents: Object.keys(AGENT_RUNNERS),
    });
  } catch (error) {
    console.log("Error listing automations:", error);
    return NextResponse.json({ error: "Failed to list automations" }, { status: 500 });
  }
}

function validate(body, partial = false) {
  const errors = [];
  if (!partial || body.name !== undefined) {
    if (!body.name || !String(body.name).trim()) errors.push("name is required");
  }
  if (!partial || body.triggerType !== undefined) {
    if (!AUTOMATION_TRIGGERS.includes(body.triggerType)) {
      errors.push(`triggerType must be one of ${AUTOMATION_TRIGGERS.join(", ")}`);
    }
  }
  if (!partial || body.agent !== undefined) {
    if (!isSupportedAgent(body.agent)) {
      errors.push(`agent must be one of ${Object.keys(AGENT_RUNNERS).join(", ")}`);
    }
  }
  if (!partial || body.prompt !== undefined) {
    if (!body.prompt || !String(body.prompt).trim()) errors.push("prompt is required");
  }
  if (body.cooldownSeconds !== undefined && (!Number.isFinite(Number(body.cooldownSeconds)) || Number(body.cooldownSeconds) < 0)) {
    errors.push("cooldownSeconds must be a non-negative number");
  }
  return errors;
}

export async function POST(request) {
  try {
    const body = (await request.json().catch(() => ({}))) || {};
    const errors = validate(body);
    if (errors.length) return NextResponse.json({ error: errors.join("; ") }, { status: 400 });
    const auto = await createAutomation({
      name: String(body.name).trim(),
      triggerType: body.triggerType,
      agent: body.agent,
      prompt: body.prompt,
      cwd: body.cwd || null,
      enabled: body.enabled !== false,
      cooldownSeconds: body.cooldownSeconds ?? 300,
    });
    return NextResponse.json({ automation: auto }, { status: 201 });
  } catch (error) {
    console.log("Error creating automation:", error);
    return NextResponse.json({ error: "Failed to create automation" }, { status: 500 });
  }
}

export async function PATCH(request) {
  try {
    const body = (await request.json().catch(() => ({}))) || {};
    const { id, ...patch } = body;
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
    const existing = await getAutomation(id);
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const errors = validate(patch, true);
    if (errors.length) return NextResponse.json({ error: errors.join("; ") }, { status: 400 });
    const auto = await updateAutomation(id, patch);
    return NextResponse.json({ automation: auto });
  } catch (error) {
    console.log("Error updating automation:", error);
    return NextResponse.json({ error: "Failed to update automation" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const id = request.nextUrl.searchParams.get("id");
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
    await deleteAutomation(id);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error deleting automation:", error);
    return NextResponse.json({ error: "Failed to delete automation" }, { status: 500 });
  }
}

// Manual test fire: POST /api/cli-agents/automations?fire=1 with a payload body.
export async function PUT(request) {
  try {
    const trigger = request.nextUrl.searchParams.get("trigger");
    if (!AUTOMATION_TRIGGERS.includes(trigger)) {
      return NextResponse.json({ error: `trigger must be one of ${AUTOMATION_TRIGGERS.join(", ")}` }, { status: 400 });
    }
    const payload = (await request.json().catch(() => ({}))) || {};
    const results = await fireAgentAutomation(trigger, payload);
    return NextResponse.json({ trigger, payload, results });
  } catch (error) {
    console.log("Error firing automations:", error);
    return NextResponse.json({ error: "Failed to fire automations" }, { status: 500 });
  }
}