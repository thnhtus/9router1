"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Card, Button, Badge, Input, Toggle, Modal } from "@/shared/components";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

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

export default function DelegationDashboardClient({ embedded = false, onInspectModelRun, onOpenCliTab } = {}) {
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
  const [scanFilter, setScanFilter] = useState("all");
  const [selectedScan, setSelectedScan] = useState(null);
  const [selectedAlert, setSelectedAlert] = useState(null);
  const [selectedTriage, setSelectedTriage] = useState(null);
  const [selectedRunId, setSelectedRunId] = useState(null);
  const [runDetail, setRunDetail] = useState(null);
  const [runDiff, setRunDiff] = useState(null);
  const [runInterventions, setRunInterventions] = useState([]);
  const [loadingRunDetail, setLoadingRunDetail] = useState(false);
  const [expandedPatchPath, setExpandedPatchPath] = useState(null);
  const [rollingBackPath, setRollingBackPath] = useState("");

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
    setSelectedAlert((prev) => (prev?.id === id ? { ...prev, acknowledged: true } : prev));
    loadOverview();
  };

  const openRunDetail = useCallback(async (id) => {
    setSelectedRunId(id);
    setRunDetail(null);
    setRunDiff(null);
    setRunInterventions([]);
    setExpandedPatchPath(null);
    setLoadingRunDetail(true);
    try {
      const [detailRes, diffRes, intRes] = await Promise.all([
        fetch(`/api/cli-agents/runs/${id}`, { cache: "no-store" }),
        fetch(`/api/cli-agents/runs/${id}/diff`, { cache: "no-store" }),
        fetch(`/api/cli-agents/runs/${id}/interventions`, { cache: "no-store" }),
      ]);
      if (detailRes.ok) setRunDetail(await detailRes.json());
      if (diffRes.ok) setRunDiff(await diffRes.json());
      if (intRes.ok) {
        const d = await intRes.json();
        setRunInterventions(d.interventions || []);
      }
    } catch {
      // ignore transient errors
    } finally {
      setLoadingRunDetail(false);
    }
  }, []);

  const rollbackFile = async (runId, filePath) => {
    setRollingBackPath(filePath);
    try {
      const res = await fetch(`/api/cli-agents/runs/${runId}/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths: [filePath] }),
      });
      if (res.ok) {
        await openRunDetail(runId);
        loadOverview();
      }
    } finally {
      setRollingBackPath("");
    }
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
  const scansData = overview?.scans;
  const guardrails = overview?.guardrails;
  const highRisk = overview?.highRiskTriage || [];

  const scanStats = scansData?.stats || { totalScans: 0, cleanScans: 0, flaggedScans: 0, toolScans: 0 };
  const scanItems = scansData?.items || [];
  const filteredScans = scanItems.filter((s) => {
    if (scanFilter === "flagged") return s.status === "flagged";
    if (scanFilter === "clean") return s.status === "clean";
    if (scanFilter === "tools") return s.toolCallCount > 0 || s.toolResultCount > 0;
    return true;
  });

  const filteredAlerts = (alertsData?.items || []).filter((a) => {
    if (onlyUnack && a.acknowledged) return false;
    if (filterType !== "all" && a.alertType !== filterType) return false;
    return true;
  });

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {!embedded ? (
          <div>
            <h1 className="text-lg font-semibold text-foreground">Delegation Tracking</h1>
            <p className="text-sm text-muted-foreground">
              Unified view of bounded CLI runs, workspace scope rollbacks, passive red-flag alerts, high-risk triage, and MCP policies.
            </p>
          </div>
        ) : (
          <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <span className="material-symbols-outlined text-[16px] text-primary" aria-hidden="true">verified_user</span>
              Passive guardrails &amp; delegation audit
            </span>
            <span className="hidden sm:inline">· Refreshes every 5s</span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {onOpenCliTab ? (
            <Button size="sm" icon="play_arrow" onClick={onOpenCliTab}>Launch Bounded Run</Button>
          ) : (
            <Link href="/dashboard/cli-agents">
              <Button size="sm" icon="play_arrow">Launch Bounded Run</Button>
            </Link>
          )}
          <Link href="/dashboard/prompt-instructions">
            <Button size="sm" variant="outline">Presets</Button>
          </Link>
          <Link href="/dashboard/mcp-hub">
            <Button size="sm" variant="outline">MCP Policies</Button>
          </Link>
          <Button size="sm" variant="ghost" icon="refresh" onClick={loadOverview} loading={loading}>Refresh</Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card padding="sm" className="flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">Bounded CLI Runs</p>
            <span className="material-symbols-outlined text-[16px] text-muted-foreground/70" aria-hidden="true">terminal</span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">{runs?.totalRuns ?? 0}</span>
            {(runs?.activeRuns ?? 0) > 0 && <Badge variant="info" dot>{runs.activeRuns} active</Badge>}
          </div>
          <p className="text-[11px] tabular-nums text-muted-foreground">
            advise {runs?.byLevel?.["advise-only"] ?? 0} · partial {runs?.byLevel?.partial ?? 0} · full {runs?.byLevel?.full ?? 0}
          </p>
        </Card>

        <Card padding="sm" className="flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">Workspace Scope &amp; Rollbacks</p>
            <span className="material-symbols-outlined text-[16px] text-muted-foreground/70" aria-hidden="true">undo</span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className={`text-2xl font-semibold tracking-tight tabular-nums ${(runs?.scopeTotals?.rolledBack ?? 0) > 0 ? "text-warning" : "text-foreground"}`}>{runs?.scopeTotals?.rolledBack ?? 0}</span>
            <span className="text-xs text-muted-foreground">rolled back</span>
          </div>
          <p className="text-[11px] tabular-nums text-muted-foreground">
            in {runs?.scopeTotals?.inScope ?? 0} · out {runs?.scopeTotals?.outOfScope ?? 0} · forb {runs?.scopeTotals?.forbidden ?? 0} · int {runs?.totalInterventions ?? 0}
          </p>
        </Card>

        <Card padding="sm" className="flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">Red-Flag Alerts</p>
            <span className="material-symbols-outlined text-[16px] text-muted-foreground/70" aria-hidden="true">warning</span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className={`text-2xl font-semibold tracking-tight tabular-nums ${(alertsData?.unacknowledgedCount ?? 0) > 0 ? "text-destructive" : "text-foreground"}`}>{alertsData?.unacknowledgedCount ?? 0}</span>
            <span className="text-xs text-muted-foreground">unacknowledged</span>
          </div>
          <p className="text-[11px] tabular-nums text-muted-foreground">
            loop {alertsData?.byType?.["error-loop"] ?? 0} · drift {alertsData?.byType?.["scope-drift"] ?? 0} · shell {alertsData?.byType?.["shell-danger"] ?? 0} · mcp {alertsData?.byType?.["mcp-policy-denied"] ?? 0}
          </p>
        </Card>

        <Card padding="sm" className="flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">Active Guardrails</p>
            <span className="material-symbols-outlined text-[16px] text-muted-foreground/70" aria-hidden="true">verified_user</span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-semibold tracking-tight tabular-nums text-primary">{scanStats.totalScans}</span>
            <span className="text-xs text-muted-foreground">proxy scans</span>
          </div>
          <p className="text-[11px] tabular-nums text-muted-foreground">
            clean {scanStats.cleanScans} · flagged {scanStats.flaggedScans} · MCP {guardrails?.mcpPolicies?.protectedCount ?? 0} · presets {guardrails?.presets?.enabledCount ?? 0}/{guardrails?.presets?.totalCount ?? 3}
          </p>
        </Card>
      </div>

      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-muted/40 text-foreground">
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]!">radar</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight">Monitored Proxy Activity</h2>
              <Badge variant="default">{scanStats.totalScans} scanned</Badge>
              {scanStats.flaggedScans > 0 && (
                <Badge variant="error" dot>{scanStats.flaggedScans} flagged</Badge>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border/70 bg-muted/30 p-0.5">
            {[
              { id: "all", label: `All (${scanItems.length})` },
              { id: "tools", label: `With tools (${scanItems.filter((s) => s.toolCallCount > 0 || s.toolResultCount > 0).length})` },
              { id: "flagged", label: `Flagged (${scanItems.filter((s) => s.status === "flagged").length})` },
              { id: "clean", label: `Clean (${scanItems.filter((s) => s.status === "clean").length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setScanFilter(tab.id)}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium tabular-nums transition-colors ${
                  scanFilter === tab.id
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        <div className="max-h-[min(46vh,500px)] overflow-auto">
          <table className="w-full min-w-[64rem] table-fixed text-sm">
            <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <tr className="border-b border-border/70">
                <th className="w-[10.5rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Time</th>
                <th className="w-[6.5rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Status</th>
                <th className="px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Session / Model</th>
                <th className="w-[12rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Trace Activity</th>
                <th className="w-[11.5rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Top Tools</th>
                <th className="w-[12rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Files / Alerts</th>
                <th className="w-[7rem] px-5 py-2.5 text-right text-xs font-medium text-muted-foreground">Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredScans.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center">
                    <div className="mx-auto flex max-w-sm flex-col items-center gap-1.5">
                      <span className="material-symbols-outlined text-[26px] text-muted-foreground/50" aria-hidden="true">radar</span>
                      <p className="text-sm font-medium text-foreground">No matching proxy scans</p>
                      <p className="text-xs text-muted-foreground">Proxy activity will appear here as requests flow through 9router.</p>
                    </div>
                  </td>
                </tr>
              )}
              {filteredScans.slice(0, 25).map((s) => (
                <tr
                  key={s.id}
                  onClick={() => setSelectedScan(s)}
                  className="cursor-pointer border-b border-border/50 transition-colors last:border-0 hover:bg-muted/30"
                >
                  <td className="px-5 py-3 text-xs tabular-nums text-muted-foreground">{fmtTime(s.timestamp)}</td>
                  <td className="px-5 py-3">
                    <Badge variant={s.status === "flagged" ? "error" : s.status === "clean" ? "success" : "default"} dot>
                      {s.status}
                    </Badge>
                  </td>
                  <td className="px-5 py-3">
                    <p className="truncate font-mono text-xs text-foreground">{s.model || "—"}</p>
                    <p className="truncate font-mono text-[11px] text-muted-foreground">
                      {s.rig || s.seat ? `${s.rig || "—"}/${s.seat || "—"}` : s.sessionKey}
                      {s.modelAgentRunId ? ` · ${s.modelAgentRunId.slice(-8)}` : ""}
                    </p>
                  </td>
                  <td className="px-5 py-3 text-xs tabular-nums text-muted-foreground">
                    <span>{s.messageCount} msgs · {s.toolCallCount} tools · {s.errorResultCount} errs</span>
                    {s.maxErrorStreak > 0 && (
                      <div className="mt-1">
                        <Badge variant={s.maxErrorStreak >= (s.loopThreshold || 3) ? "error" : "warning"}>
                          streak {s.maxErrorStreak}/{s.loopThreshold || 3}
                        </Badge>
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3 text-xs">
                    {s.toolsUsed?.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {s.toolsUsed.slice(0, 3).map((tu) => (
                          <span
                            key={tu.name}
                            className="inline-flex items-center rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] text-foreground"
                          >
                            {tu.name}×{tu.count}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-xs">
                    {s.alerts?.length > 0 || s.interventions?.nudged || s.interventions?.escalated ? (
                      <div className="flex flex-wrap gap-1">
                        {(s.alerts || []).map((al, idx) => (
                          <Badge key={idx} variant={al.severity === "high" ? "error" : "warning"}>{al.alertType}</Badge>
                        ))}
                        {s.interventions?.nudged && <Badge variant="default">nudged</Badge>}
                        {s.interventions?.escalated && (
                          <Badge variant="warning">
                            escalated{s.interventions.escalationTarget ? ` → ${s.interventions.escalationTarget}` : ""}
                          </Badge>
                        )}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">
                        {s.mutatingFiles?.length ? `${s.mutatingFiles.length} file(s)` : "No drift"}
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-right">
                    <div className="flex items-center justify-end gap-1">
                      {s.modelAgentRunId && onInspectModelRun && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={(e) => { e.stopPropagation(); onInspectModelRun(s.modelAgentRunId); }}
                        >
                          Inspect Run
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={(e) => { e.stopPropagation(); setSelectedScan(s); }}
                      >
                        Details
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-muted/40 text-foreground">
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]!">notification_important</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight">Live Red-Flag Alerts</h2>
              {(alertsData?.unacknowledgedCount ?? 0) > 0 && (
                <Badge variant="error" dot>{alertsData.unacknowledgedCount} active</Badge>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              size="sm"
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
            >
              <NativeSelectOption value="all">All types</NativeSelectOption>
              <NativeSelectOption value="error-loop">Error loop</NativeSelectOption>
              <NativeSelectOption value="scope-drift">Scope drift</NativeSelectOption>
              <NativeSelectOption value="shell-danger">Shell danger</NativeSelectOption>
              <NativeSelectOption value="mcp-policy-denied">MCP policy denied</NativeSelectOption>
            </NativeSelect>
            <Toggle size="sm" checked={onlyUnack} onChange={setOnlyUnack} label="Unacknowledged only" />
            <Button size="sm" variant="outline" onClick={clearAcknowledged}>Clear acknowledged</Button>
            <Button size="sm" variant="ghost" icon="tune" onClick={() => setShowThresholds((v) => !v)}>
              {showThresholds ? "Hide thresholds" : "Thresholds"}
            </Button>
          </div>
        </div>

        {showThresholds && monitorCfg && (
          <div className="flex flex-col gap-3 border-b border-border/70 bg-muted/20 px-5 py-4">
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
                className="min-h-16 w-full resize-y rounded-lg border border-input bg-background p-2.5 font-mono text-xs text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                value={patternsText}
                onChange={(e) => setPatternsText(e.target.value)}
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-3">
              <Toggle
                checked={!!monitorCfg.loopBreakerNudge}
                onChange={(v) => setMonitorCfg((c) => ({ ...c, loopBreakerNudge: v }))}
                label="Loop-breaker nudge"
              />
              <Toggle
                checked={!!monitorCfg.autoEscalateOnLoop}
                onChange={(v) => setMonitorCfg((c) => ({ ...c, autoEscalateOnLoop: v }))}
                label="Auto-escalate on loop"
              />
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Escalation model (non-smart fallback)
                <Input
                  type="text"
                  placeholder="e.g. anthropic/claude-opus-4-5"
                  value={String(monitorCfg.escalationModel ?? "")}
                  onChange={(e) => setMonitorCfg((c) => ({ ...c, escalationModel: e.target.value }))}
                />
              </label>
            </div>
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

        <div className="divide-y divide-border/50">
          {filteredAlerts.length === 0 && (
            <div className="px-5 py-10 text-center">
              <div className="mx-auto flex max-w-sm flex-col items-center gap-1.5">
                <span className="material-symbols-outlined text-[26px] text-emerald-500/70" aria-hidden="true">check_circle</span>
                <p className="text-sm font-medium text-foreground">No matching red-flag alerts</p>
                <p className="text-xs text-muted-foreground">Monitored sessions are operating within configured thresholds.</p>
              </div>
            </div>
          )}
          {filteredAlerts.map((a) => (
            <div
              key={a.id}
              onClick={() => setSelectedAlert(a)}
              className={`flex cursor-pointer flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs transition-colors hover:bg-muted/30 ${
                !a.acknowledged
                  ? a.severity === "high"
                    ? "border-l-2 border-l-destructive/70 bg-destructive/[0.02]"
                    : "border-l-2 border-l-amber-500/70 bg-amber-500/[0.02]"
                  : ""
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={a.severity === "high" ? "error" : "warning"}>{a.alertType}</Badge>
                  <span className="font-mono text-muted-foreground">{a.sessionKey}</span>
                  {a.profileSlug && <Badge variant="default">profile: {a.profileSlug}</Badge>}
                  {a.acknowledged && <Badge variant="success">acknowledged</Badge>}
                  <span className="tabular-nums text-muted-foreground">{fmtTime(a.createdAt)}</span>
                </div>
                <p className="mt-1 text-sm text-foreground break-all">{a.summary}</p>
                {a.affectedTargets?.length > 0 && (
                  <p className="mt-0.5 font-mono text-[11px] text-muted-foreground break-all">
                    Targets: {a.affectedTargets.join(", ")}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {a.modelAgentRunId && onInspectModelRun && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={(e) => { e.stopPropagation(); onInspectModelRun(a.modelAgentRunId); }}
                  >
                    Inspect Run
                  </Button>
                )}
                {!a.acknowledged && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={(e) => { e.stopPropagation(); acknowledge(a.id); }}
                  >
                    Acknowledge
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={(e) => { e.stopPropagation(); setSelectedAlert(a); }}
                >
                  Details
                </Button>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card padding="none" className="overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-border/70 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-muted/40 text-foreground">
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]!">security</span>
            </div>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight">Recent Bounded Runs</h2>
              <p className="text-xs text-muted-foreground">Scope verification and rollback audit per CLI run</p>
            </div>
          </div>
          {onOpenCliTab ? (
            <button type="button" onClick={onOpenCliTab} className="cursor-pointer text-xs font-medium text-primary hover:underline">
              Open CLI &amp; Workflows →
            </button>
          ) : (
            <Link href="/dashboard/cli-agents" className="text-xs font-medium text-primary hover:underline">
              Open CLI Agents →
            </Link>
          )}
        </div>
        <div className="max-h-[min(42vh,460px)] overflow-auto">
          <table className="w-full min-w-[54rem] table-fixed text-sm">
            <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <tr className="border-b border-border/70">
                <th className="w-[7.5rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Status</th>
                <th className="w-[7rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Agent</th>
                <th className="w-[7.5rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Level</th>
                <th className="px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Goal / Prompt</th>
                <th className="w-[11rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Scope (in/out/forb/rb)</th>
                <th className="w-[6rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Duration</th>
                <th className="w-[6rem] px-5 py-2.5 text-right text-xs font-medium text-muted-foreground">Action</th>
              </tr>
            </thead>
            <tbody>
              {(runs?.recentRuns || []).length === 0 && (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center">
                    <div className="mx-auto flex max-w-sm flex-col items-center gap-1.5">
                      <span className="material-symbols-outlined text-[26px] text-muted-foreground/50" aria-hidden="true">security</span>
                      <p className="text-sm font-medium text-foreground">No bounded CLI runs yet</p>
                      <p className="text-xs text-muted-foreground">Launch a bounded delegation run from the CLI &amp; Workflows tab.</p>
                    </div>
                  </td>
                </tr>
              )}
              {(runs?.recentRuns || []).map((r) => (
                <tr
                  key={r.id}
                  onClick={() => openRunDetail(r.id)}
                  className="cursor-pointer border-b border-border/50 transition-colors last:border-0 hover:bg-muted/30"
                >
                  <td className="px-5 py-3">
                    <Badge variant={STATUS_TONE[r.status] || "default"} dot>{r.status}</Badge>
                  </td>
                  <td className="px-5 py-3 font-mono text-xs text-foreground">{r.provider}</td>
                  <td className="px-5 py-3">
                    <Badge variant={r.delegationLevel === "advise-only" ? "info" : r.delegationLevel === "partial" ? "warning" : "default"}>
                      {r.delegationLevel}
                    </Badge>
                  </td>
                  <td className="px-5 py-3">
                    <p className="line-clamp-1 break-all text-xs text-foreground">{r.goal}</p>
                  </td>
                  <td className="px-5 py-3 font-mono text-xs tabular-nums text-muted-foreground">
                    {r.counts.inScope}/{r.counts.outOfScope}/{r.counts.forbidden}/{r.rolledBackCount}
                  </td>
                  <td className="px-5 py-3 text-xs tabular-nums text-muted-foreground">{duration(r)}</td>
                  <td className="px-5 py-3 text-right">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={(e) => { e.stopPropagation(); openRunDetail(r.id); }}
                    >
                      Details
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card padding="none" className="overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-border/70 px-5 py-4">
            <div className="flex items-center gap-2.5">
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]! text-muted-foreground">gavel</span>
              <h2 className="text-[15px] font-semibold tracking-tight">High-Risk Triage Floor (Jev)</h2>
            </div>
            <Link href="/dashboard/jev-router" className="text-xs font-medium text-primary hover:underline">
              Jev Router →
            </Link>
          </div>
          <div className="divide-y divide-border/50">
            {highRisk.length === 0 && (
              <div className="px-5 py-10 text-center">
                <div className="mx-auto flex max-w-xs flex-col items-center gap-1.5">
                  <span className="material-symbols-outlined text-[24px] text-muted-foreground/50" aria-hidden="true">gavel</span>
                  <p className="text-sm font-medium text-foreground">No high-risk triage decisions</p>
                  <p className="text-xs text-muted-foreground">Elevated-risk routing decisions will be logged here.</p>
                </div>
              </div>
            )}
            {highRisk.map((ev) => (
              <div
                key={ev.id}
                onClick={() => setSelectedTriage(ev)}
                className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs transition-colors hover:bg-muted/30"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="error">L{ev.level ?? "?"}</Badge>
                    <span className="font-mono font-medium text-foreground break-all">{ev.choice}</span>
                    {ev.riskReasons.map((reason) => (
                      <Badge key={reason} variant="warning">{reason}</Badge>
                    ))}
                  </div>
                  <p className="mt-0.5 text-muted-foreground">{ev.comboName} · {fmtTime(ev.createdAt)}</p>
                </div>
                <div className="flex items-center gap-2">
                  {ev.latencyMs != null && (
                    <span className="tabular-nums text-muted-foreground">{Math.round(ev.latencyMs)}ms</span>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(e) => { e.stopPropagation(); setSelectedTriage(ev); }}
                  >
                    Details
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card padding="none" className="overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-border/70 px-5 py-4">
            <div className="flex items-center gap-2.5">
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]! text-muted-foreground">policy</span>
              <h2 className="text-[15px] font-semibold tracking-tight">MCP Policies &amp; Presets</h2>
            </div>
            <Link href="/dashboard/mcp-hub" className="text-xs font-medium text-primary hover:underline">
              Configure →
            </Link>
          </div>
          <div className="divide-y divide-border/50">
            {(guardrails?.mcpPolicies?.items || []).length > 0 && (
              <div className="bg-muted/20 px-5 py-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                MCP Server Policies
              </div>
            )}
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
            {(guardrails?.presets?.items || []).length > 0 && (
              <div className="bg-muted/20 px-5 py-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                Prompt Presets
              </div>
            )}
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

      {/* Proxy Scan Detail Modal */}
      <Modal
        isOpen={!!selectedScan}
        onClose={() => setSelectedScan(null)}
        title="Proxy Scan Details"
        size="full"
        className="w-[95vw] sm:max-w-5xl"
        footer={
          <div className="flex items-center gap-2">
            {selectedScan?.modelAgentRunId && onInspectModelRun && (
              <Button onClick={() => { const id = selectedScan.modelAgentRunId; setSelectedScan(null); onInspectModelRun(id); }}>
                Inspect Model Run
              </Button>
            )}
            <Button variant="outline" onClick={() => setSelectedScan(null)}>Close</Button>
          </div>
        }
      >
        {selectedScan && (
          <div className="flex flex-col gap-4 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-md border bg-muted/20 p-3 sm:grid-cols-3 lg:grid-cols-4">
              <div>
                <p className="text-muted-foreground">Scan ID</p>
                <p className="font-mono text-foreground break-all">{selectedScan.id}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Time</p>
                <p className="text-foreground">{fmtTime(selectedScan.timestamp)}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Status</p>
                <div className="flex flex-wrap items-center gap-1">
                  <Badge variant={selectedScan.status === "flagged" ? "error" : selectedScan.status === "clean" ? "success" : "default"}>
                    {selectedScan.status}
                  </Badge>
                  {selectedScan.interventions?.nudged && <Badge variant="default">nudged</Badge>}
                  {selectedScan.interventions?.escalated && (
                    <Badge variant="warning">
                      escalated{selectedScan.interventions.escalationTarget ? ` → ${selectedScan.interventions.escalationTarget}` : ""}
                    </Badge>
                  )}
                </div>
              </div>
              <div>
                <p className="text-muted-foreground">Model</p>
                <p className="font-mono text-foreground break-all">{selectedScan.model || "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Session Key</p>
                <p className="font-mono text-foreground break-all">{selectedScan.sessionKey}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Rig / Seat</p>
                <p className="font-mono text-foreground">{selectedScan.rig || "—"} / {selectedScan.seat || "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Messages / Tools</p>
                <p className="tabular-nums text-foreground">
                  {selectedScan.messageCount} msgs · {selectedScan.toolCallCount} calls · {selectedScan.toolResultCount} results
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Errors / Streak</p>
                <p className="tabular-nums text-foreground">
                  {selectedScan.errorResultCount} errs · streak {selectedScan.maxErrorStreak}/{selectedScan.loopThreshold}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Alerts Emitted / Deduped</p>
                <p className="tabular-nums text-foreground">
                  {selectedScan.emittedCount} emitted · {selectedScan.dedupedCount} deduped
                </p>
              </div>
            </div>

            {selectedScan.toolsUsed?.length > 0 && (
              <div>
                <p className="mb-1.5 font-medium text-foreground">Tools Used</p>
                <div className="flex flex-wrap gap-1.5">
                  {selectedScan.toolsUsed.map((t) => (
                    <Badge key={t.name} variant="default">{t.name} ×{t.count}</Badge>
                  ))}
                </div>
              </div>
            )}

            {selectedScan.mutatingFiles?.length > 0 && (
              <div>
                <p className="mb-1.5 font-medium text-foreground">
                  Modified Files ({selectedScan.mutatingFiles.length}/{selectedScan.maxDistinctFiles})
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {selectedScan.mutatingFiles.map((f) => {
                    const isSens = (selectedScan.sensitiveHits || []).includes(f);
                    return (
                      <Badge key={f} variant={isSens ? "error" : "default"}>
                        {f}{isSens ? " (sensitive)" : ""}
                      </Badge>
                    );
                  })}
                </div>
              </div>
            )}

            {selectedScan.alerts?.length > 0 && (
              <div>
                <p className="mb-1.5 font-medium text-foreground">Triggered Alerts</p>
                <div className="flex flex-col gap-2">
                  {selectedScan.alerts.map((al, i) => (
                    <div key={i} className="rounded-md border border-destructive/30 bg-destructive/10 p-2.5">
                      <div className="flex items-center gap-2">
                        <Badge variant={al.severity === "high" ? "error" : "warning"}>{al.alertType}</Badge>
                        <span className="font-medium text-foreground">{al.summary}</span>
                      </div>
                      {al.affectedTargets?.length > 0 && (
                        <p className="mt-1 font-mono text-[11px] text-muted-foreground break-all">
                          {al.affectedTargets.join(", ")}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <p className="mb-1.5 font-medium text-foreground">
                Recent Tool Execution Trace ({selectedScan.recentTrace?.length || 0})
              </p>
              {!selectedScan.recentTrace?.length ? (
                <p className="rounded-md border p-3 text-muted-foreground">No tool results in this request payload.</p>
              ) : (
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full min-w-[54rem] text-left text-xs">
                    <thead className="bg-muted/30">
                      <tr className="border-b">
                        <th className="w-9 px-3 py-2">#</th>
                        <th className="w-28 px-3 py-2">Call ID</th>
                        <th className="w-40 px-3 py-2">Tool / Mode</th>
                        <th className="w-64 px-3 py-2">Target / Command</th>
                        <th className="w-32 px-3 py-2">Result / Hash</th>
                        <th className="px-3 py-2">Output Snippet</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedScan.recentTrace.map((t, idx) => (
                        <tr
                          key={idx}
                          className={`border-b last:border-0 ${t.isError ? "bg-destructive/5" : "hover:bg-muted/20"}`}
                        >
                          <td className="px-3 py-2 tabular-nums text-muted-foreground">{idx + 1}</td>
                          <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground">
                            {t.callId ? (
                              <span className="rounded bg-muted px-1.5 py-0.5">{t.callId}</span>
                            ) : "—"}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-medium text-foreground">{t.toolName}</span>
                              <Badge variant={t.mutating ? "warning" : "default"}>
                                {t.mutating ? "write" : "read"}
                              </Badge>
                            </div>
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] break-all">
                            {t.target && <p className="text-foreground">{t.target}</p>}
                            {t.action && t.action !== t.target && (
                              <p className="text-muted-foreground">{t.action}</p>
                            )}
                            {!t.target && !t.action && <span className="text-muted-foreground">—</span>}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge variant={t.isError ? "error" : "success"}>{t.isError ? "error" : "ok"}</Badge>
                              {t.errorHash && (
                                <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                                  #{t.errorHash}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground break-all">
                            {t.snippet || "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Alert Detail Modal */}
      <Modal
        isOpen={!!selectedAlert}
        onClose={() => setSelectedAlert(null)}
        title="Red-Flag Alert Details"
        size="xl"
        footer={
          <div className="flex items-center gap-2">
            {selectedAlert?.modelAgentRunId && onInspectModelRun && (
              <Button variant="outline" onClick={() => { const id = selectedAlert.modelAgentRunId; setSelectedAlert(null); onInspectModelRun(id); }}>
                Inspect Model Run
              </Button>
            )}
            {selectedAlert && !selectedAlert.acknowledged && (
              <Button onClick={() => acknowledge(selectedAlert.id)}>Acknowledge</Button>
            )}
            <Button variant="outline" onClick={() => setSelectedAlert(null)}>Close</Button>
          </div>
        }
      >
        {selectedAlert && (
          <div className="flex flex-col gap-4 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-md border bg-muted/20 p-3 sm:grid-cols-3 lg:grid-cols-4">
              <div>
                <p className="text-muted-foreground">Alert ID</p>
                <p className="font-mono text-foreground break-all">{selectedAlert.id}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Type / Severity</p>
                <div className="mt-0.5 flex items-center gap-1.5">
                  <Badge variant={selectedAlert.severity === "high" ? "error" : "warning"}>{selectedAlert.alertType}</Badge>
                  <span className="text-foreground">{selectedAlert.severity}</span>
                </div>
              </div>
              <div>
                <p className="text-muted-foreground">Status</p>
                <Badge variant={selectedAlert.acknowledged ? "success" : "warning"}>
                  {selectedAlert.acknowledged ? "acknowledged" : "unacknowledged"}
                </Badge>
              </div>
              <div>
                <p className="text-muted-foreground">Session Key</p>
                <p className="font-mono text-foreground break-all">{selectedAlert.sessionKey}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Rig / Seat</p>
                <p className="font-mono text-foreground">{selectedAlert.rig || "—"} / {selectedAlert.seat || "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Profile / Tool</p>
                <p className="font-mono text-foreground">{selectedAlert.profileSlug || "—"} / {selectedAlert.toolName || "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Count</p>
                <p className="tabular-nums text-foreground">{selectedAlert.consecutiveCount}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Signature</p>
                <p className="font-mono text-foreground break-all">{selectedAlert.signature}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Created At</p>
                <p className="text-foreground">{fmtTime(selectedAlert.createdAt)}</p>
              </div>
            </div>

            <div>
              <p className="mb-1 font-medium text-foreground">Summary</p>
              <p className="rounded-md border bg-muted/10 p-3 text-sm text-foreground break-all">{selectedAlert.summary}</p>
            </div>

            {selectedAlert.affectedTargets?.length > 0 && (
              <div>
                <p className="mb-1 font-medium text-foreground">Affected Targets ({selectedAlert.affectedTargets.length})</p>
                <div className="flex flex-wrap gap-1.5">
                  {selectedAlert.affectedTargets.map((t) => (
                    <Badge key={t} variant="default">{t}</Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Bounded Run Detail Modal */}
      <Modal
        isOpen={!!selectedRunId}
        onClose={() => setSelectedRunId(null)}
        title={`Bounded Run Details${runDetail?.provider ? ` (${runDetail.provider})` : ""}`}
        size="xl"
        footer={<Button variant="outline" onClick={() => setSelectedRunId(null)}>Close</Button>}
      >
        {loadingRunDetail ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Loading run details, diff, and interventions...</p>
        ) : !runDetail ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Run details unavailable.</p>
        ) : (
          <div className="flex flex-col gap-4 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-md border bg-muted/20 p-3 sm:grid-cols-3 lg:grid-cols-4">
              <div>
                <p className="text-muted-foreground">Run ID</p>
                <p className="font-mono text-foreground break-all">{runDetail.id}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Status / Level</p>
                <div className="mt-0.5 flex items-center gap-1.5">
                  <Badge variant={STATUS_TONE[runDetail.status] || "default"}>{runDetail.status}</Badge>
                  <Badge variant="info">{runDetail.delegationLevel || "full"}</Badge>
                </div>
              </div>
              <div>
                <p className="text-muted-foreground">Duration</p>
                <p className="tabular-nums text-foreground">{duration(runDetail)}</p>
              </div>
              <div className="col-span-2">
                <p className="text-muted-foreground">Workspace (cwd)</p>
                <p className="font-mono text-foreground break-all">{runDetail.cwd || "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Session / Parent</p>
                <p className="font-mono text-foreground break-all">
                  {runDetail.sessionRef || "—"} / {runDetail.parentRunId || "—"}
                </p>
              </div>
            </div>

            {runDetail.delegationContract && (
              <div className="rounded-md border p-3">
                <p className="mb-2 font-medium text-foreground">5-Part Delegation Contract</p>
                <div className="grid gap-2">
                  <p><span className="text-muted-foreground">Goal:</span> {runDetail.delegationContract.goal}</p>
                  <p className="font-mono"><span className="font-sans text-muted-foreground">In-Scope:</span> {(runDetail.delegationContract.inScope || []).join(", ") || "(unbounded)"}</p>
                  <p className="font-mono"><span className="font-sans text-muted-foreground">Out-of-Scope:</span> {(runDetail.delegationContract.outOfScope || []).join(", ") || "(none)"}</p>
                  <p><span className="text-muted-foreground">Ambiguity Protocol:</span> {runDetail.delegationContract.ambiguityProtocol}</p>
                </div>
              </div>
            )}

            <div>
              <p className="mb-1.5 font-medium text-foreground">Workspace Diff ({runDiff?.files?.length || 0} files)</p>
              {!runDiff?.available ? (
                <p className="rounded-md border p-3 text-muted-foreground">{runDiff?.reason || "Diff unavailable for this workspace."}</p>
              ) : runDiff.files.length === 0 ? (
                <p className="rounded-md border p-3 text-muted-foreground">No file changes detected relative to baseline.</p>
              ) : (
                <div className="divide-y rounded-md border">
                  {runDiff.files.map((f) => {
                    const isActive = ["queued", "running", "soft_interrupting"].includes(runDetail.status);
                    return (
                      <div key={f.path} className="p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={f.scopeClass === "forbidden" ? "error" : f.scopeClass === "out-of-scope" ? "warning" : "success"}>
                              {f.scopeClass}
                            </Badge>
                            <span className="font-mono text-foreground break-all">{f.path}</span>
                            {f.rolledBack && <Badge variant="info">rolled back</Badge>}
                          </div>
                          <div className="flex items-center gap-1.5">
                            {f.patch && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setExpandedPatchPath((p) => (p === f.path ? null : f.path))}
                              >
                                {expandedPatchPath === f.path ? "Hide patch" : "View patch"}
                              </Button>
                            )}
                            {!f.rolledBack && !isActive && (
                              <Button
                                size="sm"
                                variant="outline"
                                loading={rollingBackPath === f.path}
                                onClick={() => rollbackFile(runDetail.id, f.path)}
                              >
                                Rollback
                              </Button>
                            )}
                          </div>
                        </div>
                        {expandedPatchPath === f.path && f.patch && (
                          <pre className="mt-2 max-h-56 overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px] whitespace-pre-wrap">
                            {f.patch}
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {runInterventions.length > 0 && (
              <div>
                <p className="mb-1.5 font-medium text-foreground">Interventions ({runInterventions.length})</p>
                <div className="flex flex-col gap-2">
                  {runInterventions.map((iv) => (
                    <div key={iv.id} className="rounded-md border p-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="warning">{iv.triggerType}</Badge>
                        {iv.degraded && <Badge variant="default">degraded</Badge>}
                        <span className="text-muted-foreground">{fmtTime(iv.createdAt)}</span>
                      </div>
                      {iv.reason && <p className="mt-1 text-foreground">{iv.reason}</p>}
                      {iv.stateReport && (
                        <pre className="mt-1.5 max-h-40 overflow-auto rounded bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap">
                          {iv.stateReport}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {runDetail.logTail && (
              <div>
                <p className="mb-1.5 font-medium text-foreground">Log Tail</p>
                <pre className="max-h-48 overflow-auto rounded-md border bg-muted/30 p-2.5 font-mono text-[11px] whitespace-pre-wrap">
                  {runDetail.logTail}
                </pre>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* High-Risk Triage Detail Modal */}
      <Modal
        isOpen={!!selectedTriage}
        onClose={() => setSelectedTriage(null)}
        title="High-Risk Triage Decision (Jev)"
        size="xl"
        footer={<Button variant="outline" onClick={() => setSelectedTriage(null)}>Close</Button>}
      >
        {selectedTriage && (
          <div className="flex flex-col gap-4 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-md border bg-muted/20 p-3 sm:grid-cols-3 lg:grid-cols-4">
              <div>
                <p className="text-muted-foreground">Log ID</p>
                <p className="font-mono text-foreground">{selectedTriage.id}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Level / Status</p>
                <div className="mt-0.5 flex items-center gap-1.5">
                  <Badge variant="error">L{selectedTriage.level ?? "?"}</Badge>
                  <span className="text-foreground">HTTP {selectedTriage.status ?? "—"}</span>
                </div>
              </div>
              <div>
                <p className="text-muted-foreground">Latency / Confidence</p>
                <p className="tabular-nums text-foreground">
                  {selectedTriage.latencyMs != null ? `${Math.round(selectedTriage.latencyMs)}ms` : "—"} ·{" "}
                  {selectedTriage.confidence != null ? selectedTriage.confidence : "—"}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Combo / Router</p>
                <p className="font-mono text-foreground">{selectedTriage.comboName} ({selectedTriage.routerModel || "—"})</p>
              </div>
              <div>
                <p className="text-muted-foreground">Selected Model</p>
                <p className="font-mono text-foreground break-all">{selectedTriage.choice}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Jev Raw Choice</p>
                <p className="font-mono text-foreground break-all">{selectedTriage.jevChoice || "—"}</p>
              </div>
            </div>

            <div>
              <p className="mb-1.5 font-medium text-foreground">Risk Reasons</p>
              <div className="flex flex-wrap gap-1.5">
                {(selectedTriage.riskReasons || []).map((r) => (
                  <Badge key={r} variant="warning">{r}</Badge>
                ))}
              </div>
            </div>

            {selectedTriage.peers?.length > 0 && (
              <div>
                <p className="mb-1.5 font-medium text-foreground">Eligible Peers at L{selectedTriage.level}</p>
                <div className="flex flex-wrap gap-1.5">
                  {selectedTriage.peers.map((p) => (
                    <Badge key={p} variant="default">{p}</Badge>
                  ))}
                </div>
              </div>
            )}

            {selectedTriage.promptPreview && (
              <div>
                <p className="mb-1.5 font-medium text-foreground">Prompt Context Preview</p>
                <pre className="max-h-56 overflow-auto rounded-md border bg-muted/30 p-3 font-mono text-[11px] whitespace-pre-wrap">
                  {selectedTriage.promptPreview}
                </pre>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
