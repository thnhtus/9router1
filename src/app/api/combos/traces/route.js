import { NextResponse } from "next/server";
import { listComboTraces, summarizeTraces } from "open-sse/services/comboTrace.js";

export const dynamic = "force-dynamic";

export async function GET() {
  const now = Date.now();
  const runs = listComboTraces();
  // Spec 036: additive per-level latency summary; existing `runs`/`now` shape is unchanged.
  let summary = { byLevel: {}, byComboLevel: {} };
  try {
    summary = summarizeTraces(runs, now);
  } catch {
    // fail-open: the trace list must render even if the summary can't be computed
  }
  return NextResponse.json({ runs, now, ...summary });
}
