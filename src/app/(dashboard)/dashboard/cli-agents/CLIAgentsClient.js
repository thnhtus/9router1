"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { Card, Button, Input, Badge, Toggle, Modal, SegmentedControl } from "@/shared/components";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import AgentWorkflowsSection from "./AgentWorkflowsSection";

const ACTIVE = new Set(["queued", "running", "soft_interrupting"]);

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

function parseLinesInput(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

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
  const m = Math.floor(secs / 60);
  return `${m}m ${secs % 60}s`;
}

export default function CLIAgentsClient() {
  const [agents, setAgents] = useState([]);
  const [runs, setRuns] = useState([]);
  const [stats, setStats] = useState(null);
  const [automations, setAutomations] = useState([]);
  const [triggers, setTriggers] = useState(["webhook", "combo-fail", "task-done"]);
  const [supportedAgents, setSupportedAgents] = useState(["claude", "devin", "goose"]);
  const [autoModal, setAutoModal] = useState(null); // null | { id?, name, triggerType, agent, prompt, cwd, enabled, cooldownSeconds }
  const [savingAuto, setSavingAuto] = useState(false);
  const [autoFeedback, setAutoFeedback] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [provider, setProvider] = useState("");
  const [prompt, setPrompt] = useState("");
  const [cwd, setCwd] = useState("");
  const [launchMode, setLaunchMode] = useState("bounded"); // bounded | quick
  const [delegationLevel, setDelegationLevel] = useState("partial"); // full | partial | advise-only
  const [goal, setGoal] = useState("");
  const [inScopeText, setInScopeText] = useState("");
  const [outOfScopeText, setOutOfScopeText] = useState("");
  const [constraintsText, setConstraintsText] = useState("");
  const [ambiguityProtocol, setAmbiguityProtocol] = useState("stop-and-ask");
  const [autoInterrupt, setAutoInterrupt] = useState(false);
  const [parentRunId, setParentRunId] = useState(null);
  const [launchWarnings, setLaunchWarnings] = useState([]);
  const [spawning, setSpawning] = useState(false);
  const [detailId, setDetailId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [diffData, setDiffData] = useState(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [rollingBackPath, setRollingBackPath] = useState(null);
  const [expandedPatch, setExpandedPatch] = useState({});
  const [interventions, setInterventions] = useState([]);
  const [softInterrupting, setSoftInterrupting] = useState(false);
  const logRef = useRef(null);

  const spawnable = agents.filter((a) => a.spawnable);

  const loadRuns = useCallback(async () => {
    try {
      const res = await fetch("/api/cli-agents/runs", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load runs");
      setRuns(data.runs || []);
      setStats(data.stats || null);
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [aRes, rRes, auRes] = await Promise.all([
          fetch("/api/cli-agents", { cache: "no-store" }),
          fetch("/api/cli-agents/runs", { cache: "no-store" }),
          fetch("/api/cli-agents/automations", { cache: "no-store" }),
        ]);
        const aData = await aRes.json();
        const rData = await rRes.json();
        const auData = await auRes.json().catch(() => ({}));
        if (cancelled) return;
        const list = aData.agents || [];
        setAgents(list);
        const first = list.find((a) => a.spawnable && a.installed);
        if (first) setProvider(first.id);
        setRuns(rData.runs || []);
        setStats(rData.stats || null);
        setAutomations(auData.automations || []);
        setTriggers(auData.triggers || ["webhook", "combo-fail", "task-done"]);
        setSupportedAgents(auData.agents || ["claude", "devin", "goose"]);
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const hasActive = runs.some((r) => ACTIVE.has(r.status));
  useEffect(() => {
    const t = setInterval(loadRuns, hasActive ? 2000 : 8000);
    return () => clearInterval(t);
  }, [hasActive, loadRuns]);

  // Poll the open detail while its run is still active.
  useEffect(() => {
    if (!detailId) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/cli-agents/runs/${detailId}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setDetail(data);
      } catch {
        // ignore transient poll errors
      }
    };
    tick();
    const t = setInterval(tick, 1500);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [detailId]);

  const loadDiff = useCallback(async (id) => {
    if (!id) return;
    setLoadingDiff(true);
    try {
      const res = await fetch(`/api/cli-agents/runs/${id}/diff`, { cache: "no-store" });
      if (res.ok) setDiffData(await res.json());
    } catch {
      // ignore transient diff errors
    } finally {
      setLoadingDiff(false);
    }
  }, []);

  const loadInterventions = useCallback(async (id) => {
    if (!id) return;
    try {
      const res = await fetch(`/api/cli-agents/runs/${id}/interventions`, { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setInterventions(data.interventions || []);
      }
    } catch {
      // ignore transient errors
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      if (detailId) {
        loadDiff(detailId);
        loadInterventions(detailId);
      } else {
        setDiffData(null);
        setInterventions([]);
      }
    }, 0);
    return () => clearTimeout(t);
  }, [detailId, detail?.status, loadDiff, loadInterventions]);

  const softInterruptRun = async (id) => {
    setSoftInterrupting(true);
    setError("");
    try {
      const res = await fetch(`/api/cli-agents/runs/${id}/soft-interrupt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Operator requested soft-interrupt from dashboard" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to soft-interrupt run");
      if (data.run) setDetail(data.run);
      if (data.diffSummary) setDiffData((prev) => ({ ...(prev || {}), ...data.diffSummary, available: data.diffSummary.vcs === "git" }));
      await Promise.all([loadRuns(), loadInterventions(id), loadDiff(id)]);
    } catch (err) {
      setError(err.message);
    } finally {
      setSoftInterrupting(false);
    }
  };

  const redelegateNarrowed = (run) => {
    const contract = run.delegationContract || {};
    const safeFiles = (diffData?.files || [])
      .filter((f) => !f.rolledBack && f.scopeClass === "in-scope")
      .map((f) => f.path);
    const blockedFiles = (diffData?.files || [])
      .filter((f) => f.scopeClass === "forbidden" || f.scopeClass === "out-of-scope")
      .map((f) => f.path);
    const nextInScope = (contract.inScope?.length ? contract.inScope : safeFiles).filter((p) => !blockedFiles.includes(p));
    const nextOutOfScope = Array.from(new Set([...(contract.outOfScope || []), ...blockedFiles]));
    const latestReport = interventions.find((i) => i.stateReport)?.stateReport || "";

    setLaunchMode("bounded");
    setProvider(run.provider || provider);
    if (run.cwd) setCwd(run.cwd);
    setDelegationLevel("partial");
    setAmbiguityProtocol("stop-and-ask");
    setParentRunId(run.id);
    setGoal(
      latestReport
        ? `${contract.goal || "Continue narrowed task"}\n\nPrevious state report:\n${latestReport.slice(0, 800)}`
        : (contract.goal || ""),
    );
    setInScopeText(nextInScope.join("\n"));
    setOutOfScopeText(nextOutOfScope.join("\n"));
    setConstraintsText((contract.constraints || []).join("\n"));
    setDetailId(null);
    setDetail(null);
  };

  const rollbackFile = async (runId, filePath) => {
    setRollingBackPath(filePath);
    setError("");
    try {
      const res = await fetch(`/api/cli-agents/runs/${runId}/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths: [filePath] }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to roll back file");
      await loadDiff(runId);
      const rRes = await fetch(`/api/cli-agents/runs/${runId}`, { cache: "no-store" });
      if (rRes.ok) setDetail(await rRes.json());
    } catch (err) {
      setError(err.message);
    } finally {
      setRollingBackPath(null);
    }
  };

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [detail?.logTail]);

  const selectedAgent = agents.find((a) => a.id === provider) || null;
  const maxPromptChars = stats?.maxPromptChars || 24000;
  const canSpawn = launchMode === "quick"
    ? Boolean(provider && prompt.trim())
    : Boolean(provider && goal.trim());

  const spawn = async () => {
    if (!canSpawn) return;
    setSpawning(true);
    setError("");
    setLaunchWarnings([]);
    try {
      const payload = launchMode === "quick"
        ? { provider, prompt, cwd: cwd.trim() || undefined }
        : {
            provider,
            cwd: cwd.trim() || undefined,
            delegationLevel,
            parentRunId: parentRunId || undefined,
            delegationContract: {
              goal: goal.trim(),
              inScope: parseLinesInput(inScopeText),
              outOfScope: parseLinesInput(outOfScopeText),
              constraints: parseLinesInput(constraintsText),
              ambiguityProtocol,
              autoInterruptOnViolation: autoInterrupt,
            },
          };
      const res = await fetch("/api/cli-agents/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to spawn agent");
      if (Array.isArray(data.warnings) && data.warnings.length > 0) {
        setLaunchWarnings(data.warnings);
      }
      if (launchMode === "quick") setPrompt("");
      else {
        setGoal("");
        setParentRunId(null);
      }
      await loadRuns();
      if (data.run?.id) setDetailId(data.run.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setSpawning(false);
    }
  };

  const stopRun = async (id) => {
    try {
      const res = await fetch(`/api/cli-agents/runs/${id}/stop`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to stop run");
      await loadRuns();
      if (detailId === id) setDetail(data);
    } catch (err) {
      setError(err.message);
    }
  };

  const deleteRun = async (id) => {
    try {
      const res = await fetch(`/api/cli-agents/runs/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to delete run");
      }
      setDetailId(null);
      setDetail(null);
      await loadRuns();
    } catch (err) {
      setError(err.message);
    }
  };

  const loadAutomations = async () => {
    const res = await fetch("/api/cli-agents/automations", { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed to load automations");
    setAutomations(data.automations || []);
    setTriggers(data.triggers || ["webhook", "combo-fail", "task-done"]);
    setSupportedAgents(data.agents || ["claude", "devin", "goose"]);
  };

  const saveAutomation = async () => {
    setSavingAuto(true);
    setError("");
    try {
      const isEdit = !!autoModal.id;
      const res = await fetch("/api/cli-agents/automations", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isEdit ? { id: autoModal.id, ...autoModal } : autoModal),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save automation");
      setAutoModal(null);
      await loadAutomations();
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingAuto(false);
    }
  };

  const toggleAutomation = async (auto, enabled) => {
    try {
      const res = await fetch("/api/cli-agents/automations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: auto.id, enabled }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update automation");
      setAutomations((prev) => prev.map((item) => item.id === auto.id ? data.automation : item));
    } catch (err) {
      setError(err.message);
    }
  };

  const deleteAutomation = async (id) => {
    if (!window.confirm("Delete this automation?")) return;
    try {
      const res = await fetch(`/api/cli-agents/automations?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete automation");
      await loadAutomations();
    } catch (err) {
      setError(err.message);
    }
  };

  const fireAutomationTest = async (trigger) => {
    setAutoFeedback("");
    try {
      const res = await fetch(`/api/cli-agents/automations?trigger=${encodeURIComponent(trigger)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ combo: "test-combo", model: "test/provider-model", streak: 5, err: "manual test", taskId: "test-task" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to test trigger");
      await loadRuns();
      const firedCount = (data.results || []).filter((r) => r.fired).length;
      setAutoFeedback(`Trigger "${trigger}" fired: ${firedCount} agent(s) spawned.`);
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-muted/40 text-foreground">
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]!">terminal</span>
            </div>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight text-foreground">Spawn local CLI agent</h2>
              <p className="text-xs text-muted-foreground">
                Run a headless CLI agent on this machine. Only allowlisted agents can be spawned.
              </p>
            </div>
          </div>
          {stats && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-border/80 bg-background/80 px-2.5 py-1">
                <span className={`size-1.5 rounded-full ${stats.running > 0 ? "animate-pulse bg-blue-500" : "bg-muted-foreground/40"}`} aria-hidden="true" />
                <strong className="font-medium text-foreground">{stats.running}/{stats.maxConcurrency}</strong> running
              </span>
              <span className="rounded-lg border border-border/80 bg-background/80 px-2.5 py-1">
                <strong className="font-medium text-foreground">{stats.queued}</strong> queued
              </span>
              <span className="rounded-lg border border-border/80 bg-background/80 px-2.5 py-1">
                timeout <strong className="font-medium text-foreground">{Math.round(stats.timeoutMs / 1000)}s</strong>
              </span>
            </div>
          )}
        </div>
        <div className="flex flex-col gap-4 px-5 py-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              Agent
              <NativeSelect
                className="min-w-44"
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
              >
                {spawnable.length === 0 && <NativeSelectOption value="">No allowlisted agents</NativeSelectOption>}
                {spawnable.map((a) => (
                  <NativeSelectOption key={a.id} value={a.id} disabled={!a.installed}>
                    {a.name}{a.installed ? "" : " (not installed)"}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
            <label className="flex min-w-64 flex-1 flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              Working directory <span className="font-normal text-muted-foreground/80">(optional, under home or tmp)</span>
              <Input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="~/projects/app" />
            </label>
            <SegmentedControl
              size="sm"
              value={launchMode}
              onChange={setLaunchMode}
              options={[
                { value: "bounded", label: "Bounded Delegation" },
                { value: "quick", label: "Quick Prompt" },
              ]}
            />
            <Button onClick={spawn} loading={spawning} disabled={!canSpawn} icon="play_arrow">Spawn</Button>
          </div>

          {selectedAgent?.capabilities && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground/80">Capabilities</span>
              <Badge variant={selectedAgent.capabilities.postureEnforcement === "native" ? "success" : "warning"}>
                Posture: {selectedAgent.capabilities.postureEnforcement}
              </Badge>
              <Badge variant={selectedAgent.capabilities.softInterrupt ? "success" : "default"}>
                Soft-interrupt: {selectedAgent.capabilities.softInterrupt ? "native" : "stop + diff fallback"}
              </Badge>
              {parentRunId && (
                <Badge variant="info">
                  Re-delegating from {parentRunId}
                </Badge>
              )}
            </div>
          )}

          {launchMode === "quick" ? (
            <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              <span className="flex items-center justify-between">
                <span>Prompt</span>
                <span className="tabular-nums font-normal">{prompt.length.toLocaleString()}/{maxPromptChars.toLocaleString()}</span>
              </span>
              <textarea
                className="min-h-28 w-full resize-y rounded-lg border border-input bg-background p-3 text-sm text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Describe the task for the agent…"
              />
            </label>
          ) : (
            <div className="grid gap-3.5 rounded-xl border border-border/70 bg-muted/20 p-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                  Delegation Level
                  <NativeSelect
                    className="w-full"
                    value={delegationLevel}
                    onChange={(e) => {
                      const next = e.target.value;
                      setDelegationLevel(next);
                      setAmbiguityProtocol(next === "full" ? "assume-and-flag" : "stop-and-ask");
                    }}
                  >
                    <NativeSelectOption value="advise-only">Advise-only (read-only analysis)</NativeSelectOption>
                    <NativeSelectOption value="partial">Partial (guarded posture + checkpoints)</NativeSelectOption>
                    <NativeSelectOption value="full">Full (auto-edits within scope)</NativeSelectOption>
                  </NativeSelect>
                </label>
                <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                  Ambiguity Protocol
                  <NativeSelect
                    className="w-full"
                    value={ambiguityProtocol}
                    onChange={(e) => setAmbiguityProtocol(e.target.value)}
                  >
                    <NativeSelectOption value="stop-and-ask">Stop and ask before guessing</NativeSelectOption>
                    <NativeSelectOption value="assume-and-flag">Assume safest option &amp; flag in summary</NativeSelectOption>
                  </NativeSelect>
                </label>
              </div>
              <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                <span>1. Goal</span>
                <textarea
                  className="min-h-18 w-full resize-y rounded-lg border border-input bg-background p-2.5 text-sm text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  placeholder="Business or engineering outcome to achieve…"
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                  <span>2. Out-of-Scope / Do-Not-Touch <span className="font-normal">(one glob per line)</span></span>
                  <textarea
                    className="min-h-22 w-full resize-y rounded-lg border border-input bg-background p-2.5 font-mono text-xs text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                    value={outOfScopeText}
                    onChange={(e) => setOutOfScopeText(e.target.value)}
                    placeholder={"src/auth/**\npackage.json"}
                  />
                </label>
                <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                  <span>3. In-Scope Paths <span className="font-normal">(one glob per line; empty = unbounded)</span></span>
                  <textarea
                    className="min-h-22 w-full resize-y rounded-lg border border-input bg-background p-2.5 font-mono text-xs text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                    value={inScopeText}
                    onChange={(e) => setInScopeText(e.target.value)}
                    placeholder={"src/routes/products.js\ntests/unit/**"}
                  />
                </label>
              </div>
              <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                <span>4. Constraints <span className="font-normal">(one per line)</span></span>
                <textarea
                  className="min-h-16 w-full resize-y rounded-lg border border-input bg-background p-2.5 text-xs text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                  value={constraintsText}
                  onChange={(e) => setConstraintsText(e.target.value)}
                  placeholder={"Do not add new dependencies\nPreserve existing error shapes"}
                />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <Toggle
                  size="sm"
                  checked={autoInterrupt}
                  onChange={setAutoInterrupt}
                  label="Auto soft-interrupt when out-of-scope or forbidden files are touched"
                />
                {!inScopeText.trim() && (
                  <Badge variant="warning" icon="warning">
                    Unbounded scope: no In-Scope allowlist
                  </Badge>
                )}
              </div>
            </div>
          )}

          {launchWarnings.length > 0 && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              Launch warnings: {launchWarnings.map((w) => (w === "non_vcs_workspace" ? "Workspace is not a git repository (diff/rollback disabled)" : w === "unbounded_scope" ? "Unbounded In-Scope paths" : w)).join(" · ")}
            </div>
          )}
          {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>}
        </div>
      </Card>

      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span aria-hidden="true" className="material-symbols-outlined text-[18px]! text-muted-foreground">history</span>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight">CLI Agent Runs</h2>
              <p className="text-xs text-muted-foreground">Click any run to inspect logs, workspace diff, and interventions</p>
            </div>
          </div>
          <Badge variant="default">{runs.length} total</Badge>
        </div>
        <div className="max-h-[min(48vh,520px)] overflow-auto">
          <table className="w-full min-w-[56rem] table-fixed text-sm">
            <colgroup>
              <col className="w-[7.5rem]" />
              <col className="w-[7.5rem]" />
              <col className="w-[7.5rem]" />
              <col />
              <col className="w-[7rem]" />
              <col className="w-[11rem]" />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <tr className="border-b border-border/70">
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Status</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Agent</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Mode</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Prompt / Goal</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Duration</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Created</th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-2">
                      <span className="material-symbols-outlined animate-spin text-[16px]">progress_activity</span>
                      Loading runs…
                    </span>
                  </td>
                </tr>
              )}
              {!loading && runs.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-12 text-center">
                    <div className="mx-auto flex max-w-sm flex-col items-center gap-1.5">
                      <span className="material-symbols-outlined text-[28px] text-muted-foreground/50" aria-hidden="true">terminal</span>
                      <p className="text-sm font-medium text-foreground">No CLI agent runs yet</p>
                      <p className="text-xs text-muted-foreground">Configure a bounded delegation or quick prompt above and click Spawn.</p>
                    </div>
                  </td>
                </tr>
              )}
              {runs.map((run) => (
                <tr
                  key={run.id}
                  tabIndex={0}
                  role="button"
                  aria-label={`Open ${run.provider} run`}
                  className="cursor-pointer border-b border-border/50 outline-none transition-colors last:border-0 hover:bg-muted/40 focus-visible:bg-muted/50"
                  onClick={() => { setDetailId(run.id); setDetail(run); }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setDetailId(run.id);
                      setDetail(run);
                    }
                  }}
                >
                  <td className="px-5 py-3">
                    <Badge variant={STATUS_TONE[run.status] || "default"} dot>{run.status}</Badge>
                  </td>
                  <td className="px-5 py-3 font-mono text-xs text-foreground">{run.provider}</td>
                  <td className="px-5 py-3">
                    {run.delegationLevel ? (
                      <Badge variant={run.delegationLevel === "advise-only" ? "info" : run.delegationLevel === "partial" ? "warning" : "default"}>
                        {run.delegationLevel}
                      </Badge>
                    ) : (
                      <span className="text-xs text-muted-foreground">quick</span>
                    )}
                  </td>
                  <td className="px-5 py-3">
                    <p className="line-clamp-2 break-words text-[13px] text-foreground">{run.delegationContract?.goal || run.prompt}</p>
                  </td>
                  <td className="px-5 py-3 text-xs tabular-nums text-muted-foreground">{duration(run)}</td>
                  <td className="px-5 py-3 text-xs whitespace-nowrap tabular-nums text-muted-foreground">{fmtTime(run.createdAt)}</td>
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
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]!">bolt</span>
            </div>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight">Automations</h2>
              <p className="text-xs text-muted-foreground">
                Inbound triggers (webhook / task-done / combo-fail) that spawn a CLI agent automatically.
              </p>
            </div>
          </div>
          <Button size="sm" icon="add" onClick={() => setAutoModal({ name: `auto-${triggers[0] || "webhook"}-${Date.now()}`, triggerType: triggers[0] || "webhook", agent: supportedAgents[0], prompt: "", enabled: true, cooldownSeconds: 300, cwd: "" })}>
            New automation
          </Button>
        </div>
        {autoFeedback && (
          <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-primary/5 px-5 py-2 text-xs text-foreground">
            <span>{autoFeedback}</span>
            <button type="button" onClick={() => setAutoFeedback("")} className="text-muted-foreground hover:text-foreground">Dismiss</button>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] table-fixed text-sm">
            <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <tr className="border-b border-border/70">
                <th scope="col" className="w-[5.5rem] px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Enabled</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Name</th>
                <th scope="col" className="w-[9rem] px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Trigger</th>
                <th scope="col" className="w-[7rem] px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Agent</th>
                <th scope="col" className="w-[6.5rem] px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Cooldown</th>
                <th scope="col" className="w-[11rem] px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Last fired</th>
                <th scope="col" className="w-[12rem] px-5 py-2.5 text-right text-xs font-medium whitespace-nowrap text-muted-foreground">Actions</th>
              </tr>
            </thead>
            <tbody>
              {automations.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center">
                    <div className="mx-auto flex max-w-sm flex-col items-center gap-1.5">
                      <span className="material-symbols-outlined text-[26px] text-muted-foreground/50" aria-hidden="true">bolt</span>
                      <p className="text-sm font-medium text-foreground">No automations configured</p>
                      <p className="text-xs text-muted-foreground">Automatically spawn a CLI agent on combo failures, task completions, or webhooks.</p>
                    </div>
                  </td>
                </tr>
              )}
              {automations.map((auto) => (
                <tr key={auto.id} className="border-b border-border/50 transition-colors last:border-0 hover:bg-muted/30">
                  <td className="px-5 py-3">
                    <Toggle
                      size="sm"
                      checked={!!auto.enabled}
                      onChange={(v) => toggleAutomation(auto, v)}
                      aria-label={`Toggle ${auto.name}`}
                    />
                  </td>
                  <td className="truncate px-5 py-3 font-mono text-xs text-foreground" title={auto.name}>{auto.name}</td>
                  <td className="px-5 py-3"><Badge variant="default">{auto.triggerType}</Badge></td>
                  <td className="px-5 py-3"><Badge variant="info">{auto.agent}</Badge></td>
                  <td className="px-5 py-3 text-xs tabular-nums text-muted-foreground">{auto.cooldownSeconds}s</td>
                  <td className="px-5 py-3 text-xs whitespace-nowrap tabular-nums text-muted-foreground">{fmtTime(auto.lastFiredAt)}</td>
                  <td className="px-5 py-3">
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => fireAutomationTest(auto.triggerType)}
                      >
                        Test
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setAutoModal({ ...auto })}>Edit</Button>
                      <Button size="sm" variant="ghost" className="hover:text-destructive" onClick={() => deleteAutomation(auto.id)}>Delete</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <AgentWorkflowsSection />

      <Modal
        isOpen={!!autoModal}
        onClose={() => setAutoModal(null)}
        title={autoModal?.id ? "Edit automation" : "New automation"}
        size="md"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" onClick={() => setAutoModal(null)}>Cancel</Button>
            <Button onClick={saveAutomation} loading={savingAuto}>Save</Button>
          </div>
        }
      >
        {autoModal && (
          <div className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Name</span>
              <Input
                value={autoModal.name}
                onChange={(e) => setAutoModal({ ...autoModal, name: e.target.value })}
                placeholder="nightly-codex-fix"
              />
            </label>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Trigger</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={autoModal.triggerType}
                  onChange={(e) => setAutoModal({ ...autoModal, triggerType: e.target.value })}
                >
                  {triggers.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Agent</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={autoModal.agent}
                  onChange={(e) => setAutoModal({ ...autoModal, agent: e.target.value })}
                >
                  {supportedAgents.map((a) => (
                    <option key={a} value={a}>{a}</option>
                  ))}
                </select>
              </label>
            </div>
            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] uppercase tracking-wide text-muted-foreground">
                Prompt (supports {"{combo} {model} {err} {streak} {taskId}"})
              </span>
              <textarea
                className="custom-scrollbar min-h-28 rounded-md border bg-background p-3 font-mono text-xs"
                value={autoModal.prompt}
                onChange={(e) => setAutoModal({ ...autoModal, prompt: e.target.value })}
                placeholder="Fix combo {combo}: model {model} failed {streak} times. Error: {err}"
              />
            </label>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Working directory (optional)</span>
                <Input
                  value={autoModal.cwd || ""}
                  onChange={(e) => setAutoModal({ ...autoModal, cwd: e.target.value })}
                  placeholder="~/projects/app"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Cooldown (seconds)</span>
                <Input
                  type="number"
                  min={0}
                  value={String(autoModal.cooldownSeconds ?? 300)}
                  onChange={(e) => setAutoModal({ ...autoModal, cooldownSeconds: Number(e.target.value) || 0 })}
                />
              </label>
            </div>
            <Toggle
              checked={!!autoModal.enabled}
              onChange={(v) => setAutoModal({ ...autoModal, enabled: v })}
              label="Enabled"
            />
          </div>
        )}
      </Modal>

      <Modal
        isOpen={!!detailId}
        title={detail ? `${detail.provider} · ${detail.status}` : "Run detail"}
        size="full"
        footer={
          <div className="flex items-center justify-end gap-2">
            {detail && ACTIVE.has(detail.status) && (
              <>
                <Button variant="outline" loading={softInterrupting} onClick={() => softInterruptRun(detail.id)}>
                  Soft-Interrupt
                </Button>
                <Button variant="outline" onClick={() => stopRun(detail.id)}>Stop</Button>
              </>
            )}
            {detail && !ACTIVE.has(detail.status) && (
              <Button variant="outline" onClick={() => redelegateNarrowed(detail)}>Re-delegate Narrowed</Button>
            )}
            <Button variant="ghost" onClick={() => deleteRun(detailId)}>Delete</Button>
            <Button variant="outline" onClick={() => { setDetailId(null); setDetail(null); }}>Done</Button>
          </div>
        }
      >
        {!detail && <p className="text-sm text-muted-foreground">Loading…</p>}
        {detail && (
          <div className="flex flex-col gap-4">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[13px] sm:grid-cols-4">
              {[
                ["Run ID", detail.id],
                ["Status", detail.status],
                ["PID", detail.pid ?? "—"],
                ["Exit code", detail.exitCode ?? "—"],
                ["CWD", detail.cwd || "—"],
                ["Started", fmtTime(detail.startedAt)],
                ["Ended", fmtTime(detail.endedAt)],
                ["Duration", duration(detail)],
              ].map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{k}</dt>
                  <dd className="break-all">{v}</dd>
                </div>
              ))}
            </dl>
            {detail.error && (
              <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {detail.error}
              </div>
            )}
            <div>
              <p className="mb-1 text-[11px] uppercase tracking-wide text-muted-foreground">Prompt</p>
              <pre className="custom-scrollbar max-h-40 overflow-auto rounded-md border bg-muted/40 p-3 text-xs whitespace-pre-wrap break-all">{detail.prompt}</pre>
            </div>
            <div className="rounded-md border p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Workspace Diff Verification</p>
                  {diffData?.available && (
                    <div className="flex items-center gap-1.5 text-xs">
                      <Badge variant="success">{diffData.counts?.inScope || 0} in-scope</Badge>
                      <Badge variant="warning">{diffData.counts?.outOfScope || 0} out-of-scope</Badge>
                      <Badge variant="error">{diffData.counts?.forbidden || 0} forbidden</Badge>
                    </div>
                  )}
                </div>
                <Button size="sm" variant="ghost" onClick={() => loadDiff(detail.id)} loading={loadingDiff}>Refresh diff</Button>
              </div>
              {diffData && !diffData.available && (
                <p className="text-xs text-muted-foreground">{diffData.reason || "Diff verification unavailable for this workspace."}</p>
              )}
              {diffData?.available && diffData.files?.length === 0 && (
                <p className="text-xs text-muted-foreground">No workspace changes attributed to this run.</p>
              )}
              {diffData?.available && diffData.files?.length > 0 && (
                <div className="flex flex-col gap-2">
                  {diffData.files.map((f) => (
                    <div key={f.path} className="rounded border bg-muted/20 p-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <Badge variant={f.scopeClass === "forbidden" ? "error" : f.scopeClass === "out-of-scope" ? "warning" : "success"}>
                            {f.scopeClass}
                          </Badge>
                          <span className="font-mono break-all text-foreground">{f.path}</span>
                          <span className="text-muted-foreground">({f.changeType})</span>
                          {f.preExistingDirty && <Badge variant="default">pre-existing dirty</Badge>}
                          {f.rolledBack && <Badge variant="info">rolled back</Badge>}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {f.patch && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setExpandedPatch((p) => ({ ...p, [f.path]: !p[f.path] }))}
                            >
                              {expandedPatch[f.path] ? "Hide diff" : "View diff"}
                            </Button>
                          )}
                          {!f.rolledBack && !ACTIVE.has(detail.status) && (
                            <Button
                              size="sm"
                              variant="outline"
                              loading={rollingBackPath === f.path}
                              onClick={() => rollbackFile(detail.id, f.path)}
                            >
                              Rollback
                            </Button>
                          )}
                        </div>
                      </div>
                      {expandedPatch[f.path] && f.patch && (
                        <pre className="custom-scrollbar mt-2 max-h-48 overflow-auto rounded border bg-background p-2 font-mono text-[11px] whitespace-pre-wrap break-all">
                          {f.patch}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
            {interventions.length > 0 && (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
                <p className="mb-2 text-[11px] uppercase tracking-wide text-amber-700 dark:text-amber-300">
                  Interventions & State Reports ({interventions.length})
                </p>
                <div className="flex flex-col gap-2">
                  {interventions.map((iv) => (
                    <div key={iv.id} className="rounded border bg-background p-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge variant={iv.triggerType === "auto-violation" || iv.triggerType === "loop-warning" ? "error" : "warning"}>
                            {iv.triggerType}
                          </Badge>
                          {iv.degraded && <Badge variant="default">degraded fallback</Badge>}
                          <span className="text-muted-foreground">{fmtTime(iv.createdAt)}</span>
                        </div>
                      </div>
                      {iv.reason && <p className="mt-1 text-foreground">{iv.reason}</p>}
                      {iv.stateReport && (
                        <pre className="custom-scrollbar mt-2 max-h-40 overflow-auto rounded border bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap break-all">
                          {iv.stateReport}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div>
              <p className="mb-1 text-[11px] uppercase tracking-wide text-muted-foreground">Output</p>
              <pre
                ref={logRef}
                className="custom-scrollbar h-72 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap break-all"
              >
                {detail.logTail || "(no output yet)"}
              </pre>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}