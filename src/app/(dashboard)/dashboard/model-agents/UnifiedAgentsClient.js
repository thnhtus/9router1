"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { SegmentedControl, Button } from "@/shared/components";
import ModelAgentsClient from "./ModelAgentsClient";
import DelegationDashboardClient from "../delegation/DelegationDashboardClient";

export default function UnifiedAgentsClient() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const rawTab = searchParams.get("tab");
  const activeTab = rawTab === "delegation" ? "delegation" : "runs";

  const [alertCount, setAlertCount] = useState(0);
  const [inspectRunId, setInspectRunId] = useState(null);

  const loadAlertCount = useCallback(async () => {
    try {
      const res = await fetch("/api/delegation/alerts?acknowledged=0&limit=1", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setAlertCount(Number(data.unacknowledgedCount || 0));
      }
    } catch {
      // ignore transient errors
    }
  }, []);

  useEffect(() => {
    const init = setTimeout(loadAlertCount, 0);
    const t = setInterval(loadAlertCount, 15000);
    return () => {
      clearTimeout(init);
      clearInterval(t);
    };
  }, [loadAlertCount]);

  const switchTab = useCallback((nextTab) => {
    const target = nextTab === "delegation" ? "delegation" : "runs";
    router.replace(`/dashboard/model-agents?tab=${target}`, { scroll: false });
  }, [router]);

  const handleInspectModelRun = useCallback((runId) => {
    if (!runId) return;
    setInspectRunId(runId);
    switchTab("runs");
  }, [switchTab]);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">
            Workspace / orchestration & guardrails
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Model Agents & Delegation
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Run independent model tasks, correlate live chat traffic, and monitor bounded delegation guardrails.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link href="/dashboard/cli-agents">
            <Button size="sm" variant="outline">CLI Agents & Workflows</Button>
          </Link>
          <SegmentedControl
            value={activeTab}
            onChange={switchTab}
            options={[
              { value: "runs", label: "Runs & Graph", icon: "smart_toy" },
              {
                value: "delegation",
                label: alertCount > 0 ? `Delegation (${alertCount})` : "Delegation & Guardrails",
                icon: "shield_person",
              },
            ]}
          />
        </div>
      </div>

      {activeTab === "delegation" ? (
        <DelegationDashboardClient embedded onInspectModelRun={handleInspectModelRun} />
      ) : (
        <ModelAgentsClient
          embedded
          externalSelectedId={inspectRunId}
          onConsumeExternalSelected={() => setInspectRunId(null)}
          onOpenDelegationTab={() => switchTab("delegation")}
        />
      )}
    </div>
  );
}
