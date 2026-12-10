import { NextResponse } from "next/server";
import { listActiveModelAgentRuns, summarizeModelAgentRuns } from "@/lib/db/repos/modelAgentRunsRepo.js";
import { listActiveAgentRuns, summarizeAgentRuns } from "@/lib/db/repos/agentRunsRepo.js";
import { listActiveWorkflowRuns, listWorkflows, summarizeWorkflowRuns } from "@/lib/db/repos/agentWorkflowsRepo.js";
import { countUnacknowledgedAlerts } from "@/lib/db/repos/delegationAlertsRepo.js";

export const dynamic = "force-dynamic";

const EMPTY_SUMMARY = { total: 0, active: 0, succeeded: 0, failed: 0, tokens: 0 };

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

export async function GET(request) {
  try {
    const period = request.nextUrl?.searchParams?.get("period") || "all";
    const cutoff = getPeriodCutoff(period);
    const cutoffIso = cutoff > 0 ? new Date(cutoff).toISOString() : null;

    const [
      modelSummary,
      cliSummary,
      workflowSummary,
      activeModelRuns,
      activeCliRuns,
      activeWorkflowRuns,
      workflows,
      unackedAlerts,
    ] = await Promise.all([
      summarizeModelAgentRuns(cutoffIso).catch(() => EMPTY_SUMMARY),
      summarizeAgentRuns(cutoffIso).catch(() => EMPTY_SUMMARY),
      summarizeWorkflowRuns(cutoffIso).catch(() => EMPTY_SUMMARY),
      listActiveModelAgentRuns().catch(() => []),
      listActiveAgentRuns().catch(() => []),
      listActiveWorkflowRuns().catch(() => []),
      listWorkflows().catch(() => []),
      countUnacknowledgedAlerts().catch(() => 0),
    ]);

    const enabledWorkflows = (workflows || []).filter((w) => w.enabled).length;
    const chatTriggerWorkflows = (workflows || []).filter((w) => w.enabled && w.triggerType === "chat-message").length;

    const totalRuns = modelSummary.total + cliSummary.total + workflowSummary.total;
    const activeRuns = modelSummary.active + cliSummary.active + workflowSummary.active;
    const failedRuns = modelSummary.failed + cliSummary.failed + workflowSummary.failed;
    const succeededRuns = modelSummary.succeeded + cliSummary.succeeded + workflowSummary.succeeded;

    const activeItems = [
      ...(activeModelRuns || []).map((r) => ({
        id: r.id,
        kind: "model-agent",
        label: r.model || "model-agent",
        status: r.status,
        startedAt: r.startedAt || r.createdAt,
      })),
      ...(activeCliRuns || []).map((r) => ({
        id: r.id,
        kind: "cli-agent",
        label: r.agent || r.provider || "cli-agent",
        status: r.status,
        startedAt: r.startedAt || r.createdAt,
      })),
      ...(activeWorkflowRuns || []).map((r) => ({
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
