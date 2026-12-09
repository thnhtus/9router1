"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Card from "@/shared/components/Card";
import { formatNumber } from "@/i18n/format";

const fmt = (n) => formatNumber(n || 0);

export default function AgentsOverviewStrip({ period = "today" }) {
  const [summary, setSummary] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/usage/agents-summary?period=${encodeURIComponent(period)}`, {
          cache: "no-store",
        });
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled) setSummary(data);
      } catch {
        // ignore transient network errors
      }
    };
    load();
    const timer = setInterval(load, 15000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [period]);

  if (!summary) return null;

  const cards = [
    {
      label: "Model Agent Runs",
      value: fmt(summary.modelAgents?.total),
      tone: "text-primary",
      note: `${fmt(summary.modelAgents?.active)} active · ${fmt(summary.modelAgents?.tokens)} tok`,
      href: "/dashboard/usage?tab=agents&sub=model",
    },
    {
      label: "CLI Agent Runs",
      value: fmt(summary.cliAgents?.total),
      tone: "text-info",
      note: `${fmt(summary.cliAgents?.active)} active · ${fmt(summary.cliAgents?.failed)} failed`,
      href: "/dashboard/usage?tab=agents&sub=cli",
    },
    {
      label: "Workflow Runs",
      value: fmt(summary.workflows?.total),
      tone: "text-success",
      note: `${fmt(summary.workflows?.enabled)} enabled · ${fmt(summary.workflows?.chatTriggers)} chat-trigger`,
      href: "/dashboard/usage?tab=agents&sub=cli",
    },
    {
      label: "Delegation Alerts",
      value: fmt(summary.unackedAlerts),
      tone: summary.unackedAlerts > 0 ? "text-warning" : "text-muted-foreground",
      note: `${fmt(summary.succeededRuns)} ok · ${fmt(summary.failedRuns)} failed`,
      href: "/dashboard/usage?tab=agents&sub=delegation",
    },
  ];

  return (
    <div className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
      {cards.map((c) => (
        <Link key={c.label} href={c.href} className="block min-w-0">
          <Card
            padding="sm"
            className="flex h-full min-w-0 flex-col gap-1 transition-colors hover:border-primary/40"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] text-muted-foreground">{c.label}</span>
              <span className="material-symbols-outlined text-[15px] text-muted-foreground" aria-hidden="true">
                arrow_forward
              </span>
            </div>
            <span className={`truncate text-xl font-semibold tracking-tight tabular-nums ${c.tone}`}>
              {c.value}
            </span>
            <span className="truncate text-[11px] text-muted-foreground">{c.note}</span>
          </Card>
        </Link>
      ))}
    </div>
  );
}
