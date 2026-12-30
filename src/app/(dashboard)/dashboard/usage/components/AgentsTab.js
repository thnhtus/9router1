"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import { Badge, CardSkeleton, SegmentedControl } from "@/shared/components";

const ModelAgentsClient = dynamic(
  () => import("@/app/(dashboard)/dashboard/model-agents/ModelAgentsClient"),
  { loading: () => <CardSkeleton /> }
);
const CLIAgentsClient = dynamic(
  () => import("@/app/(dashboard)/dashboard/cli-agents/CLIAgentsClient"),
  { loading: () => <CardSkeleton /> }
);
const DelegationDashboardClient = dynamic(
  () => import("@/app/(dashboard)/dashboard/delegation/DelegationDashboardClient"),
  { loading: () => <CardSkeleton /> }
);

const SUB_TABS = new Set(["model", "cli", "delegation"]);

export default function AgentsTab() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const rawSub = searchParams.get("sub");
  const activeSub = SUB_TABS.has(rawSub) ? rawSub : "cli";

  const [summary, setSummary] = useState(null);
  const [inspectModelRunId, setInspectModelRunId] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/usage/agents-summary?period=all", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled) setSummary(data);
      } catch {
        // ignore transient errors
      }
    };
    load();
    const timer = setInterval(load, 15000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const handleSubChange = useCallback((value) => {
    const params = new URLSearchParams(searchParams);
    params.set("tab", "agents");
    params.set("sub", value);
    router.push(`/dashboard/usage?${params.toString()}`, { scroll: false });
  }, [router, searchParams]);

  const cliCount = (summary?.cliAgents?.total || 0) + (summary?.workflows?.total || 0);
  const modelCount = summary?.modelAgents?.total || 0;
  const alertCount = summary?.unackedAlerts || 0;
  const activeCount = (summary?.cliAgents?.active || 0) + (summary?.modelAgents?.active || 0);
  const enabledWorkflows = summary?.workflows?.enabled || 0;

  const handleInspectModelRun = useCallback((runId) => {
    setInspectModelRunId(runId);
    handleSubChange("model");
  }, [handleSubChange]);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          size="sm"
          options={[
            {
              value: "cli",
              icon: "terminal",
              label: cliCount > 0 ? `CLI & Workflows (${cliCount})` : "CLI & Workflows",
            },
            {
              value: "model",
              icon: "smart_toy",
              label: modelCount > 0 ? `Model Agents (${modelCount})` : "Model Agents",
            },
            {
              value: "delegation",
              icon: "verified_user",
              label: alertCount > 0 ? `Delegation (${alertCount})` : "Delegation",
            },
          ]}
          value={activeSub}
          onChange={handleSubChange}
        />

        {summary && (activeCount > 0 || alertCount > 0 || enabledWorkflows > 0) && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
            {activeCount > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-card px-2.5 py-1">
                <span className="size-1.5 animate-pulse rounded-full bg-blue-500" aria-hidden="true" />
                <strong className="font-medium text-foreground">{activeCount}</strong> active
              </span>
            )}
            {enabledWorkflows > 0 && (
              <span className="rounded-md border border-border/70 bg-card px-2.5 py-1">
                <strong className="font-medium text-foreground">{enabledWorkflows}</strong> workflows
              </span>
            )}
            {alertCount > 0 && (
              <button
                type="button"
                onClick={() => handleSubChange("delegation")}
                className="inline-flex cursor-pointer items-center rounded-md outline-none transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring/50"
                title="View unacknowledged delegation alerts"
              >
                <Badge variant="error" dot>{alertCount} unacked</Badge>
              </button>
            )}
          </div>
        )}
      </div>

      {activeSub === "cli" && <CLIAgentsClient />}
      {activeSub === "model" && (
        <ModelAgentsClient
          embedded
          externalSelectedId={inspectModelRunId}
          onConsumeExternalSelected={() => setInspectModelRunId(null)}
          onOpenDelegationTab={() => handleSubChange("delegation")}
        />
      )}
      {activeSub === "delegation" && (
        <DelegationDashboardClient
          embedded
          onInspectModelRun={handleInspectModelRun}
          onOpenCliTab={() => handleSubChange("cli")}
        />
      )}
    </div>
  );
}
