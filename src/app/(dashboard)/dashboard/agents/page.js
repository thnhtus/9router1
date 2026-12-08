"use client";

import { useEffect, useState, useCallback } from "react";
import dynamic from "next/dynamic";
import Card from "@/shared/components/Card";
import { Button, Badge, Input, Toggle } from "@/shared/components";

const ByAgentChart = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/ByAgentChart"), { ssr: false });

// Standalone monitor: live requests tagged with x-rig/x-seat (from pi-openrig seats),
// plus passive Delegation Red-Flag Alerts (error-loop, scope-drift, mcp-policy-denied).
export default function AgentsPage() {
  const [byAgent, setByAgent] = useState({});
  const [loading, setLoading] = useState(true);
  const [alerts, setAlerts] = useState([]);
  const [unackCount, setUnackCount] = useState(0);
  const [filterType, setFilterType] = useState("all");
  const [onlyUnack, setOnlyUnack] = useState(false);
  const [showThresholds, setShowThresholds] = useState(false);
  const [monitorCfg, setMonitorCfg] = useState({
    enabled: true,
    loopThreshold: 3,
    maxDistinctFiles: 12,
    sensitivePathPatterns: ["**/auth/**", "**/payment*/**", "**/migrations/**", "**/.env*"],
    fireAutomation: false,
    retentionDays: 14,
    loopBreakerNudge: false,
    autoEscalateOnLoop: false,
    escalationModel: "",
  });
  const [patternsText, setPatternsText] = useState("**/auth/**\n**/payment*/**\n**/migrations/**\n**/.env*");
  const [savingCfg, setSavingCfg] = useState(false);
  const [cfgMsg, setCfgMsg] = useState("");

  const loadAlerts = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ limit: "50" });
      if (onlyUnack) qs.set("acknowledged", "0");
      if (filterType !== "all") qs.set("type", filterType);
      const res = await fetch(`/api/delegation/alerts?${qs.toString()}`, { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setAlerts(data.alerts || []);
        setUnackCount(data.unacknowledgedCount || 0);
      }
    } catch {
      // ignore transient errors
    }
  }, [filterType, onlyUnack]);

  useEffect(() => {
    fetch("/api/usage/stats?period=today")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setByAgent(d.byAgent || {}))
      .finally(() => setLoading(false));

    fetch("/api/settings", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.delegationMonitor) {
          setMonitorCfg(d.delegationMonitor);
          setPatternsText((d.delegationMonitor.sensitivePathPatterns || []).join("\n"));
        }
      })
      .catch(() => {});

    const es = new EventSource("/api/usage/stream");
    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        if (data.byAgent) setByAgent(data.byAgent);
      } catch {}
    };
    es.onerror = () => setLoading(false);
    return () => es.close();
  }, []);

  useEffect(() => {
    const init = setTimeout(loadAlerts, 0);
    const t = setInterval(loadAlerts, 5000);
    return () => {
      clearTimeout(init);
      clearInterval(t);
    };
  }, [loadAlerts]);

  const acknowledge = async (id) => {
    await fetch(`/api/delegation/alerts/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ acknowledged: true }),
    });
    loadAlerts();
  };

  const clearAcknowledged = async () => {
    await fetch("/api/delegation/alerts?acknowledgedOnly=1", { method: "DELETE" });
    loadAlerts();
  };

  const saveMonitorConfig = async () => {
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
    } catch (err) {
      setCfgMsg(err.message);
    } finally {
      setSavingCfg(false);
    }
  };

  const hasAny = Object.keys(byAgent).length > 0;

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div>
        <h1 className="text-lg font-semibold text-foreground">Agents (Rig / Seat)</h1>
        <p className="text-sm text-muted-foreground">
          Requests tagged with x-rig / x-seat headers, plus passive delegation red-flag alerts.
        </p>
      </div>

      {!loading && !hasAny && (
        <Card padding="md"><p className="text-sm text-muted-foreground">No tagged rig/seat traffic yet. Requests sent with x-rig and x-seat headers will show up here in real time.</p></Card>
      )}

      {hasAny && (
        <div className="min-w-0">
          <ByAgentChart byAgent={byAgent} />
        </div>
      )}

      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-semibold tracking-tight">Delegation Red-Flag Alerts</h2>
            {unackCount > 0 && <Badge variant="error">{unackCount} active</Badge>}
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
              <option value="shell-danger">Shell danger</option>
              <option value="mcp-policy-denied">MCP policy denied</option>
            </select>
            <Toggle checked={onlyUnack} onChange={setOnlyUnack} label="Unacknowledged only" />
            <Button size="sm" variant="outline" onClick={clearAcknowledged}>Clear acknowledged</Button>
            <Button size="sm" variant="ghost" onClick={() => setShowThresholds((v) => !v)}>
              {showThresholds ? "Hide thresholds" : "Thresholds"}
            </Button>
          </div>
        </div>

        {showThresholds && (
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
                Max distinct files before drift (2–200)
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

        <div className="divide-y">
          {alerts.length === 0 && (
            <p className="px-5 py-6 text-center text-sm text-muted-foreground">No delegation red-flag alerts recorded.</p>
          )}
          {alerts.map((a) => (
            <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={a.severity === "high" ? "error" : "warning"}>{a.alertType}</Badge>
                  <span className="font-mono text-muted-foreground">{a.sessionKey}</span>
                  {a.profileSlug && <Badge variant="default">profile: {a.profileSlug}</Badge>}
                  {a.acknowledged && <Badge variant="success">acknowledged</Badge>}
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
    </div>
  );
}
