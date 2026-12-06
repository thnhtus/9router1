import { NextResponse } from "next/server";
import { getComboById } from "@/lib/db/repos/combosRepo.js";
import { clearComboMemberHealth, getComboHealthMap } from "open-sse/services/combo.js";
import { recordBreakerEvent } from "@/lib/jevLogs.js";

export const dynamic = "force-dynamic";

/** POST /api/combos/[id]/health/restore — manually clear bench/fail state for a combo member. */
export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const model = typeof body?.model === "string" ? body.model.trim() : "";
    if (!model || model.length > 300) {
      return NextResponse.json({ error: "model is required (non-empty string <= 300 chars)" }, { status: 400 });
    }

    const combo = await getComboById(id);
    if (!combo) {
      return NextResponse.json({ error: "Combo not found" }, { status: 404 });
    }

    await clearComboMemberHealth(combo.name, [model]);
    recordBreakerEvent({
      kind: "restore",
      failStreak: 0,
      reason: `${combo.name}: ${model}`,
    }).catch(() => {});

    const health = await getComboHealthMap();
    return NextResponse.json({ success: true, combo: combo.name, model, health });
  } catch (error) {
    console.log("Error restoring combo member health:", error);
    return NextResponse.json({ error: "Failed to restore combo member health" }, { status: 500 });
  }
}
