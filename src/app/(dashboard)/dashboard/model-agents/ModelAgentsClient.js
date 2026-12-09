"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Card, Modal, Toggle } from "@/shared/components";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import AgentGraph from "./AgentGraph";

const ACTIVE = new Set(["queued", "running"]);
const tone = { queued: "warning", running: "info", succeeded: "success", failed: "error", stopped: "default", interrupted: "warning" };
const when = (value) => value ? new Date(value).toLocaleString() : "—";
const elapsed = (run) => {
  if (!run?.startedAt) return "—";
  const end = run.endedAt ? new Date(run.endedAt).getTime() : Date.now();
  const secs = Math.max(0, Math.round((end - new Date(run.startedAt).getTime()) / 1000));
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m ${secs % 60}s`;
};

export default function ModelAgentsClient({
  embedded = false,
  externalSelectedId = null,
  onConsumeExternalSelected,
  onOpenDelegationTab,
} = {}) {
  const [models, setModels] = useState([]);
  const [runs, setRuns] = useState([]);
  const [stats, setStats] = useState(null);
  const [model, setModel] = useState("");
  const [prompt, setPrompt] = useState("");
  const [system, setSystem] = useState("");
  const [loading, setLoading] = useState(true);
  const [spawning, setSpawning] = useState(false);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [selectedAlerts, setSelectedAlerts] = useState([]);
  const [selectedRunFallback, setSelectedRunFallback] = useState(null);
  const [filter, setFilter] = useState("");
  const [quickFilter, setQuickFilter] = useState("all");
  const [autoTrack, setAutoTrack] = useState(false);
  const [savingAutoTrack, setSavingAutoTrack] = useState(false);
  const outputRef = useRef(null);

  const loadRuns = useCallback(async () => {
    const res = await fetch("/api/model-agents/runs", { cache: "no-store" });
    const data = await res.json();
    if (res.ok) { setRuns(data.runs || []); setStats(data.stats); }
    setLoading(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [mRes, rRes, sRes] = await Promise.all([
          fetch("/api/v1/models", { cache: "no-store" }),
          fetch("/api/model-agents/runs", { cache: "no-store" }),
          fetch("/api/settings", { cache: "no-store" }),
        ]);
        const mData = await mRes.json().catch(() => ({}));
        const rData = await rRes.json().catch(() => ({}));
        const sData = await sRes.json().catch(() => ({}));
        if (cancelled) return;
        const list = (mData.data || []).map((m) => m.id).filter(Boolean);
        setModels(list);
        setModel(list[0] || "");
        if (rRes.ok) { setRuns(rData.runs || []); setStats(rData.stats); }
        if (sRes.ok) setAutoTrack(!!sData.modelAgentAutoTrack);
      } catch (e) {
        if (!cancelled) setError(e.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const es = new EventSource("/api/model-agents/stream");
    es.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "run") setRuns((prev) => [msg.run, ...prev.filter((r) => r.id !== msg.run.id)].slice(0, 50));
        if (msg.type === "stats") setStats(msg.stats);
      } catch { /* ignore malformed event */ }
    };
    es.onerror = () => { es.close(); loadRuns().catch(() => {}); };
    return () => es.close();
  }, [loadRuns]);

  const effectiveSelectedId = selectedId || externalSelectedId || null;

  useEffect(() => {
    if (!effectiveSelectedId) return;
    let cancelled = false;
    fetch(`/api/model-agents/runs/${encodeURIComponent(effectiveSelectedId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        setSelectedAlerts(d.delegationAlerts || []);
        if (d.run) setSelectedRunFallback(d.run);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [effectiveSelectedId]);

  const closeRunModal = () => {
    setSelectedId(null);
    setSelectedAlerts([]);
    setSelectedRunFallback(null);
    onConsumeExternalSelected?.();
  };

  const selected = effectiveSelectedId
    ? (runs.find((r) => r.id === effectiveSelectedId) || (selectedRunFallback?.id === effectiveSelectedId ? selectedRunFallback : null))
    : null;

  useEffect(() => {
    if (selected?.output && outputRef.current) outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [selected?.output]);

  const visibleRuns = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return runs.filter((r) => {
      if (quickFilter === "flagged" && r.delegationStatus !== "flagged") return false;
      if (quickFilter === "high-risk" && r.riskMeta?.risk !== "high") return false;
      if (quickFilter === "chat" && r.source !== "chat") return false;
      if (quickFilter === "agent" && r.source === "chat") return false;
      if (!q) return true;
      return `${r.model} ${r.prompt} ${r.status} ${r.source || "agent"} ${r.delegationStatus || ""} ${r.riskMeta?.risk || ""}`.toLowerCase().includes(q);
    });
  }, [runs, filter, quickFilter]);

  const ackLinkedAlert = async (alertId) => {
    await fetch(`/api/delegation/alerts/${encodeURIComponent(alertId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ acknowledged: true }),
    });
    setSelectedAlerts((prev) => prev.map((a) => (a.id === alertId ? { ...a, acknowledged: true } : a)));
  };

  const toggleAutoTrack = async (next) => {
    setAutoTrack(next);
    setSavingAutoTrack(true);
    setError("");
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelAgentAutoTrack: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not update auto-track setting");
      setAutoTrack(!!data.modelAgentAutoTrack);
    } catch (e) {
      setAutoTrack(!next);
      setError(e.message);
    } finally {
      setSavingAutoTrack(false);
    }
  };

  const spawn = async (event) => {
    event.preventDefault();
    if (!model || !prompt.trim()) return;
    setSpawning(true); setError("");
    try {
      const res = await fetch("/api/model-agents/runs", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, prompt: prompt.trim(), system: system.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not start agent");
      setPrompt(""); setSelectedId(data.run?.id || null); await loadRuns();
    } catch (e) { setError(e.message); }
    finally { setSpawning(false); }
  };

  const stop = async (id) => {
    const res = await fetch(`/api/model-agents/runs/${encodeURIComponent(id)}`, { method: "POST" });
    const data = await res.json();
    if (!res.ok) setError(data.error || "Could not stop run");
    else { await loadRuns(); }
  };

  const remove = async (id) => {
    const res = await fetch(`/api/model-agents/runs/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (res.ok) { setSelectedId(null); await loadRuns(); }
  };

  const quickCounts = useMemo(() => ({
    all: runs.length,
    flagged: runs.filter((r) => r.delegationStatus === "flagged").length,
    "high-risk": runs.filter((r) => r.riskMeta?.risk === "high").length,
    chat: runs.filter((r) => r.source === "chat").length,
    agent: runs.filter((r) => r.source !== "chat").length,
  }), [runs]);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        {!embedded ? (
          <div>
            <p className="mb-1 text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">Workspace / orchestration</p>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">Model agents</h1>
            <p className="mt-1 text-sm text-muted-foreground">Run independent tasks through the models already connected to 9router.</p>
          </div>
        ) : (
          <Toggle
            size="sm"
            checked={autoTrack}
            disabled={savingAutoTrack}
            onChange={toggleAutoTrack}
            label="Auto-track chat"
            title="Automatically track real chat requests here (skips warmup, bypass and internal calls)"
          />
        )}
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
          {!embedded && (
            <div className="rounded-lg border border-border/80 bg-card px-2.5 py-1">
              <Toggle
                size="sm"
                checked={autoTrack}
                disabled={savingAutoTrack}
                onChange={toggleAutoTrack}
                label="Auto-track chat"
                title="Automatically track real chat requests here (skips warmup, bypass and internal calls)"
              />
            </div>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className={`size-1.5 rounded-full ${(stats?.running ?? 0) > 0 ? "animate-pulse bg-blue-500" : "bg-muted-foreground/40"}`} aria-hidden="true" />
            <strong className="font-medium text-foreground">{stats?.running ?? 0}</strong> running
          </span>
          <span>·</span>
          <span><strong className="font-medium text-foreground">{stats?.queued ?? 0}</strong> queued</span>
          <span>·</span>
          <span>limit <strong className="font-medium text-foreground">{stats?.maxConcurrency ?? "—"}</strong></span>
        </div>
      </header>

      <AgentGraph runs={runs} onSelect={(id) => setSelectedId(id)} />

      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="material-symbols-outlined text-[18px]! text-muted-foreground">smart_toy</span>
            <h2 className="text-sm font-semibold tracking-tight">Spawn model agent</h2>
          </div>
          <span className="text-xs tabular-nums text-muted-foreground">
            {prompt.length.toLocaleString()}/32,000 · {Math.round((stats?.timeoutMs || 180000) / 1000)}s timeout
          </span>
        </div>
        <form onSubmit={spawn} className="grid gap-3 p-4 lg:grid-cols-[minmax(14rem,0.85fr)_minmax(0,1.6fr)]">
          <div className="flex flex-col gap-2.5">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">Model
              <NativeSelect className="w-full" value={model} onChange={(e) => setModel(e.target.value)} disabled={!models.length}>
                {!models.length && <NativeSelectOption value="">Loading models…</NativeSelectOption>}
                {models.map((id) => <NativeSelectOption key={id} value={id}>{id}</NativeSelectOption>)}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              <span>System instructions <span className="font-normal text-muted-foreground/70">(optional)</span></span>
              <textarea className="min-h-20 resize-y rounded-lg border border-input bg-background p-2.5 text-sm text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50" value={system} onChange={(e) => setSystem(e.target.value)} placeholder="Role, constraints, or output format…" />
            </label>
          </div>
          <div className="flex flex-col gap-2.5">
            <label className="flex flex-1 flex-col gap-1 text-xs font-medium text-muted-foreground">Task prompt
              <textarea required className="min-h-28 flex-1 resize-y rounded-lg border border-input bg-background p-2.5 text-sm text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Give this model a focused, independent task…" />
            </label>
            <div className="flex justify-end">
              <Button size="sm" type="submit" icon="play_arrow" loading={spawning} disabled={!model || !prompt.trim()}>Start agent</Button>
            </div>
          </div>
          {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive lg:col-span-2">{error}</p>}
        </form>
      </Card>

      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]! text-muted-foreground">history</span>
              <h2 className="text-sm font-semibold tracking-tight">Recent runs</h2>
            </div>
            <div className="flex flex-wrap items-center gap-0.5 rounded-lg border border-border/70 bg-muted/30 p-0.5">
              {[
                { id: "all", label: "All" },
                { id: "flagged", label: "Flagged" },
                { id: "high-risk", label: "High Risk" },
                { id: "chat", label: "Chat" },
                { id: "agent", label: "Agent" },
              ].map((qf) => (
                <button
                  key={qf.id}
                  type="button"
                  onClick={() => setQuickFilter(qf.id)}
                  className={`cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                    quickFilter === qf.id
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {qf.label}
                  {quickCounts[qf.id] > 0 && (
                    <span className="ml-1 text-[11px] tabular-nums opacity-65">{quickCounts[qf.id]}</span>
                  )}
                </button>
              ))}
            </div>
          </div>
          <div className="relative w-full sm:w-56">
            <span className="material-symbols-outlined pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[16px] text-muted-foreground" aria-hidden="true">search</span>
            <input
              aria-label="Filter runs"
              className="h-8 w-full rounded-lg border border-input bg-background pr-3 pl-8 text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
              placeholder="Filter runs…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
        </div>
        <div className="max-h-[min(52vh,520px)] overflow-auto">
          <table className="w-full min-w-[54rem] table-fixed text-sm">
            <colgroup><col className="w-32"/><col className="w-48"/><col/><col className="w-40"/><col className="w-28"/><col className="w-44"/></colgroup>
            <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs"><tr className="border-b border-border/70">
              {[["Status", "w-32"], ["Model", "w-48"], ["Task", ""], ["Guardrail", "w-40"], ["Tokens", "w-28"], ["Started", "w-44"]].map(([label]) => <th key={label} scope="col" className="px-4 py-2 text-left text-xs font-medium text-muted-foreground">{label}</th>)}
            </tr></thead>
            <tbody>
              {loading && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-2">
                      <span className="material-symbols-outlined animate-spin text-[16px]">progress_activity</span>
                      Loading runs…
                    </span>
                  </td>
                </tr>
              )}
              {!loading && !visibleRuns.length && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-xs text-muted-foreground">
                    No matching runs.
                  </td>
                </tr>
              )}
              {visibleRuns.map((run) => <tr key={run.id} tabIndex={0} role="button" aria-label={`Open ${run.model} run`} onClick={() => setSelectedId(run.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelectedId(run.id); } }} className="cursor-pointer border-b border-border/50 outline-none transition-colors last:border-0 hover:bg-muted/40 focus-visible:bg-muted/50">
                <td className="px-4 py-2.5"><div className="flex flex-wrap items-center gap-1"><Badge variant={tone[run.status] || "default"} dot>{run.status}</Badge>{run.source === "chat" && <Badge variant="default">chat</Badge>}</div></td>
                <td className="truncate px-4 py-2.5 font-mono text-xs text-foreground" title={run.model}>{run.model}</td>
                <td className="px-4 py-2.5"><p className="line-clamp-1 break-words text-[13px] text-foreground">{run.prompt}</p></td>
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-1">
                    {run.delegationStatus ? (
                      <Badge variant={run.delegationStatus === "flagged" ? "error" : run.delegationStatus === "clean" ? "success" : "default"}>
                        {run.delegationStatus}
                      </Badge>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                    {run.riskMeta?.risk === "high" && (
                      <Badge variant="warning">L{run.riskMeta.level ?? "?"} high</Badge>
                    )}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-xs tabular-nums text-muted-foreground">{Number(run.tokensTotal || 0).toLocaleString()}</td>
                <td className="px-4 py-2.5 text-xs whitespace-nowrap text-muted-foreground"><span className="tabular-nums">{when(run.startedAt || run.createdAt)}</span><span className="ml-1.5 text-[11px] opacity-70">· {elapsed(run)}</span></td>
              </tr>)}
            </tbody>
          </table>
        </div>
        <div className="flex justify-between border-t border-border/70 px-4 py-2 text-xs text-muted-foreground tabular-nums"><span>{visibleRuns.length} shown</span><span className="inline-flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />Live SSE</span></div>
      </Card>

      <Modal isOpen={!!selected} onClose={closeRunModal} title="Agent run" size="full">
        {selected && <div className="flex max-h-[80vh] flex-col gap-4 overflow-hidden">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border p-3"><p className="text-[11px] uppercase tracking-wide text-muted-foreground">Status</p><div className="mt-1 flex flex-wrap items-center gap-1.5"><Badge variant={tone[selected.status] || "default"} dot>{selected.status}</Badge>{selected.source === "chat" && <Badge variant="default">chat</Badge>}</div></div>
            <div className="rounded-lg border p-3"><p className="text-[11px] uppercase tracking-wide text-muted-foreground">Model</p><p className="mt-1 break-all font-mono text-xs">{selected.model}</p></div>
            <div className="rounded-lg border p-3"><p className="text-[11px] uppercase tracking-wide text-muted-foreground">Tokens · elapsed</p><p className="mt-1 text-sm tabular-nums">{Number(selected.tokensTotal || 0).toLocaleString()} <span className="text-muted-foreground">· {elapsed(selected)}</span></p></div>
          </div>
          {selected.error && <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{selected.error}</div>}
          {(selected.delegationStatus || selected.delegationSummary || selected.riskMeta || selectedAlerts.length > 0) && (
            <section className="rounded-lg border bg-muted/20 p-3 text-xs">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-semibold text-foreground">Delegation & Risk</h3>
                  {selected.delegationStatus && (
                    <Badge variant={selected.delegationStatus === "flagged" ? "error" : selected.delegationStatus === "clean" ? "success" : "default"}>
                      {selected.delegationStatus}
                    </Badge>
                  )}
                  {selected.riskMeta?.risk && (
                    <Badge variant={selected.riskMeta.risk === "high" ? "error" : "default"}>
                      L{selected.riskMeta.level ?? "?"} {selected.riskMeta.risk}
                    </Badge>
                  )}
                  {selected.delegationSummary?.interventions?.nudged && (
                    <Badge variant="default">nudged</Badge>
                  )}
                  {selected.delegationSummary?.interventions?.escalated && (
                    <Badge variant="warning">
                      escalated{selected.delegationSummary.interventions.escalationTarget ? ` → ${selected.delegationSummary.interventions.escalationTarget}` : ""}
                    </Badge>
                  )}
                </div>
                {onOpenDelegationTab && (
                  <Button size="sm" variant="ghost" onClick={() => { closeRunModal(); onOpenDelegationTab(); }}>
                    View in Delegation tab →
                  </Button>
                )}
              </div>
              {selected.delegationSummary && (
                <p className="text-muted-foreground">
                  {selected.delegationSummary.toolCallCount || 0} tool calls · {selected.delegationSummary.errorResultCount || 0} errors · streak {selected.delegationSummary.maxErrorStreak || 0}
                  {selected.delegationSummary.mutatingFiles?.length > 0 && ` · files: ${selected.delegationSummary.mutatingFiles.join(", ")}`}
                </p>
              )}
              {selected.riskMeta?.reasons?.length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-muted-foreground">Risk triggers:</span>
                  {selected.riskMeta.reasons.map((reason) => (
                    <Badge key={reason} variant="warning">{reason}</Badge>
                  ))}
                  {selected.riskMeta.jevChoice && (
                    <span className="font-mono text-muted-foreground">
                      (routed: {selected.riskMeta.choice || "—"} / jev: {selected.riskMeta.jevChoice})
                    </span>
                  )}
                </div>
              )}
              {selectedAlerts.length > 0 && (
                <div className="mt-2 flex flex-col gap-1.5">
                  {selectedAlerts.map((a) => (
                    <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded border bg-background px-2.5 py-1.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <Badge variant={a.severity === "high" ? "error" : "warning"}>{a.alertType}</Badge>
                          {a.acknowledged && <Badge variant="success">acknowledged</Badge>}
                        </div>
                        <p className="mt-0.5 text-foreground break-all">{a.summary}</p>
                      </div>
                      {!a.acknowledged && (
                        <Button size="sm" variant="outline" onClick={() => ackLinkedAlert(a.id)}>Acknowledge</Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
          <section><h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Task prompt</h3><pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/20 p-3 text-xs">{selected.prompt}</pre></section>
          <section className="flex min-h-0 flex-1 flex-col"><div className="mb-1.5 flex items-center justify-between"><h3 className="text-xs font-medium text-muted-foreground">Output</h3><span className="text-[11px] tabular-nums text-muted-foreground">{(selected.output || "").length.toLocaleString()} chars</span></div><pre ref={outputRef} className="min-h-40 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/20 p-4 font-mono text-xs leading-relaxed">{selected.output || (selected.source === "chat" ? "Auto-tracked chat request — the response body is streamed to the client, not captured here." : ACTIVE.has(selected.status) ? "Waiting for model output…" : "No output")}</pre></section>
          <div className="flex items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground"><span>Started {when(selected.startedAt || selected.createdAt)}{selected.endedAt ? ` · finished ${when(selected.endedAt)}` : ""}</span><div className="flex gap-2">{ACTIVE.has(selected.status) && selected.source !== "chat" && <Button size="sm" variant="outline" onClick={() => stop(selected.id)}>Stop</Button>}<Button size="sm" variant="outline" onClick={() => remove(selected.id)}>Delete</Button><Button size="sm" onClick={closeRunModal}>Done</Button></div></div>
        </div>}
      </Modal>
    </div>
  );
}
