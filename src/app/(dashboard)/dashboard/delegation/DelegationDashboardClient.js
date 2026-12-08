"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Card, Button, Badge, Input, Toggle } from "@/shared/components";

const STATUS_TONE = {
  running: "info",
  queued: "warning",
  soft_interrupting: "warning",
  succeeded: "success",
  failed: "error",
  timeout: "error",
  stopped: "default",
  interrupted: "warning",
};

function fmtTime(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

function duration(run) {
  if (!run.startedAt) return "—";
  const end = run.endedAt ? new Date(run.endedAt).getTime() : Date.now();
  const secs = Math.max(0, Math.round((end - new Date(run.startedAt).getTime()) / 1000));
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m ${secs % 60}s`;
}

export default function DelegationDashboardClient() {
  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filterType, setFilterType] = useState("all");
  const [onlyUnack, setOnlyUnack] = useState(false);
  const [showThresholds, setShowThresholds] = useState(false);
  const [monitorCfg, setMonitorCfg] = useState(null);
  const [patternsText, setPatternsText] = useState("");
  const [savingCfg, setSavingCfg] = useState(false);
  const [cfgMsg, setCfgMsg] = useState("");

  const loadOverview = useCallback(async () => {
    try {
      const res = await fetch("/api/delegation/overview", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load delegation overview");
      setOverview(data);
      if (data.guardrails?.monitor) {
        setMonitorCfg((prev) => prev || data.guardrails.monitor);
        setPatternsText((prev) => prev || (data.guardrails.monitor.sensitivePathPatterns || []).join("\n"));
      }
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const init = setTimeout(loadOverview, 0);
    const t = setInterval(loadOverview, 5000);
    return () => {
      clearTimeout(init);
      clearInterval(t);
    };
  }, [loadOverview]);

  const acknowledge = async (id) => {
    await fetch(`/api/delegation/alerts/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ acknowledged: true }),
    });
    loadOverview();
  };

  const clearAcknowledged = async () => {
    await fetch("/api/delegation/alerts?acknowledgedOnly=1", { method: "DELETE" });
    loadOverview();
  };

  const saveMonitorConfig = async () => {
    if (!monitorCfg) return;
    setSavingCfg(true);
    setCfgMsg("");
    try {
      const next = {
        ...monitorCfg,
        loopThreshold: Number(monitorCfg.loopThreshold) || 3,
        maxDistinctFiles: Number(monitorCfg.maxDistinctFiles) || 12,
        sensitivePathPatterns: patternsText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
      };
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delegationMonitor: next }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save thresholds");
      if (data.delegationMonitor) setMonitorCfg(data.delegationMonitor);
      setCfgMsg("Saved");
      loadOverview();
    } catch (err) {
      setCfgMsg(err.message);
    } finally {
      setSavingCfg(false);
    }
  };

  const runs = overview?.runs;
  const alertsData = overview?.alerts;
  const guardrails = overview?.guardrails;
  const highRisk = overview?.highRiskTriage || [];

  const filteredAlerts = (alertsData?.items || []).filter((a) => {
    if (onlyUnack && a.acknowledged) return false;
    if (filterType !== "all" && a.alertType !== filterType) return false;
    return true;
  });

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-foreground">Delegation Tracking</h1>
          <p className="text-sm text-muted-foreground">
            Unified view of bounded CLI runs, workspace scope rollbacks, passive red-flag alerts, high-risk triage, and MCP policies.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/dashboard/cli-agents">
            <Button size="sm">Launch Bounded Run</Button>
          </Link>
          <Link href="/dashboard/prompt-instructions">
            <Button size="sm" variant="outline">Presets</Button>
          </Link>
          <Link href="/dashboard/mcp-hub">
            <Button size="sm" variant="outline">MCP Policies</Button>
          </Link>
          <Button size="sm" variant="ghost" onClick={loadOverview} loading={loading}>Refresh</Button>
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card padding="md">
          <p className="text-xs text-muted-foreground">Bounded CLI Runs</p>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums">{runs?.totalRuns ?? 0}</span>
            {(runs?.activeRuns ?? 0) > 0 && <Badge variant="info">{runs.activeRuns} active</Badge>}
          </div>
          <p className="mt-2 text-xs tabular-nums text-muted-foreground">
            advise {runs?.byLevel?.["advise-only"] ?? 0} · partial {runs?.byLevel?.partial ?? 0} · full {runs?.byLevel?.full ?? 0}
          </p>
        </Card>

        <Card padding="md">
          <p className="text-xs text-muted-foreground">Workspace Scope & Rollbacks</p>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums">{runs?.scopeTotals?.rolledBack ?? 0}</span>
            <span className="text-xs text-muted-foreground">rolled back</span>
          </div>
          <p className="mt-2 text-xs tabular-nums text-muted-foreground">
            in {runs?.scopeTotals?.inScope ?? 0} · out {runs?.scopeTotals?.outOfScope ?? 0} · forbidden {runs?.scopeTotals?.forbidden ?? 0} · int {runs?.totalInterventions ?? 0}
          </p>
        </Card>

        <Card padding="md">
          <p className="text-xs text-muted-foreground">Red-Flag Alerts</p>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums">{alertsData?.unacknowledgedCount ?? 0}</span>
            <span className="text-xs text-muted-foreground">unacknowledged</span>
          </div>
          <p className="mt-2 text-xs tabular-nums text-muted-foreground">
            loop {alertsData?.byType?.["error-loop"] ?? 0} · drift {alertsData?.byType?.["scope-drift"] ?? 0} · mcp {alertsData?.byType?.["mcp-policy-denied"] ?? 0}
          </p>
        </Card>

        <Card padding="md">
          <p className="text-xs text-muted-foreground">Active Guardrails</p>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums">{guardrails?.mcpPolicies?.protectedCount ?? 0}</span>
            <span className="text-xs text-muted-foreground">MCP profiles bounded</span>
          </div>
          <p className="mt-2 text-xs tabular-nums text-muted-foreground">
            monitor {guardrails?.monitor?.enabled ? `ON (≥${guardrails.monitor.loopThreshold})` : "OFF"} · presets {guardrails?.presets?.enabledCount ?? 0}/{guardrails?.presets?.totalCount ?? 3}
          </p>
        </Card>
      </div>

      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-semibold tracking-tight">Live Red-Flag Alerts</h2>
            {(alertsData?.unacknowledgedCount ?? 0) > 0 && (
              <Badge variant="error">{alertsData.unacknowledgedCount} active</Badge>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="h-8 rounded-md border bg-background px-2 text-xs text-foreground"
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
            >
              <option value="all">All types</option>
              <option value="error-loop">Error loop</option>
              <option value="scope-drift">Scope drift</option>
              <option value="mcp-policy-denied">MCP policy denied</option>
            </select>
            <Toggle checked={onlyUnack} onChange={setOnlyUnack} label="Unacknowledged only" />
            <Button size="sm" variant="outline" onClick={clearAcknowledged}>Clear acknowledged</Button>
            <Button size="sm" variant="ghost" onClick={() => setShowThresholds((v) => !v)}>
              {showThresholds ? "Hide thresholds" : "Thresholds"}
            </Button>
          </div>
        </div>

        {showThresholds && monitorCfg && (
          <div className="flex flex-col gap-3 border-b bg-muted/20 px-5 py-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <Toggle
                checked={!!monitorCfg.enabled}
                onChange={(v) => setMonitorCfg((c) => ({ ...c, enabled: v }))}
                label="Passive monitor enabled"
              />
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Error loop threshold (2–20)
                <Input
                  type="number"
                  min={2}
                  max={20}
                  value={String(monitorCfg.loopThreshold ?? 3)}
                  onChange={(e) => setMonitorCfg((c) => ({ ...c, loopThreshold: Number(e.target.value) }))}
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Max distinct files (2–200)
                <Input
                  type="number"
                  min={2}
                  max={200}
                  value={String(monitorCfg.maxDistinctFiles ?? 12)}
                  onChange={(e) => setMonitorCfg((c) => ({ ...c, maxDistinctFiles: Number(e.target.value) }))}
                />
              </label>
            </div>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              Sensitive path patterns (one glob per line)
              <textarea
                className="min-h-16 w-full resize-y rounded-md border bg-background p-2 font-mono text-xs text-foreground"
                value={patternsText}
                onChange={(e) => setPatternsText(e.target.value)}
              />
            </label>
            <div className="flex items-center justify-between gap-3">
              <Toggle
                checked={!!monitorCfg.fireAutomation}
                onChange={(v) => setMonitorCfg((c) => ({ ...c, fireAutomation: v }))}
                label="Fire delegation-alert automation hooks"
              />
              <div className="flex items-center gap-2">
                {cfgMsg && <span className="text-xs text-muted-foreground">{cfgMsg}</span>}
                <Button size="sm" onClick={saveMonitorConfig} loading={savingCfg}>Save thresholds</Button>
              </div>
            </div>
          </div>
        )}

        <div className="divide-y">
          {filteredAlerts.length === 0 && (
            <p className="px-5 py-6 text-center text-sm text-muted-foreground">No matching red-flag alerts.</p>
          )}
          {filteredAlerts.map((a) => (
            <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={a.severity === "high" ? "error" : "warning"}>{a.alertType}</Badge>
                  <span className="font-mono text-muted-foreground">{a.sessionKey}</span>
                  {a.profileSlug && <Badge variant="default">profile: {a.profileSlug}</Badge>}
                  {a.acknowledged && <Badge variant="success">acknowledged</Badge>}
                  <span className="text-muted-foreground">{fmtTime(a.createdAt)}</span>
                </div>
                <p className="mt-1 text-sm text-foreground break-all">{a.summary}</p>
                {a.affectedTargets?.length > 0 && (
                  <p className="mt-0.5 font-mono text-[11px] text-muted-foreground break-all">
                    Targets: {a.affectedTargets.join(", ")}
                  </p>
                )}
              </div>
              {!a.acknowledged && (
                <Button size="sm" variant="outline" onClick={() => acknowledge(a.id)}>Acknowledge</Button>
              )}
            </div>
          ))}
        </div>
      </Card>

      <Card padding="none" className="overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b px-5 py-4">
          <h2 className="text-[15px] font-semibold tracking-tight">Recent Bounded Runs</h2>
          <Link href="/dashboard/cli-agents" className="text-xs text-primary hover:underline">
            Open CLI Agents →
          </Link>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[54rem] table-fixed text-sm">
            <thead className="bg-card">
              <tr className="border-b">
                <th className="w-[7rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Status</th>
                <th className="w-[7rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Agent</th>
                <th className="w-[7rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Level</th>
                <th className="px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Goal / Prompt</th>
                <th className="w-[11rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Scope (in/out/forb/rb)</th>
                <th className="w-[6rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Duration</th>
              </tr>
            </thead>
            <tbody>
              {(runs?.recentRuns || []).length === 0 && (
                <tr><td colSpan={6} className="px-5 py-6 text-center text-muted-foreground">No local CLI agent runs yet.</td></tr>
              )}
              {(runs?.recentRuns || []).map((r) => (
                <tr key={r.id} className="border-b last:border-0">
                  <td className="px-5 py-2.5">
                    <Badge variant={STATUS_TONE[r.status] || "default"} dot>{r.status}</Badge>
                  </td>
                  <td className="px-5 py-2.5 font-mono text-xs">{r.provider}</td>
                  <td className="px-5 py-2.5">
                    <Badge variant={r.delegationLevel === "advise-only" ? "info" : r.delegationLevel === "partial" ? "warning" : "default"}>
                      {r.delegationLevel}
                    </Badge>
                  </td>
                  <td className="px-5 py-2.5">
                    <p className="line-clamp-1 break-all text-xs">{r.goal}</p>
                  </td>
                  <td className="px-5 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                    {r.counts.inScope}/{r.counts.outOfScope}/{r.counts.forbidden}/{r.rolledBackCount}
                  </td>
                  <td className="px-5 py-2.5 text-xs tabular-nums text-muted-foreground">{duration(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card padding="none" className="overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b px-5 py-4">
            <h2 className="text-[15px] font-semibold tracking-tight">High-Risk Triage Floor (Jev)</h2>
            <Link href="/dashboard/jev-router" className="text-xs text-primary hover:underline">
              Jev Router →
            </Link>
          </div>
          <div className="divide-y">
            {highRisk.length === 0 && (
              <p className="px-5 py-6 text-center text-sm text-muted-foreground">No high-risk triage decisions logged yet.</p>
            )}
            {highRisk.map((ev) => (
              <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="error">L{ev.level ?? "?"}</Badge>
                    <span className="font-mono font-medium text-foreground break-all">{ev.choice}</span>
                    {ev.riskReasons.map((reason) => (
                      <Badge key={reason} variant="warning">{reason}</Badge>
                    ))}
                  </div>
                  <p className="mt-0.5 text-muted-foreground">{ev.comboName} · {fmtTime(ev.createdAt)}</p>
                </div>
                {ev.latencyMs != null && (
                  <span className="tabular-nums text-muted-foreground">{Math.round(ev.latencyMs)}ms</span>
                )}
              </div>
            ))}
          </div>
        </Card>

        <Card padding="none" className="overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b px-5 py-4">
            <h2 className="text-[15px] font-semibold tracking-tight">MCP Policies & Presets</h2>
            <Link href="/dashboard/mcp-hub" className="text-xs text-primary hover:underline">
              Configure →
            </Link>
          </div>
          <div className="divide-y">
            {(guardrails?.mcpPolicies?.items || []).map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-xs">
                <div className="min-w-0">
                  <span className="font-medium text-foreground">{p.name}</span>
                  <span className="ml-2 font-mono text-muted-foreground">/{p.slug}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Badge variant={p.enabled ? "success" : "default"}>
                    {p.enabled ? `${p.mode} (${p.deniedCount} rules)` : "unrestricted"}
                  </Badge>
                </div>
              </div>
            ))}
            {(guardrails?.presets?.items || []).map((pr) => (
              <div key={pr.presetId} className="flex items-center justify-between gap-3 px-5 py-2.5 text-xs">
                <span className="text-foreground">{pr.name}</span>
                <Badge variant={pr.enabled ? "success" : "default"}>
                  {pr.enabled ? "enabled" : "off"}
                </Badge>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
