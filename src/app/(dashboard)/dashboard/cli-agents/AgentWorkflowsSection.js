"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, Button, Input, Badge, Toggle, Modal } from "@/shared/components";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

const ACTIVE_WF = new Set(["queued", "running"]);

const STATUS_TONE = {
  running: "info",
  queued: "warning",
  succeeded: "success",
  failed: "error",
  stopped: "default",
  interrupted: "warning",
  pending: "default",
  timed_out: "error",
  skipped: "warning",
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

const WORKFLOW_TEMPLATES = [
  {
    key: "docs-writer",
    label: "Docs Writer",
    description: "Outline with brain, write docs with Pi, summarize with worker.",
    build: (defaultCli) => ({
      name: "docs-writer",
      description: "Generate or update technical documentation from code or feature notes.",
      triggerType: "manual",
      chatFilter: "",
      autoSelect: false,
      scheduleCron: "",
      cooldownSeconds: 60,
      maxRetries: 0,
      maxStepTimeoutMs: 120000,
      maxRunTimeoutMs: 300000,
      enabled: true,
      steps: [
        { id: "step-1", name: "Outline Docs", type: "model-agent", model: "brain", system: "You are a concise technical writer.", prompt: "Create a clear markdown outline for the requested docs:\n{input}", onFailure: "stop" },
        { id: "step-2", name: "Write Docs", type: "cli-agent", agent: defaultCli, cwd: "", delegationLevel: "partial", inScope: ["docs/", "*.md"], outOfScope: [], prompt: "Write/update documentation based on this outline:\n{prevOutput}", autoInterruptOnViolation: false, onFailure: "stop" },
        { id: "step-3", name: "Summarize Diff", type: "model-agent", model: "worker", system: "", prompt: "Summarize the documentation changes briefly:\n{prevDiff}\n{prevOutput}", onFailure: "continue" },
      ],
    }),
  },
  {
    key: "test-generator",
    label: "Test Generator",
    description: "Inspect code and write focused unit tests with Pi.",
    build: (defaultCli) => ({
      name: "test-generator",
      description: "Generate focused unit tests for a target module or diff.",
      triggerType: "manual",
      chatFilter: "",
      autoSelect: false,
      scheduleCron: "",
      cooldownSeconds: 60,
      maxRetries: 0,
      maxStepTimeoutMs: 180000,
      maxRunTimeoutMs: 300000,
      enabled: true,
      steps: [
        { id: "step-1", name: "Identify Test Cases", type: "model-agent", model: "brain", system: "You are a QA engineer.", prompt: "List the highest-value unit test cases and edge cases for:\n{input}", onFailure: "stop" },
        { id: "step-2", name: "Implement Tests", type: "cli-agent", agent: defaultCli, cwd: "", delegationLevel: "partial", inScope: ["tests/"], outOfScope: [], prompt: "Write unit tests covering these cases:\n{prevOutput}", autoInterruptOnViolation: false, onFailure: "stop" },
      ],
    }),
  },
  {
    key: "daily-health-digest",
    label: "Daily Health Digest",
    description: "Scheduled 9am summary using worker model.",
    build: () => ({
      name: "daily-health-digest",
      description: "Scheduled morning digest summarizing recent status and issues.",
      triggerType: "schedule",
      chatFilter: "",
      autoSelect: false,
      scheduleCron: "0 9 * * *",
      cooldownSeconds: 300,
      maxRetries: 0,
      maxStepTimeoutMs: 120000,
      maxRunTimeoutMs: 180000,
      enabled: true,
      steps: [
        { id: "step-1", name: "Summarize Status", type: "model-agent", model: "worker", system: "Summarize concisely in bullet points.", prompt: "Produce a short daily health digest for the following context:\n{input}", onFailure: "stop" },
      ],
    }),
  },
  {
    key: "delegation-alert-triage",
    label: "Delegation Alert Triage",
    description: "Auto-triage delegation alerts with worker model.",
    build: () => ({
      name: "delegation-alert-triage",
      description: "Automatically analyze delegation alerts and suggest corrective actions.",
      triggerType: "delegation-alert",
      chatFilter: "",
      autoSelect: false,
      scheduleCron: "",
      cooldownSeconds: 120,
      maxRetries: 0,
      maxStepTimeoutMs: 120000,
      maxRunTimeoutMs: 180000,
      enabled: true,
      steps: [
        { id: "step-1", name: "Triage Alert", type: "model-agent", model: "worker", system: "You triage agent delegation alerts.", prompt: "Analyze this delegation alert and recommend next steps:\n{input}", onFailure: "stop" },
      ],
    }),
  },
];

function fmtDurationMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const secs = Math.round(n / 1000);
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m ${secs % 60}s`;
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
  const [triggerEvents, setTriggerEvents] = useState([]);
  const [triggers, setTriggers] = useState(["manual", "webhook", "combo-fail", "task-done", "delegation-alert", "chat-message", "schedule"]);
  const [cliAgents, setCliAgents] = useState(["claude", "devin", "goose", "pi"]);
  const [models, setModels] = useState([]);
  const [wfModal, setWfModal] = useState(null);
  const [runModal, setRunModal] = useState(null); // { workflow, inputText }
  const [detailWorkflow, setDetailWorkflow] = useState(null);
  const [detailWorkflowRuns, setDetailWorkflowRuns] = useState([]);
  const [detailWorkflowEvents, setDetailWorkflowEvents] = useState([]);
  const [detailWorkflowLoading, setDetailWorkflowLoading] = useState(false);
  const [detailRunId, setDetailRunId] = useState(null);
  const [detailRun, setDetailRun] = useState(null);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [testingId, setTestingId] = useState("");
  const [testResult, setTestResult] = useState(null);
  const [error, setError] = useState("");
  const [runFilter, setRunFilter] = useState({ workflowId: "", status: "", triggerType: "" });

  const loadAll = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      qs.set("limit", "50");
      if (runFilter.workflowId) qs.set("workflowId", runFilter.workflowId);
      if (runFilter.status) qs.set("status", runFilter.status);
      if (runFilter.triggerType) qs.set("triggerType", runFilter.triggerType);
      const evQs = new URLSearchParams();
      evQs.set("limit", "20");
      if (runFilter.workflowId) evQs.set("workflowId", runFilter.workflowId);
      if (runFilter.triggerType) evQs.set("triggerType", runFilter.triggerType);
      const [wfRes, runRes, evRes] = await Promise.all([
        fetch("/api/agent-workflows", { cache: "no-store" }),
        fetch(`/api/agent-workflows/runs?${qs.toString()}`, { cache: "no-store" }),
        fetch(`/api/agent-workflows/events?${evQs.toString()}`, { cache: "no-store" }),
      ]);
      const wfData = await wfRes.json().catch(() => ({}));
      const runData = await runRes.json().catch(() => ({}));
      const evData = await evRes.json().catch(() => ({}));
      if (wfRes.ok) {
        setWorkflows(wfData.workflows || []);
        if (Array.isArray(wfData.triggers)) setTriggers(wfData.triggers);
        if (Array.isArray(wfData.cliAgents)) setCliAgents(wfData.cliAgents);
      }
      if (runRes.ok) setWorkflowRuns(runData.runs || []);
      if (evRes.ok) setTriggerEvents(evData.events || []);
    } catch {
      // ignore transient poll errors
    }
  }, [runFilter.workflowId, runFilter.status, runFilter.triggerType]);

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

  useEffect(() => {
    if (!detailWorkflow?.id) return;
    let cancelled = false;
    const wfId = detailWorkflow.id;
    Promise.all([
      fetch(`/api/agent-workflows/runs?workflowId=${encodeURIComponent(wfId)}&limit=10`, { cache: "no-store" }),
      fetch(`/api/agent-workflows/events?workflowId=${encodeURIComponent(wfId)}&limit=10`, { cache: "no-store" }),
    ])
      .then(async ([rRes, eRes]) => {
        if (cancelled) return;
        const rData = rRes.ok ? await rRes.json().catch(() => ({})) : {};
        const eData = eRes.ok ? await eRes.json().catch(() => ({})) : {};
        setDetailWorkflowRuns(Array.isArray(rData.runs) ? rData.runs : []);
        setDetailWorkflowEvents(Array.isArray(eData.events) ? eData.events : []);
      })
      .catch(() => {
        if (!cancelled) {
          setDetailWorkflowRuns([]);
          setDetailWorkflowEvents([]);
        }
      })
      .finally(() => {
        if (!cancelled) setDetailWorkflowLoading(false);
      });
    return () => { cancelled = true; };
  }, [detailWorkflow?.id]);

  const openWorkflowDetail = (wf) => {
    setDetailWorkflowRuns([]);
    setDetailWorkflowEvents([]);
    setDetailWorkflowLoading(true);
    setDetailWorkflow(wf);
  };

  const openTemplateWorkflow = (tpl) => {
    const defaultCli = cliAgents.includes("pi") ? "pi" : (cliAgents[0] || "claude");
    const built = tpl.build(defaultCli);
    setError("");
    setWfModal({
      ...built,
      steps: normalizeStepsForForm(built.steps),
    });
  };

  const openNewWorkflow = () => {
    const defaultModel = models[0] || "";
    const defaultCli = cliAgents.includes("pi") ? "pi" : (cliAgents[0] || "claude");
    setError("");
    setWfModal({
      name: `pipeline-${Date.now().toString().slice(-4)}`,
      description: "",
      triggerType: "manual",
      chatFilter: "",
      autoSelect: false,
      scheduleCron: "",
      cooldownSeconds: 60,
      maxRetries: 2,
      maxStepTimeoutMs: 120000,
      maxRunTimeoutMs: 300000,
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
      if (!wfModal.name?.trim()) throw new Error("Workflow name is required");
      if (!Array.isArray(wfModal.steps) || wfModal.steps.length === 0) throw new Error("At least one step is required");
      if (wfModal.triggerType === "schedule" && !wfModal.scheduleCron?.trim()) throw new Error("scheduleCron is required for schedule trigger");
      const payload = {
        ...(isEdit ? { id: wfModal.id } : {}),
        name: wfModal.name,
        description: wfModal.description,
        triggerType: wfModal.triggerType,
        chatFilter: wfModal.chatFilter || "",
        autoSelect: !!wfModal.autoSelect,
        scheduleCron: wfModal.triggerType === "schedule" ? (wfModal.scheduleCron || "") : "",
        cooldownSeconds: Number(wfModal.cooldownSeconds) || 0,
        maxRetries: Math.min(2, Math.max(0, Number(wfModal.maxRetries ?? 2))),
        maxStepTimeoutMs: Math.max(1000, Number(wfModal.maxStepTimeoutMs ?? 120000)),
        maxRunTimeoutMs: Math.max(1000, Number(wfModal.maxRunTimeoutMs ?? 300000)),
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

  const duplicateWorkflow = async (wf) => {
    setError("");
    try {
      const res = await fetch(`/api/agent-workflows/${encodeURIComponent(wf.id)}/duplicate`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to duplicate workflow");
      await loadAll();
    } catch (err) {
      setError(err.message);
    }
  };

  const triggerTest = async (wf) => {
    setTestingId(wf.id);
    setError("");
    try {
      const sampleInput = wf.triggerType === "chat-message"
        ? { text: "test message", input: "test message" }
        : wf.triggerType === "combo-fail"
          ? { combo: "test-combo", err: "manual trigger test", model: "provider/model" }
          : { test: true, workflow: wf.name };
      const res = await fetch("/api/agent-workflows/trigger-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workflowId: wf.id, triggerType: wf.triggerType, sampleInput }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Trigger test failed");
      setTestResult({ workflow: wf.name, ...data });
      await loadAll();
      if (data.runId) {
        setDetailRunId(data.runId);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setTestingId("");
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
          throw new Error("Invalid JSON input. Use plain text or a valid JSON object.");
        }
      }
      const res = await fetch(`/api/agent-workflows/${encodeURIComponent(runModal.workflow.id)}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data?.run?.id) {
          setDetailRunId(data.run.id);
          setDetailRun(data.run);
          await loadAll();
        }
        throw new Error(data.error || "Failed to start workflow");
      }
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
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="material-symbols-outlined text-[18px]! text-muted-foreground">account_tree</span>
            <h2 className="text-sm font-semibold tracking-tight">Workflows</h2>
            <Badge variant="default">{workflows.length}</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex flex-wrap items-center gap-1">
              {WORKFLOW_TEMPLATES.map((tpl) => (
                <Button
                  key={tpl.key}
                  size="sm"
                  variant="ghost"
                  title={tpl.description}
                  onClick={() => openTemplateWorkflow(tpl)}
                  className="text-xs text-muted-foreground hover:text-foreground"
                >
                  + {tpl.label}
                </Button>
              ))}
            </div>
            <span className="hidden h-4 w-px bg-border/70 sm:inline-block" aria-hidden="true" />
            <Button size="sm" icon="add" onClick={openNewWorkflow}>New</Button>
          </div>
        </div>

        {error && <p role="alert" className="mx-4 mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>}
        {testResult && (
          <div className="mx-4 mt-3 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs text-foreground">
            <span className="font-medium">Trigger test ({testResult.workflow}):</span>{" "}
            <Badge variant={testResult.outcome === "fired" ? "success" : testResult.outcome?.startsWith?.("skipped") ? "warning" : "default"}>{testResult.outcome || "unknown"}</Badge>
            {testResult.reason && <span className="ml-2 text-muted-foreground">{testResult.reason}</span>}
            {testResult.runId && <span className="ml-2 font-mono text-muted-foreground">run: {testResult.runId}</span>}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[66rem] table-fixed text-sm">
            <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <tr className="border-b border-border/70">
                <th scope="col" className="w-[5rem] px-4 py-2 text-left text-xs font-medium text-muted-foreground">On</th>
                <th scope="col" className="w-[12rem] px-4 py-2 text-left text-xs font-medium text-muted-foreground">Name</th>
                <th scope="col" className="w-[10rem] px-4 py-2 text-left text-xs font-medium text-muted-foreground">Trigger</th>
                <th scope="col" className="px-4 py-2 text-left text-xs font-medium text-muted-foreground">Pipeline</th>
                <th scope="col" className="w-[10.5rem] px-4 py-2 text-left text-xs font-medium text-muted-foreground">Last / Next</th>
                <th scope="col" className="w-[18rem] px-4 py-2 text-right text-xs font-medium text-muted-foreground">Actions</th>
              </tr>
            </thead>
            <tbody>
              {workflows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-xs text-muted-foreground">
                    No workflows yet.
                  </td>
                </tr>
              )}
              {workflows.map((wf) => (
                <tr
                  key={wf.id}
                  tabIndex={0}
                  role="button"
                  aria-label={`Open ${wf.name} workflow details`}
                  className="cursor-pointer border-b border-border/50 outline-none transition-colors last:border-0 hover:bg-muted/40 focus-visible:bg-muted/50"
                  onClick={() => openWorkflowDetail(wf)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openWorkflowDetail(wf);
                    }
                  }}
                >
                  <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                    <Toggle
                      size="sm"
                      checked={!!wf.enabled}
                      onChange={(v) => toggleWorkflow(wf, v)}
                      aria-label={`Toggle ${wf.name}`}
                    />
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="truncate font-mono text-xs text-foreground" title={wf.name}>{wf.name}</div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">workflow/{wf.name}</div>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge variant="default">{wf.triggerType}</Badge>
                      {wf.autoSelect && <Badge variant="info">auto-select</Badge>}
                    </div>
                    {wf.triggerType === "chat-message" && wf.chatFilter && (
                      <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground" title={wf.chatFilter}>filter: {wf.chatFilter}</div>
                    )}
                    {wf.triggerType === "schedule" && wf.scheduleCron && (
                      <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground" title={wf.scheduleCron}>cron: {wf.scheduleCron}</div>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-1 text-xs">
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
                  <td className="px-4 py-2.5 text-xs whitespace-nowrap tabular-nums text-muted-foreground">
                    <div>{fmtTime(wf.lastFiredAt)}</div>
                    {wf.nextRunAt && <div className="text-[11px]">next: {fmtTime(wf.nextRunAt)}</div>}
                    {wf.lastRunStatus && <div className="text-[11px]">last: {wf.lastRunStatus}</div>}
                  </td>
                  <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                    <div className="flex items-center justify-end gap-1">
                      <Button size="sm" variant="outline" onClick={() => setRunModal({ workflow: wf, inputText: "" })}>Run</Button>
                      <Button size="sm" variant="ghost" loading={testingId === wf.id} onClick={() => triggerTest(wf)}>Test</Button>
                      <Button size="sm" variant="ghost" onClick={() => duplicateWorkflow(wf)}>Duplicate</Button>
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
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="material-symbols-outlined text-[18px]! text-muted-foreground">playlist_play</span>
            <h2 className="text-sm font-semibold tracking-tight">Workflow Runs</h2>
            <Badge variant="default">{workflowRuns.length}</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <NativeSelect
              aria-label="Filter by workflow"
              className="h-8 min-w-36 text-xs"
              value={runFilter.workflowId}
              onChange={(e) => setRunFilter((p) => ({ ...p, workflowId: e.target.value }))}
            >
              <NativeSelectOption value="">All workflows</NativeSelectOption>
              {workflows.map((wf) => <NativeSelectOption key={wf.id} value={wf.id}>{wf.name}</NativeSelectOption>)}
            </NativeSelect>
            <NativeSelect
              aria-label="Filter by status"
              className="h-8 min-w-32 text-xs"
              value={runFilter.status}
              onChange={(e) => setRunFilter((p) => ({ ...p, status: e.target.value }))}
            >
              <NativeSelectOption value="">All statuses</NativeSelectOption>
              {["queued","running","succeeded","failed","stopped","timed_out","interrupted","skipped"].map((s) => <NativeSelectOption key={s} value={s}>{s}</NativeSelectOption>)}
            </NativeSelect>
            <NativeSelect
              aria-label="Filter by trigger"
              className="h-8 min-w-32 text-xs"
              value={runFilter.triggerType}
              onChange={(e) => setRunFilter((p) => ({ ...p, triggerType: e.target.value }))}
            >
              <NativeSelectOption value="">All triggers</NativeSelectOption>
              {triggers.map((t) => <NativeSelectOption key={t} value={t}>{t}</NativeSelectOption>)}
            </NativeSelect>
            {(runFilter.workflowId || runFilter.status || runFilter.triggerType) && (
              <Button size="sm" variant="ghost" onClick={() => setRunFilter({ workflowId: "", status: "", triggerType: "" })}>Clear</Button>
            )}
          </div>
        </div>
        <div className="max-h-[360px] overflow-auto">
          <table className="w-full min-w-[60rem] table-fixed text-sm">
            <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <tr className="border-b border-border/70">
                <th scope="col" className="w-[7rem] px-4 py-2 text-left text-xs font-medium text-muted-foreground">Status</th>
                <th scope="col" className="px-4 py-2 text-left text-xs font-medium text-muted-foreground">Workflow</th>
                <th scope="col" className="w-[9rem] px-4 py-2 text-left text-xs font-medium text-muted-foreground">Trigger</th>
                <th scope="col" className="w-[6rem] px-4 py-2 text-left text-xs font-medium text-muted-foreground">Steps</th>
                <th scope="col" className="w-[6.5rem] px-4 py-2 text-left text-xs font-medium text-muted-foreground">Duration</th>
                <th scope="col" className="w-[10.5rem] px-4 py-2 text-left text-xs font-medium text-muted-foreground">Created</th>
              </tr>
            </thead>
            <tbody>
              {workflowRuns.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-xs text-muted-foreground">
                    No workflow runs yet.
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
                    <td className="px-4 py-2.5">
                      <div className="flex flex-col gap-1">
                        <Badge variant={STATUS_TONE[run.status] || "default"} dot>{run.status}</Badge>
                        {run.skipReason && <span className="text-[10px] text-muted-foreground">{run.skipReason}</span>}
                      </div>
                    </td>
                    <td className="truncate px-4 py-2.5 font-mono text-xs text-foreground">{run.workflowName}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-col gap-1">
                        <Badge variant="default">{run.triggerType}</Badge>
                        {run.attemptCount > 0 && <span className="text-[10px] text-muted-foreground">attempts: {run.attemptCount}</span>}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-xs tabular-nums text-muted-foreground">{doneSteps}/{totalSteps}</td>
                    <td className="px-4 py-2.5 text-xs tabular-nums text-muted-foreground">{duration(run)}</td>
                    <td className="px-4 py-2.5 text-xs whitespace-nowrap tabular-nums text-muted-foreground">{fmtTime(run.createdAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between border-t border-border/70 px-4 py-2 text-xs text-muted-foreground tabular-nums">
          <span>{workflowRuns.length} shown</span>
          <span className="inline-flex items-center gap-1.5">
            <span className={`size-1.5 rounded-full ${hasActiveRun ? "animate-pulse bg-blue-500" : "bg-muted-foreground/40"}`} aria-hidden="true" />
            {hasActiveRun ? "Live polling (2s)" : "Polling (8s)"}
          </span>
        </div>
      </Card>

      <Card padding="none" className="overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="material-symbols-outlined text-[18px]! text-muted-foreground">bolt</span>
            <h2 className="text-sm font-semibold tracking-tight">Trigger Events</h2>
          </div>
          <Badge variant="default">{triggerEvents.length}</Badge>
        </div>
        <div className="max-h-[260px] overflow-auto">
          <table className="w-full min-w-[54rem] table-fixed text-sm">
            <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <tr className="border-b border-border/70">
                <th scope="col" className="w-[10rem] px-4 py-2 text-left text-xs font-medium text-muted-foreground">Time</th>
                <th scope="col" className="px-4 py-2 text-left text-xs font-medium text-muted-foreground">Workflow</th>
                <th scope="col" className="w-[8rem] px-4 py-2 text-left text-xs font-medium text-muted-foreground">Trigger</th>
                <th scope="col" className="w-[10rem] px-4 py-2 text-left text-xs font-medium text-muted-foreground">Outcome</th>
                <th scope="col" className="px-4 py-2 text-left text-xs font-medium text-muted-foreground">Reason</th>
              </tr>
            </thead>
            <tbody>
              {triggerEvents.length === 0 && (
                <tr><td colSpan={5} className="px-4 py-6 text-center text-xs text-muted-foreground">No trigger events yet.</td></tr>
              )}
              {triggerEvents.map((ev) => (
                <tr key={ev.id} className="border-b border-border/50 transition-colors last:border-0 hover:bg-muted/30">
                  <td className="px-4 py-2 text-xs tabular-nums text-muted-foreground">{fmtTime(ev.createdAt)}</td>
                  <td className="truncate px-4 py-2 font-mono text-xs">{ev.workflowName || "—"}</td>
                  <td className="px-4 py-2"><Badge variant="default">{ev.triggerType}</Badge></td>
                  <td className="px-4 py-2"><Badge variant={ev.outcome === "fired" ? "success" : ev.outcome?.startsWith?.("skipped") ? "warning" : ev.outcome === "failed" ? "error" : "default"}>{ev.outcome}</Badge></td>
                  <td className="truncate px-4 py-2 text-xs text-muted-foreground" title={ev.reason || ""}>{ev.reason || "—"}{ev.runId ? ` (run ${ev.runId})` : ""}</td>
                </tr>
              ))}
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
                <NativeSelect
                  className="w-full"
                  value={wfModal.triggerType}
                  onChange={(e) => setWfModal({ ...wfModal, triggerType: e.target.value })}
                >
                  {triggers.map((t) => <NativeSelectOption key={t} value={t}>{t}</NativeSelectOption>)}
                </NativeSelect>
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
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  Chat Filter (keyword or /regex/i; empty = trigger on every real user chat)
                  <Input
                    value={wfModal.chatFilter || ""}
                    onChange={(e) => setWfModal({ ...wfModal, chatFilter: e.target.value })}
                    placeholder="@auto or /^fix\\b/i"
                  />
                </label>
                <div className="flex items-end pb-1">
                  <Toggle
                    checked={!!wfModal.autoSelect}
                    onChange={(v) => setWfModal({ ...wfModal, autoSelect: v })}
                    label="Auto-select by LLM when no filter match (at most one)"
                  />
                </div>
              </div>
            )}
            {wfModal.triggerType === "schedule" && (
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Schedule cron (5 fields: min hour day month weekday, server local time)
                <Input
                  value={wfModal.scheduleCron || ""}
                  onChange={(e) => setWfModal({ ...wfModal, scheduleCron: e.target.value })}
                  placeholder="*/15 * * * *"
                />
                <span className="text-[11px] text-muted-foreground">Invalid cron is rejected on save. Missed windows are not replayed in burst.</span>
              </label>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Max retries (transient/timeout only, 0-2)
                <Input type="number" min={0} max={2} value={String(wfModal.maxRetries ?? 2)} onChange={(e) => setWfModal({ ...wfModal, maxRetries: Math.min(2, Math.max(0, Number(e.target.value) || 0)) })} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Step timeout (ms)
                <Input type="number" min={1000} value={String(wfModal.maxStepTimeoutMs ?? 120000)} onChange={(e) => setWfModal({ ...wfModal, maxStepTimeoutMs: Math.max(1000, Number(e.target.value) || 120000) })} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Run timeout (ms)
                <Input type="number" min={1000} value={String(wfModal.maxRunTimeoutMs ?? 300000)} onChange={(e) => setWfModal({ ...wfModal, maxRunTimeoutMs: Math.max(1000, Number(e.target.value) || 300000) })} />
              </label>
            </div>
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
            <div className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
              <div>Trigger: <span className="font-mono text-foreground">{detailRun.triggerType}</span></div>
              <div>Status: <Badge variant={STATUS_TONE[detailRun.status] || "default"} dot>{detailRun.status}</Badge></div>
              <div>Skip reason: <span className="font-mono text-foreground">{detailRun.skipReason || "—"}</span></div>
              <div>Attempts (total): <span className="font-mono text-foreground">{detailRun.attemptCount ?? 0}</span></div>
              {detailRun.triggerEvent?.reason && <div className="sm:col-span-2">Trigger reason: <span className="text-foreground">{detailRun.triggerEvent.reason}</span></div>}
            </div>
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
                      {step.attempts ? <Badge variant="default">attempts {step.attempts}/{step.maxAttempts || step.attempts}</Badge> : null}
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
                    <>
                      <pre className="max-h-48 overflow-auto rounded border bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap break-all">
                        {step.output}
                      </pre>
                      {String(step.output).includes("[truncated]") && <p className="mt-1 text-[11px] text-muted-foreground">Output capped for storage.</p>}
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
      <Modal
        isOpen={!!detailWorkflow}
        onClose={() => setDetailWorkflow(null)}
        title={detailWorkflow ? `Workflow: ${detailWorkflow.name}` : "Workflow details"}
        size="full"
        footer={
          detailWorkflow && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const wf = detailWorkflow;
                    setDetailWorkflow(null);
                    setRunModal({ workflow: wf, inputText: "" });
                  }}
                >
                  Run
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  loading={testingId === detailWorkflow.id}
                  onClick={() => triggerTest(detailWorkflow)}
                >
                  Test Trigger
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const wf = detailWorkflow;
                    setDetailWorkflow(null);
                    duplicateWorkflow(wf);
                  }}
                >
                  Duplicate
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const wf = detailWorkflow;
                    setDetailWorkflow(null);
                    setError("");
                    setWfModal({ ...wf, steps: normalizeStepsForForm(wf.steps) });
                  }}
                >
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="hover:text-destructive"
                  onClick={() => {
                    const id = detailWorkflow.id;
                    setDetailWorkflow(null);
                    deleteWorkflow(id);
                  }}
                >
                  Delete
                </Button>
              </div>
              <Button variant="outline" onClick={() => setDetailWorkflow(null)}>Close</Button>
            </div>
          )
        }
      >
        {detailWorkflow && (
          <div className="flex flex-col gap-5">
            <div className="grid gap-3 rounded-lg border bg-muted/20 p-3 text-xs sm:grid-cols-3">
              <div>
                <div className="text-muted-foreground">Virtual Model Alias</div>
                <div className="mt-0.5 font-mono text-foreground">workflow/{detailWorkflow.name}</div>
              </div>
              <div>
                <div className="text-muted-foreground">Status</div>
                <div className="mt-0.5 flex items-center gap-1.5">
                  <Badge variant={detailWorkflow.enabled ? "success" : "default"}>
                    {detailWorkflow.enabled ? "enabled" : "disabled"}
                  </Badge>
                  {detailWorkflow.lastRunStatus && (
                    <Badge variant={STATUS_TONE[detailWorkflow.lastRunStatus] || "default"} dot>
                      last: {detailWorkflow.lastRunStatus}
                    </Badge>
                  )}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">Trigger</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1">
                  <Badge variant="default">{detailWorkflow.triggerType}</Badge>
                  {detailWorkflow.autoSelect && <Badge variant="info">auto-select</Badge>}
                </div>
                {detailWorkflow.chatFilter && (
                  <div className="mt-1 font-mono text-[11px] text-muted-foreground">filter: {detailWorkflow.chatFilter}</div>
                )}
                {detailWorkflow.scheduleCron && (
                  <div className="mt-1 font-mono text-[11px] text-muted-foreground">cron: {detailWorkflow.scheduleCron}</div>
                )}
              </div>
              <div>
                <div className="text-muted-foreground">Cooldown / Retries</div>
                <div className="mt-0.5 font-mono text-foreground">
                  {detailWorkflow.cooldownSeconds ?? 0}s / {detailWorkflow.maxRetries ?? 0} retries
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">Step / Run Timeout</div>
                <div className="mt-0.5 font-mono text-foreground">
                  {fmtDurationMs(detailWorkflow.maxStepTimeoutMs)} / {fmtDurationMs(detailWorkflow.maxRunTimeoutMs)}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">Last Fired / Next Run</div>
                <div className="mt-0.5 tabular-nums text-foreground">
                  {fmtTime(detailWorkflow.lastFiredAt)}
                  {detailWorkflow.nextRunAt ? ` · next ${fmtTime(detailWorkflow.nextRunAt)}` : ""}
                </div>
              </div>
            </div>

            {detailWorkflow.description && (
              <div className="text-sm text-muted-foreground">{detailWorkflow.description}</div>
            )}

            <div>
              <h3 className="mb-2 text-xs font-semibold text-foreground">
                Pipeline Steps ({(detailWorkflow.steps || []).length})
              </h3>
              <div className="flex flex-col gap-2">
                {(detailWorkflow.steps || []).map((s, idx) => (
                  <div key={s.id || idx} className="rounded-md border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">Step {idx + 1}: {s.name || `Step ${idx + 1}`}</span>
                        <Badge variant={s.type === "model-agent" ? "info" : "success"}>
                          {s.type === "model-agent" ? `model:${s.model}` : `cli:${s.agent}`}
                        </Badge>
                        {s.onFailure && <Badge variant="default">onFailure: {s.onFailure}</Badge>}
                        {s.delegationLevel && <Badge variant="default">{s.delegationLevel}</Badge>}
                      </div>
                      {s.cwd && <span className="font-mono text-[11px] text-muted-foreground">{s.cwd}</span>}
                    </div>
                    {s.system && (
                      <div className="mt-2">
                        <div className="text-[11px] font-medium text-muted-foreground">System</div>
                        <pre className="mt-0.5 max-h-24 overflow-auto rounded bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap break-words">{s.system}</pre>
                      </div>
                    )}
                    {s.prompt && (
                      <div className="mt-2">
                        <div className="text-[11px] font-medium text-muted-foreground">Prompt</div>
                        <pre className="mt-0.5 max-h-36 overflow-auto rounded bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap break-words">{s.prompt}</pre>
                      </div>
                    )}
                    {(Array.isArray(s.inScope) && s.inScope.length > 0) && (
                      <div className="mt-2 text-[11px] text-muted-foreground">
                        In scope: <span className="font-mono text-foreground">{s.inScope.join(", ")}</span>
                      </div>
                    )}
                    {(Array.isArray(s.outOfScope) && s.outOfScope.length > 0) && (
                      <div className="mt-1 text-[11px] text-muted-foreground">
                        Out of scope: <span className="font-mono text-foreground">{s.outOfScope.join(", ")}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-md border">
                <div className="flex items-center justify-between border-b px-3 py-2">
                  <span className="text-xs font-semibold">Recent Runs</span>
                  <Badge variant="default">{detailWorkflowRuns.length}</Badge>
                </div>
                {detailWorkflowLoading && <p className="px-3 py-4 text-xs text-muted-foreground">Loading…</p>}
                {!detailWorkflowLoading && detailWorkflowRuns.length === 0 && (
                  <p className="px-3 py-4 text-xs text-muted-foreground">No recent runs recorded.</p>
                )}
                {!detailWorkflowLoading && detailWorkflowRuns.length > 0 && (
                  <div className="max-h-60 divide-y divide-border/50 overflow-auto">
                    {detailWorkflowRuns.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/40"
                        onClick={() => {
                          setDetailRunId(r.id);
                          setDetailRun(r);
                        }}
                      >
                        <div className="flex items-center gap-2">
                          <Badge variant={STATUS_TONE[r.status] || "default"} dot>{r.status}</Badge>
                          <span className="font-mono text-muted-foreground">{r.triggerType}</span>
                        </div>
                        <div className="flex items-center gap-2 tabular-nums text-muted-foreground">
                          <span>{duration(r)}</span>
                          <span>{fmtTime(r.createdAt)}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-md border">
                <div className="flex items-center justify-between border-b px-3 py-2">
                  <span className="text-xs font-semibold">Recent Trigger Events</span>
                  <Badge variant="default">{detailWorkflowEvents.length}</Badge>
                </div>
                {detailWorkflowLoading && <p className="px-3 py-4 text-xs text-muted-foreground">Loading…</p>}
                {!detailWorkflowLoading && detailWorkflowEvents.length === 0 && (
                  <p className="px-3 py-4 text-xs text-muted-foreground">No recent trigger events recorded.</p>
                )}
                {!detailWorkflowLoading && detailWorkflowEvents.length > 0 && (
                  <div className="max-h-60 divide-y divide-border/50 overflow-auto">
                    {detailWorkflowEvents.map((ev) => (
                      <div key={ev.id} className="flex flex-col gap-0.5 px-3 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <Badge variant={ev.outcome === "fired" ? "success" : ev.outcome?.startsWith?.("skipped") ? "warning" : "error"}>
                            {ev.outcome}
                          </Badge>
                          <span className="tabular-nums text-[11px] text-muted-foreground">{fmtTime(ev.createdAt)}</span>
                        </div>
                        {ev.reason && <div className="truncate text-[11px] text-muted-foreground" title={ev.reason}>{ev.reason}</div>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
