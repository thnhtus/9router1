import { NextResponse } from "next/server";
import { listModelAgentRuns } from "@/lib/db/repos/modelAgentRunsRepo.js";
import { listAgentRuns } from "@/lib/db/repos/agentRunsRepo.js";
import { listWorkflows, listWorkflowRuns } from "@/lib/db/repos/agentWorkflowsRepo.js";
import { countUnacknowledgedAlerts } from "@/lib/db/repos/delegationAlertsRepo.js";

export const dynamic = "force-dynamic";

const ACTIVE_STATUSES = new Set(["queued", "running", "soft_interrupting"]);
const FAILED_STATUSES = new Set(["failed", "timeout", "error"]);

const PERIOD_MS = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  "60d": 60 * 24 * 60 * 60 * 1000,
};

function getPeriodCutoff(period) {
  if (!period || period === "all") return 0;
  if (period === "today") {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  const ms = PERIOD_MS[period];
  return ms ? Date.now() - ms : 0;
}

function summarizeRuns(runs, cutoff) {
  let total = 0;
  let active = 0;
  let succeeded = 0;
  let failed = 0;
  let tokens = 0;

  for (const r of runs || []) {
    if (ACTIVE_STATUSES.has(r.status)) active += 1;
    const ts = r.createdAt ? Date.parse(r.createdAt) : 0;
    if (cutoff > 0 && ts && ts < cutoff) continue;
    total += 1;
    if (r.status === "succeeded") succeeded += 1;
    else if (FAILED_STATUSES.has(r.status)) failed += 1;
    tokens += Number(r.totalTokens || 0);
  }

  return { total, active, succeeded, failed, tokens };
}

export async function GET(request) {
  try {
    const period = request.nextUrl?.searchParams?.get("period") || "all";
    const cutoff = getPeriodCutoff(period);

    const [modelRuns, cliRuns, workflows, workflowRuns, unackedAlerts] = await Promise.all([
      listModelAgentRuns({ limit: 200 }).catch(() => []),
      listAgentRuns({ limit: 200 }).catch(() => []),
      listWorkflows().catch(() => []),
      listWorkflowRuns(200).catch(() => []),
      countUnacknowledgedAlerts().catch(() => 0),
    ]);

    const modelSummary = summarizeRuns(modelRuns, cutoff);
    const cliSummary = summarizeRuns(cliRuns, cutoff);
    const workflowSummary = summarizeRuns(workflowRuns, cutoff);

    const enabledWorkflows = (workflows || []).filter((w) => w.enabled).length;
    const chatTriggerWorkflows = (workflows || []).filter((w) => w.enabled && w.triggerType === "chat-message").length;

    const totalRuns = modelSummary.total + cliSummary.total + workflowSummary.total;
    const activeRuns = modelSummary.active + cliSummary.active + workflowSummary.active;
    const failedRuns = modelSummary.failed + cliSummary.failed + workflowSummary.failed;
    const succeededRuns = modelSummary.succeeded + cliSummary.succeeded + workflowSummary.succeeded;

    const activeItems = [
      ...(modelRuns || [])
        .filter((r) => ACTIVE_STATUSES.has(r.status))
        .map((r) => ({
          id: r.id,
          kind: "model-agent",
          label: r.model || "model-agent",
          status: r.status,
          startedAt: r.startedAt || r.createdAt,
        })),
      ...(cliRuns || [])
        .filter((r) => ACTIVE_STATUSES.has(r.status))
        .map((r) => ({
          id: r.id,
          kind: "cli-agent",
          label: r.agent || "cli-agent",
          status: r.status,
          startedAt: r.startedAt || r.createdAt,
        })),
      ...(workflowRuns || [])
        .filter((r) => ACTIVE_STATUSES.has(r.status))
        .map((r) => ({
          id: r.id,
          kind: "workflow",
          label: r.workflowName || "workflow",
          status: r.status,
          startedAt: r.startedAt || r.createdAt,
        })),
    ];

    return NextResponse.json({
      period,
      totalRuns,
      activeRuns,
      succeededRuns,
      failedRuns,
      unackedAlerts: Number(unackedAlerts || 0),
      activeItems,
      modelAgents: modelSummary,
      cliAgents: cliSummary,
      workflows: {
        ...workflowSummary,
        configured: (workflows || []).length,
        enabled: enabledWorkflows,
        chatTriggers: chatTriggerWorkflows,
      },
    });
  } catch (error) {
    console.log("Error fetching usage agents summary:", error);
    return NextResponse.json({ error: "Failed to load agents summary" }, { status: 500 });
  }
}
