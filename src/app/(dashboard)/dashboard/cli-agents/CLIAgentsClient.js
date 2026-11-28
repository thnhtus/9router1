"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { Card, Button, Input, Badge, Toggle, Modal } from "@/shared/components";

const ACTIVE = new Set(["queued", "running"]);

const STATUS_TONE = {
  running: "info",
  queued: "warning",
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [provider, setProvider] = useState("");
  const [prompt, setPrompt] = useState("");
  const [cwd, setCwd] = useState("");
  const [spawning, setSpawning] = useState(false);
  const [detailId, setDetailId] = useState(null);
  const [detail, setDetail] = useState(null);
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

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [detail?.logTail]);

  const spawn = async () => {
    if (!provider || !prompt.trim()) return;
    setSpawning(true);
    setError("");
    try {
      const res = await fetch("/api/cli-agents/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, prompt, cwd: cwd.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to spawn agent");
      setPrompt("");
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
    try {
      const res = await fetch(`/api/cli-agents/automations?trigger=${encodeURIComponent(trigger)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ combo: "test-combo", model: "test/provider-model", streak: 5, err: "manual test", taskId: "test-task" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to test trigger");
      await loadRuns();
      window.alert(`Trigger: ${trigger}\\n${(data.results || []).filter((r) => r.fired).length} agent(s) spawned.`);
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span aria-hidden="true" className="material-symbols-outlined text-[18px]! text-muted-foreground">smart_toy</span>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight">Spawn local CLI agent</h2>
              <p className="text-[13px] text-muted-foreground">
                Runs a headless CLI agent on this machine. Only allowlisted agents can be spawned.
              </p>
            </div>
          </div>
          {stats && (
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>running {stats.running}/{stats.maxConcurrency}</span>
              <span>queued {stats.queued}</span>
              <span>timeout {Math.round(stats.timeoutMs / 1000)}s</span>
            </div>
          )}
        </div>
        <div className="flex flex-col gap-3 px-5 py-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              Agent
              <select
                className="h-9 min-w-44 rounded-md border bg-background px-2 text-sm text-foreground"
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
              >
                {spawnable.length === 0 && <option value="">No allowlisted agents</option>}
                {spawnable.map((a) => (
                  <option key={a.id} value={a.id} disabled={!a.installed}>
                    {a.name}{a.installed ? "" : " (not installed)"}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-64 flex-1 flex-col gap-1 text-xs text-muted-foreground">
              Working directory (optional, must be under home or tmp)
              <Input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="~/projects/app" />
            </label>
            <Button onClick={spawn} loading={spawning} disabled={!provider || !prompt.trim()}>Spawn</Button>
          </div>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Prompt
            <textarea
              className="min-h-24 w-full resize-y rounded-md border bg-background p-2 text-sm text-foreground"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Describe the task for the agent…"
            />
          </label>
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
      </Card>

      <Card padding="none" className="overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b px-5 py-4">
          <h2 className="text-[15px] font-semibold tracking-tight">Runs</h2>
          <span className="text-xs text-muted-foreground">{runs.length} total</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] table-fixed text-sm">
            <colgroup>
              <col className="w-[7rem]" />
              <col className="w-[8rem]" />
              <col />
              <col className="w-[9rem]" />
              <col className="w-[8rem]" />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-card">
              <tr className="border-b">
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Status</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Agent</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Prompt</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Duration</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Created</th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr><td colSpan={5} className="px-5 py-6 text-center text-muted-foreground">Loading…</td></tr>
              )}
              {!loading && runs.length === 0 && (
                <tr><td colSpan={5} className="px-5 py-6 text-center text-muted-foreground">No runs yet.</td></tr>
              )}
              {runs.map((run) => (
                <tr
                  key={run.id}
                  className="cursor-pointer border-b last:border-0 hover:bg-muted/50"
                  onClick={() => { setDetailId(run.id); setDetail(run); }}
                >
                  <td className="px-5 py-2.5">
                    <Badge variant={STATUS_TONE[run.status] || "default"} dot>{run.status}</Badge>
                  </td>
                  <td className="px-5 py-2.5 font-mono text-xs">{run.provider}</td>
                  <td className="px-5 py-2.5">
                    <p className="line-clamp-2 break-all text-[13px]">{run.prompt}</p>
                  </td>
                  <td className="px-5 py-2.5 text-xs tabular-nums text-muted-foreground">{duration(run)}</td>
                  <td className="px-5 py-2.5 text-xs whitespace-nowrap text-muted-foreground">{fmtTime(run.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span aria-hidden="true" className="material-symbols-outlined text-[18px]! text-muted-foreground">bolt</span>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight">Automations</h2>
              <p className="text-[13px] text-muted-foreground">
                Inbound triggers (webhook / task-done / combo-fail) that spawn a CLI agent automatically.
              </p>
            </div>
          </div>
          <Button size="sm" onClick={() => setAutoModal({ name: `auto-${triggers[0] || "webhook"}-${Date.now()}`, triggerType: triggers[0] || "webhook", agent: supportedAgents[0], prompt: "", enabled: true, cooldownSeconds: 300, cwd: "" })}>
            New automation
          </Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] table-fixed text-sm">
            <thead className="sticky top-0 z-10 bg-card">
              <tr className="border-b">
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Enabled</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Name</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Trigger</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Agent</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Cooldown</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">Last fired</th>
                <th scope="col" className="px-5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground"></th>
              </tr>
            </thead>
            <tbody>
              {automations.length === 0 && (
                <tr><td colSpan={7} className="px-5 py-6 text-center text-muted-foreground">No automations yet.</td></tr>
              )}
              {automations.map((auto) => (
                <tr key={auto.id} className="border-b last:border-0">
                  <td className="px-5 py-2.5">
                    <Toggle
                      checked={!!auto.enabled}
                      onChange={(v) => toggleAutomation(auto, v)}
                      label={auto.enabled ? "Enabled" : "Disabled"}
                    />
                  </td>
                  <td className="px-5 py-2.5 font-mono text-xs">{auto.name}</td>
                  <td className="px-5 py-2.5 font-mono text-xs">{auto.triggerType}</td>
                  <td className="px-5 py-2.5 font-mono text-xs">{auto.agent}</td>
                  <td className="px-5 py-2.5 text-xs tabular-nums text-muted-foreground">{auto.cooldownSeconds}s</td>
                  <td className="px-5 py-2.5 text-xs whitespace-nowrap text-muted-foreground">{fmtTime(auto.lastFiredAt)}</td>
                  <td className="px-5 py-2.5">
                    <div className="flex items-center justify-end gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => fireAutomationTest(auto.triggerType)}
                      >
                        Test
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setAutoModal({ ...auto })}>Edit</Button>
                      <Button size="sm" variant="ghost" onClick={() => deleteAutomation(auto.id)}>Delete</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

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
              <Button variant="outline" onClick={() => stopRun(detail.id)}>Stop</Button>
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