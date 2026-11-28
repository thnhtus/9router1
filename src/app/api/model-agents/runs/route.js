import { NextResponse } from "next/server";
import {
  listModelAgentRunsForUi, modelAgentStats, startModelAgentRun,
} from "@/lib/modelAgent/runner.js";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ runs: await listModelAgentRunsForUi(), stats: modelAgentStats() });
}

export async function POST(request) {
  try {
    const body = await request.json();
    const run = await startModelAgentRun(body || {});
    return NextResponse.json({ run }, { status: 202 });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
}
