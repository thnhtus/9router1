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
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-black/[0.06] bg-card/60 px-3 py-2.5 shadow-soft dark:border-white/[0.07]">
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

        {summary && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.06] bg-background/80 px-2.5 py-1 text-muted-foreground tabular-nums dark:border-white/[0.08]">
              <span
                className={`size-1.5 rounded-full ${activeCount > 0 ? "animate-pulse bg-blue-500" : "bg-muted-foreground/40"}`}
                aria-hidden="true"
              />
              <strong className="font-medium text-foreground">{activeCount}</strong> active
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.06] bg-background/80 px-2.5 py-1 text-muted-foreground tabular-nums dark:border-white/[0.08]">
              <span className="material-symbols-outlined text-[14px] text-muted-foreground" aria-hidden="true">account_tree</span>
              <strong className="font-medium text-foreground">{enabledWorkflows}</strong> workflows
            </span>
            {alertCount > 0 && (
              <button
                type="button"
                onClick={() => handleSubChange("delegation")}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg transition-opacity hover:opacity-85"
                title="View unacknowledged delegation alerts"
              >
                <Badge variant="error" dot>{alertCount} unacked {alertCount === 1 ? "alert" : "alerts"}</Badge>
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
