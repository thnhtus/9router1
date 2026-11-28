import { NextResponse } from "next/server";
import { AUTOMATION_TRIGGERS, fireAgentAutomation } from "@/lib/agentRunner/automations.js";

export const dynamic = "force-dynamic";

/**
 * Inbound hook: POST /api/cli-agents/hooks/:trigger
 * `trigger` is one of webhook | task-done (combo-fail fires from the combo path itself).
 * Body becomes the placeholder payload, e.g. {"taskId":"ABC-1","status":"done"}.
 */
export async function POST(request, { params }) {
  try {
    const { trigger } = await params;
    if (!AUTOMATION_TRIGGERS.includes(trigger) || trigger === "combo-fail") {
      return NextResponse.json(
        { error: `trigger must be one of ${AUTOMATION_TRIGGERS.filter((t) => t !== "combo-fail").join(", ")}` },
        { status: 400 },
      );
    }
    const payload = (await request.json().catch(() => ({}))) || {};
    const results = await fireAgentAutomation(trigger, payload);
    return NextResponse.json({ trigger, results }, { status: 202 });
  } catch (error) {
    console.log("Error handling agent hook:", error);
    return NextResponse.json({ error: "Failed to handle hook" }, { status: 500 });
  }
}