import { NextResponse } from "next/server";
import {
  listDelegationAlerts,
  countUnacknowledgedAlerts,
  deleteDelegationAlerts,
} from "@/lib/db/repos/delegationAlertsRepo.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const sp = request.nextUrl.searchParams;
    const ackParam = sp.get("acknowledged");
    const alertType = sp.get("type") || undefined;
    const limit = Math.min(Number(sp.get("limit")) || 50, 200);
    const [alerts, unacknowledgedCount] = await Promise.all([
      listDelegationAlerts({
        acknowledged: ackParam === "0" || ackParam === "1" ? ackParam : undefined,
        alertType,
        limit,
      }),
      countUnacknowledgedAlerts(),
    ]);
    return NextResponse.json({ alerts, unacknowledgedCount });
  } catch (error) {
    console.log("Error listing delegation alerts:", error);
    return NextResponse.json({ error: "Failed to list delegation alerts" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const sp = request.nextUrl.searchParams;
    const all = sp.get("all") === "1";
    const deleted = await deleteDelegationAlerts({ acknowledgedOnly: !all });
    return NextResponse.json({ deleted });
  } catch (error) {
    console.log("Error deleting delegation alerts:", error);
    return NextResponse.json({ error: "Failed to delete delegation alerts" }, { status: 500 });
  }
}
