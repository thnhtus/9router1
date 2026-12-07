import { NextResponse } from "next/server";
import { getRun, resolveSafeCwd } from "@/lib/agentRunner/runner.js";
import { computeWorkspaceDiff } from "@/lib/agentRunner/workspaceGuard.js";
import { updateAgentRun } from "@/lib/db/repos/agentRunsRepo.js";

export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  try {
    const { id } = await params;
    const run = await getRun(id);
    if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const safeCwd = resolveSafeCwd(run.cwd);
    if (!safeCwd) {
      return NextResponse.json({
        runId: run.id,
        vcs: "none",
        available: false,
        reason: "Workspace directory is no longer accessible",
        counts: { inScope: 0, outOfScope: 0, forbidden: 0 },
        files: [],
      });
    }

    const previousRolledBack = (run.diffSummary?.files || [])
      .filter((f) => f.rolledBack)
      .map((f) => f.path);

    const diff = await computeWorkspaceDiff(safeCwd, run.workspaceBaseline, run.delegationContract, {
      includePatch: true,
      previousRolledBack,
    });

    if (diff.available) {
      const compact = {
        capturedAt: diff.capturedAt,
        vcs: diff.vcs,
        counts: diff.counts,
        files: diff.files.map(({ patch: _patch, ...rest }) => rest),
      };
      await updateAgentRun(run.id, { diffSummary: compact }).catch(() => {});
    }

    return NextResponse.json({ runId: run.id, ...diff });
  } catch (error) {
    console.log("Error computing run diff:", error);
    return NextResponse.json({ error: "Failed to compute workspace diff" }, { status: 500 });
  }
}
