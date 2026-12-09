"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, Button, Input, Badge, Toggle, Modal } from "@/shared/components";

const ACTIVE_WF = new Set(["queued", "running"]);

const STATUS_TONE = {
  running: "info",
  queued: "warning",
  succeeded: "success",
  failed: "error",
  stopped: "default",
  interrupted: "warning",
  pending: "default",
};

function fmtTime(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

function duration(run) {
  if (!run?.startedAt) return "—";
  const end = run.endedAt ? new Date(run.endedAt).getTime() : Date.now();
  const secs = Math.max(0, Math.round((end - new Date(run.startedAt).getTime()) / 1000));
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m ${secs % 60}s`;
}

function parseLines(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function defaultStep(type, defaultModel, defaultAgent) {
  const id = `step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  if (type === "model-agent") {
    return {
      id,
      name: "Analyze & Plan",
      type: "model-agent",
      model: defaultModel || "",
      system: "",
      prompt: "Analyze the task and produce a concrete implementation plan:\n{input}",
      onFailure: "stop",
    };
  }
  return {
    id,
    name: "Execute with CLI Agent",
    type: "cli-agent",
    agent: defaultAgent || "pi",
    cwd: "",
    delegationLevel: "partial",
    inScopeText: "",
    outOfScopeText: "",
    prompt: "Implement the plan below:\n{prevOutput}",
    autoInterruptOnViolation: false,
    onFailure: "stop",
  };
}

function normalizeStepsForForm(steps = []) {
  return steps.map((s, idx) => ({
    ...s,
    id: s.id || `step-${idx + 1}`,
    inScopeText: Array.isArray(s.inScope) ? s.inScope.join("\n") : (s.inScopeText || ""),
    outOfScopeText: Array.isArray(s.outOfScope) ? s.outOfScope.join("\n") : (s.outOfScopeText || ""),
  }));
}

function serializeStepsFromForm(steps = []) {
  return steps.map((s) => {
    if (s.type === "model-agent") {
      return {
        id: s.id,
        name: s.name || "Model Step",
        type: "model-agent",
        model: (s.model || "").trim(),
        system: (s.system || "").trim(),
        prompt: s.prompt || "",
        onFailure: s.onFailure || "stop",
      };
    }
    return {
      id: s.id,
      name: s.name || "CLI Step",
      type: "cli-agent",
      agent: s.agent || "pi",
      cwd: (s.cwd || "").trim() || undefined,
      delegationLevel: s.delegationLevel || "partial",
      inScope: parseLines(s.inScopeText),
      outOfScope: parseLines(s.outOfScopeText),
      prompt: s.prompt || "",
      autoInterruptOnViolation: Boolean(s.autoInterruptOnViolation),
      onFailure: s.onFailure || "stop",
    };
  });
}

export default function AgentWorkflowsSection() {
  const [workflows, setWorkflows] = useState([]);
  const [workflowRuns, setWorkflowRuns] = useState([]);
  const [triggers, setTriggers] = useState(["manual", "webhook", "combo-fail", "task-done", "delegation-alert", "chat-message"]);
  const [cliAgents, setCliAgents] = useState(["claude", "devin", "goose", "pi"]);
  const [models, setModels] = useState([]);
  const [wfModal, setWfModal] = useState(null);
  const [runModal, setRunModal] = useState(null); // { workflow, inputText }
  const [detailRunId, setDetailRunId] = useState(null);
  const [detailRun, setDetailRun] = useState(null);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  const loadAll = useCallback(async () => {
    try {
      const [wfRes, runRes] = await Promise.all([
        fetch("/api/agent-workflows", { cache: "no-store" }),
        fetch("/api/agent-workflows/runs", { cache: "no-store" }),
      ]);
      const wfData = await wfRes.json().catch(() => ({}));
      const runData = await runRes.json().catch(() => ({}));
      if (wfRes.ok) {
        setWorkflows(wfData.workflows || []);
        if (Array.isArray(wfData.triggers)) setTriggers(wfData.triggers);
        if (Array.isArray(wfData.cliAgents)) setCliAgents(wfData.cliAgents);
      }
      if (runRes.ok) {
        setWorkflowRuns(runData.runs || []);
      }
    } catch {
      // ignore transient poll errors
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(loadAll, 0);
    fetch("/api/v1/models", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const list = Array.isArray(d?.data) ? d.data.map((m) => m.id).filter(Boolean) : [];
        setModels(list);
      })
      .catch(() => {});
    return () => clearTimeout(t);
  }, [loadAll]);

  const hasActiveRun = workflowRuns.some((r) => ACTIVE_WF.has(r.status));
  useEffect(() => {
    const t = setInterval(loadAll, hasActiveRun ? 2000 : 8000);
    return () => clearInterval(t);
  }, [hasActiveRun, loadAll]);

  useEffect(() => {
    if (!detailRunId) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/agent-workflows/runs/${encodeURIComponent(detailRunId)}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setDetailRun(data);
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
  }, [detailRunId]);

  const openNewWorkflow = () => {
    const defaultModel = models[0] || "";
    const defaultCli = cliAgents.includes("pi") ? "pi" : (cliAgents[0] || "claude");
    setError("");
    setWfModal({
      name: `pipeline-${Date.now().toString().slice(-4)}`,
      description: "",
      triggerType: "manual",
      chatFilter: "",
      cooldownSeconds: 60,
      enabled: true,
      steps: [
        defaultStep("model-agent", defaultModel, defaultCli),
        defaultStep("cli-agent", defaultModel, defaultCli),
      ],
    });
  };

  const saveWorkflow = async () => {
    if (!wfModal) return;
    setSaving(true);
    setError("");
    try {
      const isEdit = Boolean(wfModal.id);
      const payload = {
        ...(isEdit ? { id: wfModal.id } : {}),
        name: wfModal.name,
        description: wfModal.description,
        triggerType: wfModal.triggerType,
        chatFilter: wfModal.chatFilter || "",
        cooldownSeconds: Number(wfModal.cooldownSeconds) || 0,
        enabled: Boolean(wfModal.enabled),
        steps: serializeStepsFromForm(wfModal.steps),
      };
      const res = await fetch("/api/agent-workflows", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save workflow");
      setWfModal(null);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const toggleWorkflow = async (wf, enabled) => {
    try {
      const res = await fetch("/api/agent-workflows", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: wf.id, enabled }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update workflow");
      setWorkflows((prev) => prev.map((w) => (w.id === wf.id ? data.workflow : w)));
    } catch (err) {
      setError(err.message);
    }
  };

  const deleteWorkflow = async (id) => {
    if (!window.confirm("Delete this workflow?")) return;
    try {
      const res = await fetch(`/api/agent-workflows?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete workflow");
      await loadAll();
    } catch (err) {
      setError(err.message);
    }
  };

  const triggerManualRun = async () => {
    if (!runModal) return;
    setRunning(true);
    setError("");
    try {
      let input = { text: runModal.inputText };
      const trimmed = (runModal.inputText || "").trim();
      if (trimmed.startsWith("{")) {
        try {
          input = JSON.parse(trimmed);
        } catch {
          input = { text: trimmed };
        }
      }
      const res = await fetch(`/api/agent-workflows/${encodeURIComponent(runModal.workflow.id)}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to start workflow");
      setRunModal(null);
      await loadAll();
      if (data.run?.id) {
        setDetailRunId(data.run.id);
        setDetailRun(data.run);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setRunning(false);
    }
  };

  const stopRun = async (runId) => {
    try {
      const res = await fetch(`/api/agent-workflows/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
      if (res.ok) {
        const updated = await res.json();
        setDetailRun(updated);
        await loadAll();
      }
    } catch (err) {
      setError(err.message);
    }
  };

  const deleteRun = async (runId) => {
    try {
      const res = await fetch(`/api/agent-workflows/runs/${encodeURIComponent(runId)}`, { method: "DELETE" });
      if (res.ok) {
        setDetailRunId(null);
        setDetailRun(null);
        await loadAll();
      }
    } catch (err) {
      setError(err.message);
    }
  };

  const updateStep = (idx, patch) => {
    setWfModal((prev) => ({
      ...prev,
      steps: prev.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s)),
    }));
  };

  const moveStep = (idx, dir) => {
    setWfModal((prev) => {
      const next = [...prev.steps];
      const target = idx + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return { ...prev, steps: next };
    });
  };

  const removeStep = (idx) => {
    setWfModal((prev) => ({
      ...prev,
      steps: prev.steps.filter((_, i) => i !== idx),
    }));
  };

  return (
    <>
      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-muted/40 text-foreground">
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]!">account_tree</span>
            </div>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight">Workflows (Model + CLI Pipeline)</h2>
              <p className="text-xs text-muted-foreground">
                Chain Model Agents and CLI Agents (pi, claude, devin, goose) into multi-step pipelines with {"{prevOutput}"} &amp; {"{prevDiff}"} passing.
              </p>
            </div>
          </div>
          <Button size="sm" icon="add" onClick={openNewWorkflow}>New workflow</Button>
        </div>

        {error && <p role="alert" className="mx-5 mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] table-fixed text-sm">
            <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <tr className="border-b border-border/70">
                <th scope="col" className="w-[5.5rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Enabled</th>
                <th scope="col" className="w-[12.5rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Name</th>
                <th scope="col" className="w-[9.5rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Trigger</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Pipeline</th>
                <th scope="col" className="w-[10.5rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Last fired</th>
                <th scope="col" className="w-[13rem] px-5 py-2.5 text-right text-xs font-medium text-muted-foreground">Actions</th>
              </tr>
            </thead>
            <tbody>
              {workflows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center">
                    <div className="mx-auto flex max-w-sm flex-col items-center gap-1.5">
                      <span className="material-symbols-outlined text-[26px] text-muted-foreground/50" aria-hidden="true">account_tree</span>
                      <p className="text-sm font-medium text-foreground">No workflows yet</p>
                      <p className="text-xs text-muted-foreground">Create a pipeline to chain model reasoning with local CLI execution.</p>
                    </div>
                  </td>
                </tr>
              )}
              {workflows.map((wf) => (
                <tr key={wf.id} className="border-b border-border/50 transition-colors last:border-0 hover:bg-muted/30">
                  <td className="px-5 py-3">
                    <Toggle
                      size="sm"
                      checked={!!wf.enabled}
                      onChange={(v) => toggleWorkflow(wf, v)}
                      aria-label={`Toggle ${wf.name}`}
                    />
                  </td>
                  <td className="px-5 py-3">
                    <div className="truncate font-mono text-xs text-foreground" title={wf.name}>{wf.name}</div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">workflow/{wf.name}</div>
                  </td>
                  <td className="px-5 py-3">
                    <Badge variant="default">{wf.triggerType}</Badge>
                    {wf.triggerType === "chat-message" && wf.chatFilter && (
                      <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground" title={wf.chatFilter}>filter: {wf.chatFilter}</div>
                    )}
                  </td>
                  <td className="px-5 py-3">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      {(wf.steps || []).map((s, idx) => (
                        <span key={s.id || idx} className="inline-flex items-center gap-1">
                          {idx > 0 && <span className="text-muted-foreground">→</span>}
                          <Badge variant={s.type === "model-agent" ? "info" : "success"}>
                            {s.type === "model-agent" ? `model:${s.model}` : `cli:${s.agent}`}
                          </Badge>
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-5 py-3 text-xs whitespace-nowrap tabular-nums text-muted-foreground">{fmtTime(wf.lastFiredAt)}</td>
                  <td className="px-5 py-3">
                    <div className="flex items-center justify-end gap-1">
                      <Button size="sm" variant="outline" onClick={() => setRunModal({ workflow: wf, inputText: "" })}>Run</Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setError("");
                          setWfModal({ ...wf, steps: normalizeStepsForForm(wf.steps) });
                        }}
                      >
                        Edit
                      </Button>
                      <Button size="sm" variant="ghost" className="hover:text-destructive" onClick={() => deleteWorkflow(wf.id)}>Delete</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card padding="none" className="overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-border/70 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span aria-hidden="true" className="material-symbols-outlined text-[18px]! text-muted-foreground">playlist_play</span>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight">Workflow Runs</h2>
              <p className="text-xs text-muted-foreground">Multi-step execution history</p>
            </div>
          </div>
          <Badge variant="default">{workflowRuns.length} total</Badge>
        </div>
        <div className="max-h-[min(42vh,460px)] overflow-auto">
          <table className="w-full min-w-[56rem] table-fixed text-sm">
            <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <tr className="border-b border-border/70">
                <th scope="col" className="w-[7.5rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Status</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Workflow</th>
                <th scope="col" className="w-[9.5rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Trigger</th>
                <th scope="col" className="w-[7rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Steps</th>
                <th scope="col" className="w-[7rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Duration</th>
                <th scope="col" className="w-[11rem] px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">Created</th>
              </tr>
            </thead>
            <tbody>
              {workflowRuns.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center">
                    <div className="mx-auto flex max-w-sm flex-col items-center gap-1.5">
                      <span className="material-symbols-outlined text-[26px] text-muted-foreground/50" aria-hidden="true">playlist_play</span>
                      <p className="text-sm font-medium text-foreground">No workflow runs yet</p>
                      <p className="text-xs text-muted-foreground">Run a workflow manually or wait for its trigger to fire.</p>
                    </div>
                  </td>
                </tr>
              )}
              {workflowRuns.map((run) => {
                const totalSteps = (run.stepResults || []).length;
                const doneSteps = (run.stepResults || []).filter((s) => s.status === "succeeded").length;
                return (
                  <tr
                    key={run.id}
                    tabIndex={0}
                    role="button"
                    aria-label={`Open ${run.workflowName} workflow run`}
                    className="cursor-pointer border-b border-border/50 outline-none transition-colors last:border-0 hover:bg-muted/40 focus-visible:bg-muted/50"
                    onClick={() => { setDetailRunId(run.id); setDetailRun(run); }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setDetailRunId(run.id);
                        setDetailRun(run);
                      }
                    }}
                  >
                    <td className="px-5 py-3">
                      <Badge variant={STATUS_TONE[run.status] || "default"} dot>{run.status}</Badge>
                    </td>
                    <td className="truncate px-5 py-3 font-mono text-xs text-foreground">{run.workflowName}</td>
                    <td className="px-5 py-3"><Badge variant="default">{run.triggerType}</Badge></td>
                    <td className="px-5 py-3 text-xs tabular-nums text-muted-foreground">{doneSteps}/{totalSteps}</td>
                    <td className="px-5 py-3 text-xs tabular-nums text-muted-foreground">{duration(run)}</td>
                    <td className="px-5 py-3 text-xs whitespace-nowrap tabular-nums text-muted-foreground">{fmtTime(run.createdAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Modal
        isOpen={!!wfModal}
        onClose={() => setWfModal(null)}
        title={wfModal?.id ? "Edit workflow" : "New workflow"}
        size="full"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" onClick={() => setWfModal(null)}>Cancel</Button>
            <Button onClick={saveWorkflow} loading={saving}>Save workflow</Button>
          </div>
        }
      >
        {wfModal && (
          <div className="flex flex-col gap-4">
            <datalist id="wf-model-options">
              {models.map((m) => <option key={m} value={m} />)}
            </datalist>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Name
                <Input value={wfModal.name} onChange={(e) => setWfModal({ ...wfModal, name: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Trigger
                <select
                  className="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
                  value={wfModal.triggerType}
                  onChange={(e) => setWfModal({ ...wfModal, triggerType: e.target.value })}
                >
                  {triggers.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Cooldown (seconds)
                <Input
                  type="number"
                  min={0}
                  value={String(wfModal.cooldownSeconds ?? 60)}
                  onChange={(e) => setWfModal({ ...wfModal, cooldownSeconds: Number(e.target.value) || 0 })}
                />
              </label>
            </div>
            {wfModal.triggerType === "chat-message" && (
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Chat Filter (keyword or /regex/i; empty = trigger on every real user chat)
                <Input
                  value={wfModal.chatFilter || ""}
                  onChange={(e) => setWfModal({ ...wfModal, chatFilter: e.target.value })}
                  placeholder="@auto or /^fix\\b/i"
                />
              </label>
            )}
            <p className="text-xs text-muted-foreground">
              Chat directly with this workflow using model <code className="rounded bg-muted px-1 py-0.5 font-mono">workflow/{wfModal.name || "..."}</code> in Basic Chat, Pi, or any OpenAI client.
            </p>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Toggle
                checked={!!wfModal.enabled}
                onChange={(v) => setWfModal({ ...wfModal, enabled: v })}
                label="Enabled"
              />
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setWfModal((p) => ({ ...p, steps: [...p.steps, defaultStep("model-agent", models[0] || "", cliAgents[0] || "pi")] }))}
                >
                  + Model Agent Step
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setWfModal((p) => ({ ...p, steps: [...p.steps, defaultStep("cli-agent", models[0] || "", cliAgents.includes("pi") ? "pi" : (cliAgents[0] || "claude"))] }))}
                >
                  + CLI Agent Step
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-3">
              {(wfModal.steps || []).map((step, idx) => (
                <div key={step.id || idx} className="rounded-md border bg-muted/20 p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge variant={step.type === "model-agent" ? "info" : "success"}>
                        Step {idx + 1}: {step.type}
                      </Badge>
                      <Input
                        className="h-8 w-48"
                        value={step.name || ""}
                        onChange={(e) => updateStep(idx, { name: e.target.value })}
                        placeholder="Step name"
                      />
                    </div>
                    <div className="flex items-center gap-1">
                      <select
                        className="h-8 rounded border bg-background px-2 text-xs"
                        value={step.onFailure || "stop"}
                        onChange={(e) => updateStep(idx, { onFailure: e.target.value })}
                      >
                        <option value="stop">On fail: Stop</option>
                        <option value="continue">On fail: Continue</option>
                      </select>
                      <Button size="sm" variant="ghost" disabled={idx === 0} onClick={() => moveStep(idx, -1)}>↑</Button>
                      <Button size="sm" variant="ghost" disabled={idx === wfModal.steps.length - 1} onClick={() => moveStep(idx, 1)}>↓</Button>
                      <Button size="sm" variant="ghost" disabled={wfModal.steps.length <= 1} onClick={() => removeStep(idx)}>Remove</Button>
                    </div>
                  </div>

                  {step.type === "model-agent" ? (
                    <div className="grid gap-2">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                          Model
                          <Input
                            list="wf-model-options"
                            value={step.model || ""}
                            onChange={(e) => updateStep(idx, { model: e.target.value })}
                            placeholder="provider/model-id"
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                          System Prompt (optional)
                          <Input
                            value={step.system || ""}
                            onChange={(e) => updateStep(idx, { system: e.target.value })}
                            placeholder="You are a senior code reviewer..."
                          />
                        </label>
                      </div>
                      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                        Prompt (supports {"{input} {prevOutput} {prevDiff} {prevError} {step.0.output}"})
                        <textarea
                          className="min-h-20 w-full rounded-md border bg-background p-2 font-mono text-xs text-foreground"
                          value={step.prompt || ""}
                          onChange={(e) => updateStep(idx, { prompt: e.target.value })}
                        />
                      </label>
                    </div>
                  ) : (
                    <div className="grid gap-2">
                      <div className="grid gap-2 sm:grid-cols-3">
                        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                          CLI Agent
                          <select
                            className="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
                            value={step.agent || "pi"}
                            onChange={(e) => updateStep(idx, { agent: e.target.value })}
                          >
                            {cliAgents.map((a) => <option key={a} value={a}>{a}</option>)}
                          </select>
                        </label>
                        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                          Working directory (optional)
                          <Input
                            value={step.cwd || ""}
                            onChange={(e) => updateStep(idx, { cwd: e.target.value })}
                            placeholder="~/projects/app"
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                          Delegation Level
                          <select
                            className="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
                            value={step.delegationLevel || "partial"}
                            onChange={(e) => updateStep(idx, { delegationLevel: e.target.value })}
                          >
                            <option value="advise-only">Advise-only</option>
                            <option value="partial">Partial</option>
                            <option value="full">Full</option>
                          </select>
                        </label>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                          In-Scope Paths (one glob per line)
                          <textarea
                            className="min-h-14 w-full rounded-md border bg-background p-2 font-mono text-xs text-foreground"
                            value={step.inScopeText || ""}
                            onChange={(e) => updateStep(idx, { inScopeText: e.target.value })}
                            placeholder="src/**"
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                          Out-of-Scope Paths (one glob per line)
                          <textarea
                            className="min-h-14 w-full rounded-md border bg-background p-2 font-mono text-xs text-foreground"
                            value={step.outOfScopeText || ""}
                            onChange={(e) => updateStep(idx, { outOfScopeText: e.target.value })}
                            placeholder="package.json"
                          />
                        </label>
                      </div>
                      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                        Prompt (supports {"{input} {prevOutput} {prevDiff} {prevError} {step.0.output}"})
                        <textarea
                          className="min-h-20 w-full rounded-md border bg-background p-2 font-mono text-xs text-foreground"
                          value={step.prompt || ""}
                          onChange={(e) => updateStep(idx, { prompt: e.target.value })}
                        />
                      </label>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>

      <Modal
        isOpen={!!runModal}
        onClose={() => setRunModal(null)}
        title={runModal ? `Run workflow: ${runModal.workflow.name}` : "Run workflow"}
        size="md"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" onClick={() => setRunModal(null)}>Cancel</Button>
            <Button onClick={triggerManualRun} loading={running}>Start workflow</Button>
          </div>
        }
      >
        {runModal && (
          <label className="flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">
              Initial {"{input}"} (plain text or JSON object)
            </span>
            <textarea
              className="min-h-28 w-full rounded-md border bg-background p-2 font-mono text-xs text-foreground"
              value={runModal.inputText}
              onChange={(e) => setRunModal({ ...runModal, inputText: e.target.value })}
              placeholder="Describe the task or paste JSON payload..."
            />
          </label>
        )}
      </Modal>

      <Modal
        isOpen={!!detailRunId}
        onClose={() => { setDetailRunId(null); setDetailRun(null); }}
        title={detailRun ? `${detailRun.workflowName} · ${detailRun.status}` : "Workflow run detail"}
        size="full"
        footer={
          <div className="flex items-center justify-end gap-2">
            {detailRun && ACTIVE_WF.has(detailRun.status) && (
              <Button variant="outline" onClick={() => stopRun(detailRun.id)}>Stop</Button>
            )}
            <Button variant="ghost" onClick={() => deleteRun(detailRunId)}>Delete</Button>
            <Button variant="outline" onClick={() => { setDetailRunId(null); setDetailRun(null); }}>Done</Button>
          </div>
        }
      >
        {!detailRun && <p className="text-sm text-muted-foreground">Loading…</p>}
        {detailRun && (
          <div className="flex flex-col gap-4">
            {detailRun.error && (
              <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {detailRun.error}
              </div>
            )}
            <div className="flex flex-col gap-3">
              {(detailRun.stepResults || []).map((step, idx) => (
                <div key={step.stepId || idx} className="rounded-md border p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge variant={STATUS_TONE[step.status] || "default"} dot>{step.status}</Badge>
                      <span className="text-sm font-medium">Step {idx + 1}: {step.name}</span>
                      <Badge variant={step.type === "model-agent" ? "info" : "success"}>
                        {step.type} ({step.target})
                      </Badge>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-muted-foreground">
                      {step.childRunId && <span className="font-mono">run: {step.childRunId}</span>}
                      <span>{duration(step)}</span>
                    </div>
                  </div>
                  {step.error && (
                    <p className="mb-2 text-xs text-destructive">{step.error}</p>
                  )}
                  {step.diffSummary && (
                    <pre className="mb-2 max-h-32 overflow-auto rounded border bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap break-all">
                      {step.diffSummary}
                    </pre>
                  )}
                  {step.output && (
                    <pre className="max-h-48 overflow-auto rounded border bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap break-all">
                      {step.output}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
