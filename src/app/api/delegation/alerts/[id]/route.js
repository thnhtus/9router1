import { NextResponse } from "next/server";
import { acknowledgeDelegationAlert } from "@/lib/db/repos/delegationAlertsRepo.js";

export const dynamic = "force-dynamic";

export async function PATCH(request, { params }) {
  try {
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) || {};
    const ack = body.acknowledged === undefined ? true : Boolean(body.acknowledged);
    const updated = await acknowledgeDelegationAlert(id, ack);
    if (!updated) return NextResponse.json({ error: "Alert not found" }, { status: 404 });
    return NextResponse.json({ alert: updated });
  } catch (error) {
    console.log("Error updating delegation alert:", error);
    return NextResponse.json({ error: "Failed to update alert" }, { status: 500 });
  }
}
