"use client";

import { useState, useMemo } from "react";
import { Modal, Button, Toggle } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";

function computeInitialDisabled(server) {
  const cached = Array.isArray(server?.cachedTools) ? server.cachedTools : [];
  const filter = server?.toolFilter || { mode: "all", tools: [] };
  const nextDisabled = new Set();
  if (filter.mode === "deny") {
    for (const t of filter.tools || []) nextDisabled.add(t);
  } else if (filter.mode === "allow") {
    const allowed = new Set(filter.tools || []);
    for (const t of cached) {
      if (!allowed.has(t.name)) nextDisabled.add(t.name);
    }
  }
  return nextDisabled;
}

export default function ToolToggleModal({ isOpen, onClose, server, onUpdated }) {
  const [tab, setTab] = useState("tools");
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState("all"); // all | enabled | hidden
  const [expandedTool, setExpandedTool] = useState(null);
  const [tools, setTools] = useState(() => (Array.isArray(server?.cachedTools) ? server.cachedTools : []));
  const [disabledSet, setDisabledSet] = useState(() => computeInitialDisabled(server));
  const [logs, setLogs] = useState("");
  const [loadingTools, setLoadingTools] = useState(false);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { copied, copy } = useCopyToClipboard(1500);

  const fetchLogs = async () => {
    if (!server) return;
    setLoadingLogs(true);
    try {
      const res = await fetch(`/api/mcp-hub/servers/${server.id}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logs" }),
      });
      const data = await res.json();
      setLogs(data.logs || "");
    } catch (e) {
      setLogs(`Failed to fetch logs: ${e.message}`);
    } finally {
      setLoadingLogs(false);
    }
  };

  const handleRefreshTools = async () => {
    if (!server) return;
    setLoadingTools(true);
    setError("");
    try {
      const res = await fetch(`/api/mcp-hub/servers/${server.id}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh-tools" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to refresh tools");
      setTools(Array.isArray(data.tools) ? data.tools : []);
      onUpdated?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingTools(false);
    }
  };

  const toggleTool = (name, enabled) => {
    setDisabledSet((prev) => {
      const next = new Set(prev);
      if (enabled) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const handleSaveFilter = async () => {
    if (!server) return;
    setSaving(true);
    setError("");
    try {
      const denied = [...disabledSet];
      const toolFilter = denied.length === 0 ? { mode: "all", tools: [] } : { mode: "deny", tools: denied };
      const res = await fetch(`/api/mcp-hub/servers/${server.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toolFilter }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save tool filter");
      onUpdated?.();
      onClose?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const filteredTools = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tools.filter((t) => {
      const isHidden = disabledSet.has(t.name);
      if (viewMode === "enabled" && isHidden) return false;
      if (viewMode === "hidden" && !isHidden) return false;
      if (!q) return true;
      return (
        String(t.name || "").toLowerCase().includes(q) ||
        String(t.description || "").toLowerCase().includes(q)
      );
    });
  }, [tools, search, viewMode, disabledSet]);

  if (!server) return null;

  const activeCount = tools.length - disabledSet.size;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`${server.name}: Tools & logs`}
      size="xl"
      footer={
        tab === "tools" ? (
          <div className="flex w-full items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground tabular-nums">
              {activeCount} of {tools.length} tools exposed to harnesses
            </span>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
              <Button size="sm" onClick={handleSaveFilter} loading={saving}>Save filter</Button>
            </div>
          </div>
        ) : (
          <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
        )
      }
    >
      <div className="space-y-3.5">
        {/* Underline sub-tabs */}
        <div className="flex items-center justify-between border-b border-border">
          <div className="-mb-px flex gap-5">
            <button
              type="button"
              onClick={() => setTab("tools")}
              className={`relative pb-2.5 text-xs font-medium transition-colors ${
                tab === "tools" ? "text-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Tools <span className="ml-1 text-muted-foreground tabular-nums">{activeCount}/{tools.length}</span>
              {tab === "tools" && <span className="absolute inset-x-0 bottom-0 h-[2px] bg-foreground" />}
            </button>
            <button
              type="button"
              onClick={() => { setTab("logs"); fetchLogs(); }}
              className={`relative pb-2.5 text-xs font-medium transition-colors ${
                tab === "logs" ? "text-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Stderr logs
              {tab === "logs" && <span className="absolute inset-x-0 bottom-0 h-[2px] bg-foreground" />}
            </button>
          </div>

          <div className="pb-2">
            {tab === "tools" ? (
              <Button size="sm" variant="outline" onClick={handleRefreshTools} loading={loadingTools}>
                Refresh live tools
              </Button>
            ) : (
              <div className="flex items-center gap-2">
                {logs && (
                  <Button size="sm" variant="ghost" onClick={() => copy(logs)}>
                    {copied ? "Copied" : "Copy logs"}
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={fetchLogs} loading={loadingLogs}>
                  Refresh
                </Button>
              </div>
            )}
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3 py-2 text-xs text-red-700 dark:text-red-400">
            {error}
          </div>
        )}

        {tab === "tools" ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative min-w-[200px] flex-1">
                <span className="material-symbols-outlined pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[15px]! leading-none text-muted-foreground">
                  search
                </span>
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search tool name or description…"
                  className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                />
              </div>

              <div className="inline-flex h-8 items-center rounded-lg border border-border bg-background p-0.5 text-xs">
                {[
                  { id: "all", label: "All" },
                  { id: "enabled", label: "Exposed" },
                  { id: "hidden", label: "Hidden" },
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setViewMode(m.id)}
                    className={`h-7 rounded-md px-2.5 font-medium transition-colors ${
                      viewMode === m.id ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1">
                <Button size="xs" variant="ghost" onClick={() => setDisabledSet(new Set())}>Enable all</Button>
                <Button size="xs" variant="ghost" onClick={() => setDisabledSet(new Set(tools.map((t) => t.name)))}>
                  Disable all
                </Button>
              </div>
            </div>

            {filteredTools.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
                {tools.length === 0
                  ? "No tools cached yet. Click Refresh live tools to connect and discover them."
                  : "No tools match your search or filter."}
              </div>
            ) : (
              <div className="divide-y divide-border/70 rounded-lg border border-border">
                {filteredTools.map((t) => {
                  const isOn = !disabledSet.has(t.name);
                  const isOpenSchema = expandedTool === t.name;
                  const propCount = Object.keys(t.inputSchema?.properties || {}).length;
                  return (
                    <div key={t.name} className={`px-3.5 py-2.5 transition-colors ${!isOn ? "opacity-60" : ""}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <code className="font-mono text-xs font-semibold text-foreground">
                              {server.slug}__{t.name}
                            </code>
                            <button
                              type="button"
                              onClick={() => setExpandedTool(isOpenSchema ? null : t.name)}
                              className="text-[11px] text-muted-foreground hover:text-foreground"
                            >
                              {propCount} {propCount === 1 ? "param" : "params"} {isOpenSchema ? "▾" : "▸"}
                            </button>
                          </div>
                          {t.description && (
                            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{t.description}</p>
                          )}
                        </div>
                        <Toggle
                          checked={isOn}
                          onChange={(v) => toggleTool(t.name, v)}
                          size="sm"
                          aria-label={`Toggle ${t.name}`}
                        />
                      </div>
                      {isOpenSchema && (
                        <pre className="mt-2 overflow-x-auto rounded-md border border-border bg-muted/40 p-2.5 font-mono text-[11px] text-foreground">
                          {JSON.stringify(t.inputSchema || { type: "object", properties: {} }, null, 2)}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Last 32 KB of stderr output from this server. Stored secret values are automatically redacted.
            </p>
            <pre className="max-h-80 overflow-auto rounded-lg border border-border bg-neutral-950 p-3.5 font-mono text-[11px] leading-relaxed text-neutral-200 whitespace-pre-wrap">
              {logs || "(no stderr output recorded)"}
            </pre>
          </div>
        )}
      </div>
    </Modal>
  );
}
