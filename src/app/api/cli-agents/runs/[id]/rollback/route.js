import { NextResponse } from "next/server";
import { getRun, resolveSafeCwd } from "@/lib/agentRunner/runner.js";
import { computeWorkspaceDiff, rollbackWorkspacePaths } from "@/lib/agentRunner/workspaceGuard.js";
import { updateAgentRun } from "@/lib/db/repos/agentRunsRepo.js";

export const dynamic = "force-dynamic";

const ACTIVE = new Set(["queued", "running", "soft_interrupting"]);

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const run = await getRun(id);
    if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (ACTIVE.has(run.status)) {
      return NextResponse.json({ error: "Cannot roll back files while run is active; stop or soft-interrupt first" }, { status: 409 });
    }

    const body = (await request.json().catch(() => ({}))) || {};
    const paths = Array.isArray(body.paths) ? body.paths : [];
    if (paths.length === 0) {
      return NextResponse.json({ error: "paths array is required" }, { status: 400 });
    }

    const safeCwd = resolveSafeCwd(run.cwd);
    if (!safeCwd) {
      return NextResponse.json({ error: "Workspace directory is invalid or inaccessible" }, { status: 400 });
    }

    const previousRolledBack = (run.diffSummary?.files || [])
      .filter((f) => f.rolledBack)
      .map((f) => f.path);

    const currentDiff = await computeWorkspaceDiff(safeCwd, run.workspaceBaseline, run.delegationContract, {
      includePatch: false,
      previousRolledBack,
    });

    const result = await rollbackWorkspacePaths(
      safeCwd,
      run.workspaceBaseline,
      currentDiff,
      paths,
      run.delegationContract,
    );

    await updateAgentRun(run.id, { diffSummary: result.diffSummary });
    return NextResponse.json(result);
  } catch (error) {
    console.log("Error rolling back run paths:", error);
    const msg = error.message || "Failed to roll back files";
    const status = /unavailable|Invalid|unsafe|required/i.test(msg) ? 400 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
