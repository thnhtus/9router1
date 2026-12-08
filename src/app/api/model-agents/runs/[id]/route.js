import { NextResponse } from "next/server";
import {
  getModelAgentRunById, stopModelAgentRun, deleteModelAgentRun,
} from "@/lib/modelAgent/runner.js";
import { listDelegationAlerts } from "@/lib/db/repos/delegationAlertsRepo.js";

export const dynamic = "force-dynamic";

export async function GET(request, { params }) {
  const { id } = await params;
  const run = await getModelAgentRunById(id);
  if (!run) return NextResponse.json({ error: "not found" }, { status: 404 });
  const delegationAlerts = await listDelegationAlerts({ modelAgentRunId: id, limit: 20 }).catch(() => []);
  return NextResponse.json({ run, delegationAlerts });
}

export async function POST(request, { params }) {
  const { id } = await params;
  const run = await stopModelAgentRun(id);
  if (!run) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ run });
}

export async function DELETE(request, { params }) {
  const { id } = await params;
  const existing = await getModelAgentRunById(id);
  if (!existing) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (existing.status === "running" || existing.status === "queued") await stopModelAgentRun(id);
  await deleteModelAgentRun(id);
  return NextResponse.json({ success: true });
}
