import { NextResponse } from "next/server";
import { getRecentLogs, getCacheDiagnostics } from "@/lib/usageDb";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    if (searchParams.get("diagnostics") === "1") {
      const period = searchParams.get("period") || "24h";
      const summary = await getCacheDiagnostics(period);
      return NextResponse.json(summary);
    }
    const logs = await getRecentLogs(200);
    return NextResponse.json(logs);
  } catch (error) {
    console.error("[API ERROR] /api/usage/request-logs failed:", error);
    return NextResponse.json({ error: "Failed to fetch logs" }, { status: 500 });
  }
}
