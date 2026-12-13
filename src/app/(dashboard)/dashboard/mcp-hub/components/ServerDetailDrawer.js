"use client";

import { useState, useMemo, useEffect } from "react";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button, Toggle } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";

function computeDisabledSet(server) {
  const cached = Array.isArray(server?.cachedTools) ? server.cachedTools : [];
  const filter = server?.toolFilter || { mode: "all", tools: [] };
  const next = new Set();
  if (filter.mode === "deny") {
    for (const t of filter.tools || []) next.add(t);
  } else if (filter.mode === "allow") {
    const allowed = new Set(filter.tools || []);
    for (const t of cached) {
      if (!allowed.has(t.name)) next.add(t.name);
    }
  }
  return next;
}

function formatDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getStatusMeta(server) {
  if (!server?.enabled) {
    return { label: "Disabled", dot: "bg-muted-foreground/40", text: "text-muted-foreground" };
  }
  if (server.config?.directOAuth || server.config?.authMode === "direct_oauth") {
    return { label: "Direct OAuth", dot: "bg-primary", text: "text-primary" };
  }
  if (server.config?.authMode === "hub_oauth") {
    const os = server.oauthMeta?.status;
    if (os === "needs_auth") {
      return { label: "Needs auth", dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-400" };
    }
    if (os === "pending") {
      return { label: "Authorizing", dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-400" };
    }
    if (!server.oauthMeta?.hasTokens) {
      return { label: "OAuth required", dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-400" };
    }
  }
  const rt = server.runtime?.status || "stopped";
  if (rt === "connected") {
    return { label: "Running", dot: "bg-emerald-500", text: "text-emerald-600 dark:text-emerald-400" };
  }
  if (rt === "starting") {
    return { label: "Starting", dot: "bg-amber-500", text: "text-amber-600 dark:text-amber-400" };
  }
  if (rt === "error" || server.runtime?.lastError || server.lastError) {
    return { label: "Error", dot: "bg-red-500", text: "text-red-600 dark:text-red-400" };
  }
  return { label: "Idle", dot: "bg-muted-foreground/60", text: "text-muted-foreground" };
}

export default function ServerDetailDrawer({
  isOpen,
  onClose,
  server,
  initialTab = "overview",
  profiles = [],
  calls24h = 0,
  busyId = null,
  onAction,
  onSyncOAuth,
  onConnectOAuth,
  onDisconnectOAuth,
  onToggleEnabled,
  onEdit,
  onDelete,
  onUpdated,
}) {
  const [tab, setTab] = useState(() => initialTab);
  const [search, setSearch] = useState("");
  const [toolView, setToolView] = useState("all"); // all | enabled | hidden
  const [expandedTool, setExpandedTool] = useState(null);
  const [disabledSet, setDisabledSet] = useState(() => computeDisabledSet(server));
  const [dirtyFilter, setDirtyFilter] = useState(false);
  const [savingFilter, setSavingFilter] = useState(false);

  // Connection test (initialize + tools/list against the live upstream)
  const [connTesting, setConnTesting] = useState(false);
  const [connTest, setConnTest] = useState(null); // { ok, skipped, latencyMs, toolCount, error, stoppedByProbe, message }

  // Live tool call tester inside expanded tool
  const [testArgsText, setTestArgsText] = useState("{}");
  const [runningTool, setRunningTool] = useState(false);
  const [testResult, setTestResult] = useState(null); // { ok, ms, output }

  // Logs state
  const [logs, setLogs] = useState("");
  const [logsLoaded, setLogsLoaded] = useState(false);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [localError, setLocalError] = useState("");
  const { copied, copy } = useCopyToClipboard(1500);
  const [copiedKey, setCopiedKey] = useState(null);

  const tools = useMemo(
    () => (Array.isArray(server?.cachedTools) ? server.cachedTools : []),
    [server]
  );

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
      setLogsLoaded(true);
    } catch (e) {
      setLogs(`Failed to fetch logs: ${e.message}`);
      setLogsLoaded(true);
    } finally {
      setLoadingLogs(false);
    }
  };

  useEffect(() => {
    if (!isOpen || !server?.id || initialTab !== "logs") return;
    let active = true;
    fetch(`/api/mcp-hub/servers/${server.id}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "logs" }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (!active) return;
        setLogs(data.logs || "");
        setLogsLoaded(true);
      })
      .catch((e) => {
        if (!active) return;
        setLogs(`Failed to fetch logs: ${e.message}`);
        setLogsLoaded(true);
      });
    return () => { active = false; };
  }, [isOpen, server?.id, initialTab]);

  const handleSwitchTab = (next) => {
    setTab(next);
    if (next === "logs" && !logsLoaded) {
      fetchLogs();
    }
  };

  const handleCopy = (key, text) => {
    setCopiedKey(key);
    copy(text);
  };

  const handleToggleTool = (toolName, enabled) => {
    setDisabledSet((prev) => {
      const next = new Set(prev);
      if (enabled) next.delete(toolName);
      else next.add(toolName);
      return next;
    });
    setDirtyFilter(true);
  };

  const handleSaveToolFilter = async () => {
    if (!server) return;
    setSavingFilter(true);
    setLocalError("");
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
      setDirtyFilter(false);
      onUpdated?.();
    } catch (err) {
      setLocalError(err.message);
    } finally {
      setSavingFilter(false);
    }
  };

  const handleTestConnection = async () => {
    if (!server) return;
    setConnTesting(true);
    setConnTest(null);
    try {
      const res = await fetch(`/api/mcp-hub/servers/${server.id}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setConnTest({ ...data, at: Date.now() });
      onUpdated?.();
    } catch (err) {
      setConnTest({ ok: false, error: err.message, at: Date.now() });
    } finally {
      setConnTesting(false);
    }
  };

  const handleRunTestTool = async (toolName) => {
    if (!server) return;
    setRunningTool(true);
    setTestResult(null);
    const started = performance.now();
    try {
      const args = testArgsText.trim() ? JSON.parse(testArgsText) : {};
      const exposedName = `${server.slug}__${toolName}`;
      const res = await fetch("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Date.now(),
          method: "tools/call",
          params: { name: exposedName, arguments: args },
        }),
      });
      const ms = Math.round(performance.now() - started);
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data?.error?.message || `HTTP ${res.status}`);
      }
      const isErr = Boolean(data?.result?.isError);
      const textBlocks = (data?.result?.content || [])
        .map((c) => (c.type === "text" ? c.text : JSON.stringify(c)))
        .join("\n");
      setTestResult({
        ok: !isErr,
        ms,
        output: textBlocks || JSON.stringify(data.result, null, 2),
      });
      onUpdated?.();
    } catch (err) {
      setTestResult({
        ok: false,
        ms: Math.round(performance.now() - started),
        output: err.message,
      });
    } finally {
      setRunningTool(false);
    }
  };

  const filteredTools = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tools.filter((t) => {
      const hidden = disabledSet.has(t.name);
      if (toolView === "enabled" && hidden) return false;
      if (toolView === "hidden" && !hidden) return false;
      if (!q) return true;
      return (
        String(t.name || "").toLowerCase().includes(q) ||
        String(t.description || "").toLowerCase().includes(q)
      );
    });
  }, [tools, search, toolView, disabledSet]);

  const matchingProfiles = useMemo(() => {
    if (!server) return [];
    return profiles.filter((p) => {
      if (p.isDefault && (!p.serverRules || p.serverRules.length === 0)) return server.enabled;
      return (p.serverRules || []).some((r) => r.serverId === server.id && r.enabled);
    });
  }, [profiles, server]);

  if (!server) return null;

  const st = getStatusMeta(server);
  const isConnected = server.runtime?.status === "connected";
  const errMsg = server.runtime?.lastError || server.lastError;
  const activeToolCount = Math.max(0, tools.length - disabledSet.size);
  const secretBucket = server.transport === "stdio" ? server.secretsMeta?.env : server.secretsMeta?.headers;
  const secretEntries = Object.entries(secretBucket || {});
  const commandFull = server.transport === "stdio"
    ? `${server.config?.command || ""} ${(server.config?.args || []).join(" ")}`.trim()
    : server.transport === "builtin"
      ? `builtin://${server.config?.builtinId || ""}`
      : (server.config?.url || "");

  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && onClose?.()}>
      <SheetContent
        side="right"
        className="flex h-full w-full flex-col gap-0 p-0 sm:max-w-[620px]"
      >
        {/* Top Header */}
        <SheetHeader className="border-b border-border px-5 py-4 pr-12">
          <div className="flex flex-wrap items-center gap-2">
            <SheetTitle className="truncate text-base font-semibold text-foreground">
              {server.name}
            </SheetTitle>
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
              {server.slug}
            </code>
            <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${st.text}`}>
              <span className={`size-1.5 rounded-full ${st.dot}`} />
              {st.label}
            </span>
          </div>

          {/* Action bar */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Toggle
                checked={server.enabled}
                onChange={(v) => onToggleEnabled?.(server, v)}
                disabled={busyId === `${server.id}:toggle`}
                label={server.enabled ? "Enabled" : "Disabled"}
                size="sm"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {server.config?.directOAuth || server.config?.authMode === "direct_oauth" ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!server.enabled}
                  loading={busyId === `${server.id}:sync-oauth`}
                  onClick={() => onSyncOAuth?.(server)}
                >
                  Sync to harnesses
                </Button>
              ) : (
                <>
                  {server.config?.authMode === "hub_oauth" && (!server.oauthMeta?.hasTokens || server.oauthMeta?.status === "needs_auth") && (
                    <Button
                      size="xs"
                      disabled={!server.enabled}
                      loading={busyId === `${server.id}:oauth-connect`}
                      onClick={() => onConnectOAuth?.(server)}
                    >
                      {server.oauthMeta?.status === "needs_auth" ? "Reconnect OAuth" : "Connect OAuth"}
                    </Button>
                  )}
                  {isConnected ? (
                    <>
                      <Button
                        size="xs"
                        variant="outline"
                        loading={busyId === `${server.id}:restart`}
                        onClick={() => onAction?.(server, "restart")}
                      >
                        Restart
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        loading={busyId === `${server.id}:stop`}
                        onClick={() => onAction?.(server, "stop")}
                      >
                        Stop
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!server.enabled}
                      loading={busyId === `${server.id}:start`}
                      onClick={() => onAction?.(server, "start")}
                    >
                      Start
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!server.enabled}
                    loading={busyId === `${server.id}:refresh-tools`}
                    onClick={() => onAction?.(server, "refresh-tools")}
                  >
                    Refresh tools
                  </Button>
                </>
              )}
              <Button
                size="xs"
                variant="outline"
                disabled={!server.enabled}
                loading={connTesting}
                onClick={handleTestConnection}
                title={
                  server.enabled
                    ? "Test connection (initialize + tools/list)"
                    : "Enable this server first"
                }
              >
                Test connection
              </Button>
              <Button size="xs" variant="ghost" onClick={() => onEdit?.(server)}>
                Edit
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => onDelete?.(server)}
                className="text-red-600 hover:bg-red-500/10 hover:text-red-600 dark:text-red-400"
              >
                Delete
              </Button>
            </div>
          </div>
        </SheetHeader>

        {/* Underline Tabs */}
        <div className="flex items-center gap-6 border-b border-border px-5">
          {[
            { id: "overview", label: "Overview" },
            { id: "tools", label: "Tools", meta: `${activeToolCount}/${tools.length}` },
            { id: "logs", label: "Stderr logs" },
          ].map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => handleSwitchTab(t.id)}
                className={`relative inline-flex items-center gap-1.5 py-2.5 text-xs font-medium transition-colors ${
                  active ? "text-foreground" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <span>{t.label}</span>
                {t.meta && (
                  <span className="text-[11px] font-normal text-muted-foreground tabular-nums">
                    {t.meta}
                  </span>
                )}
                {active && <span className="absolute inset-x-0 bottom-0 h-[2px] bg-foreground" />}
              </button>
            );
          })}
        </div>

        {/* Scrollable Body */}
        <div className="custom-scrollbar flex-1 overflow-y-auto px-5 py-4">
          {localError && (
            <div className="mb-3 rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3 py-2 text-xs text-red-700 dark:text-red-400">
              {localError}
            </div>
          )}

          {tab === "overview" ? (
            <div className="space-y-5">
              {(server.config?.directOAuth || server.config?.authMode === "direct_oauth") && (
                <div className="flex items-start justify-between gap-3 rounded-lg border border-primary/25 bg-primary/[0.06] px-3.5 py-2.5 text-xs text-foreground">
                  <div className="min-w-0">
                    <div className="font-medium text-primary">Direct OAuth (delegated to harnesses)</div>
                    <p className="mt-0.5 text-muted-foreground">
                      This server does not authenticate through 9Router Hub. Sync it directly into Claude Code, Codex, Hermes, AGY, CommandCode, Cursor, or Pi so each harness runs its own native browser OAuth flow.
                    </p>
                  </div>
                </div>
              )}

              {server.config?.authMode === "hub_oauth" && (
                <div className={`rounded-lg border px-3.5 py-3 text-xs ${
                  server.oauthMeta?.status === "needs_auth"
                    ? "border-amber-500/35 bg-amber-500/[0.06]"
                    : server.oauthMeta?.hasTokens
                      ? "border-emerald-500/30 bg-emerald-500/[0.05]"
                      : "border-border bg-muted/25"
                }`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-foreground">
                        Hub OAuth — {server.oauthMeta?.status === "needs_auth"
                          ? "Needs reconnection"
                          : server.oauthMeta?.hasTokens
                            ? "Connected"
                            : server.oauthMeta?.status === "pending"
                              ? "Waiting for authorization"
                              : "Not connected"}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {server.oauthMeta?.issuer ? `Issuer: ${server.oauthMeta.issuer}` : "Connect once here — the Hub keeps the tokens and refreshes them, so Pi and every other harness just call the tools through /mcp."}
                        {server.oauthMeta?.scope ? ` · Scope: ${server.oauthMeta.scope}` : ""}
                        {server.oauthMeta?.expiresAt ? ` · Expires ${formatDateTime(server.oauthMeta.expiresAt)}` : ""}
                      </div>
                      {server.oauthMeta?.lastError && (
                        <div className="mt-1 font-mono text-[11px] text-red-600 dark:text-red-400">
                          {server.oauthMeta.lastError}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        size="xs"
                        variant={server.oauthMeta?.hasTokens && server.oauthMeta?.status !== "needs_auth" ? "outline" : "default"}
                        disabled={!server.enabled}
                        loading={busyId === `${server.id}:oauth-connect`}
                        onClick={() => onConnectOAuth?.(server)}
                      >
                        {server.oauthMeta?.status === "needs_auth"
                          ? "Reconnect OAuth"
                          : server.oauthMeta?.hasTokens
                            ? "Re-auth"
                            : "Connect OAuth"}
                      </Button>
                      {(server.oauthMeta?.hasTokens || server.oauthMeta?.status === "needs_auth") && (
                        <Button
                          size="xs"
                          variant="ghost"
                          loading={busyId === `${server.id}:oauth-disconnect`}
                          onClick={() => onDisconnectOAuth?.(server)}
                          className="text-red-600 hover:bg-red-500/10 hover:text-red-600 dark:text-red-400"
                        >
                          Disconnect
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {errMsg && (
                <div className="flex items-start justify-between gap-3 rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3.5 py-2.5 text-xs text-red-700 dark:text-red-400">
                  <div className="min-w-0 break-words">
                    <div className="font-medium">Last connection error</div>
                    <div className="mt-0.5 font-mono text-[11px]">{errMsg}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSwitchTab("logs")}
                    className="shrink-0 font-medium underline underline-offset-2"
                  >
                    View logs
                  </button>
                </div>
              )}

              {connTest && (
                <div
                  className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                    connTest.ok
                      ? "border-emerald-500/30 bg-emerald-500/[0.05] text-foreground"
                      : "border-red-500/25 bg-red-500/[0.06] text-red-700 dark:text-red-400"
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-medium">
                    <span className={`size-1.5 rounded-full ${connTest.ok ? "bg-emerald-500" : "bg-red-500"}`} />
                    {connTest.ok
                      ? connTest.skipped
                        ? "Connection test skipped"
                        : "Connection OK"
                      : "Connection test failed"}
                    {connTesting && <span className="text-muted-foreground">· testing…</span>}
                  </div>
                  <div className="mt-0.5 break-words font-mono text-[11px]">
                    {connTest.ok
                      ? connTest.skipped
                        ? connTest.message || "Direct OAuth — verified inside each harness"
                        : `${connTest.latencyMs} ms · ${connTest.toolCount} tool${
                            connTest.toolCount === 1 ? "" : "s"
                          }${connTest.stoppedByProbe ? " · probe process stopped after test" : ""}`
                      : connTest.error || "Unknown error"}
                  </div>
                </div>
              )}

              {/* 3-column summary strip */}
              <div className="grid grid-cols-3 divide-x divide-border rounded-lg border border-border bg-card">
                <div className="px-3.5 py-3">
                  <div className="text-[11px] text-muted-foreground">Exposed tools</div>
                  <div className="mt-0.5 text-lg font-semibold text-foreground tabular-nums">
                    {activeToolCount}
                    {tools.length > activeToolCount && (
                      <span className="ml-1 text-xs font-normal text-muted-foreground">/ {tools.length}</span>
                    )}
                  </div>
                </div>
                <div className="px-3.5 py-3">
                  <div className="text-[11px] text-muted-foreground" title="MCP tool calls the Hub forwarded upstream in the last 24h">Hub calls (24h)</div>
                  <div className="mt-0.5 text-lg font-semibold text-foreground tabular-nums">
                    {Number(calls24h || 0).toLocaleString()}
                  </div>
                </div>
                <div className="px-3.5 py-3">
                  <div className="text-[11px] text-muted-foreground">Runtime</div>
                  <div className="mt-0.5 truncate text-sm font-medium text-foreground tabular-nums">
                    {server.runtime?.pid ? `PID ${server.runtime.pid}` : server.transport}
                  </div>
                </div>
              </div>

              {/* Endpoint / Command */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">
                    {server.transport === "stdio" ? "Command & arguments" : "Endpoint"}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy("target", commandFull)}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    {copied && copiedKey === "target" ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg border border-border bg-muted/35 p-3 font-mono text-xs leading-relaxed text-foreground whitespace-pre-wrap break-all">
                  {commandFull || "(not set)"}
                </pre>
              </div>

              {/* Structured details well */}
              <div className="divide-y divide-border/70 rounded-lg border border-border">
                <div className="flex items-center justify-between px-3.5 py-2.5 text-xs">
                  <span className="text-muted-foreground">Transport</span>
                  <span className="font-medium text-foreground">{server.transport}</span>
                </div>
                {server.config?.cwd && (
                  <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 text-xs">
                    <span className="shrink-0 text-muted-foreground">Working directory</span>
                    <code className="truncate font-mono text-foreground">{server.config.cwd}</code>
                  </div>
                )}
                {(server.transport === "http" || server.transport === "sse") && (
                  <div className="flex items-center justify-between px-3.5 py-2.5 text-xs">
                    <span className="text-muted-foreground">Local/LAN network</span>
                    <span className="text-foreground">
                      {server.config?.allowLocalNetwork ? "Allowed" : "Blocked (SSRF guard)"}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between px-3.5 py-2.5 text-xs">
                  <span className="text-muted-foreground">Idle auto-stop</span>
                  <span className="text-foreground tabular-nums">
                    {server.options?.idleTimeoutSec > 0 ? `${server.options.idleTimeoutSec}s` : "Persistent (0s)"}
                  </span>
                </div>
                <div className="flex items-center justify-between px-3.5 py-2.5 text-xs">
                  <span className="text-muted-foreground">Call timeout</span>
                  <span className="text-foreground tabular-nums">
                    {((server.options?.callTimeoutMs || 60000) / 1000).toFixed(0)}s
                  </span>
                </div>
                <div className="flex items-center justify-between px-3.5 py-2.5 text-xs">
                  <span className="text-muted-foreground">Smart output filter</span>
                  <span className="text-foreground">
                    {server.options?.smartFilterOutput !== false
                      ? `On (max ${(server.options?.maxOutputChars || 50000).toLocaleString()} chars)`
                      : "Off"}
                  </span>
                </div>
                <div className="flex items-center justify-between px-3.5 py-2.5 text-xs">
                  <span className="text-muted-foreground">Last connected</span>
                  <span className="text-foreground tabular-nums">{formatDateTime(server.lastConnectedAt)}</span>
                </div>
                <div className="flex items-center justify-between px-3.5 py-2.5 text-xs">
                  <span className="text-muted-foreground">Updated</span>
                  <span className="text-foreground tabular-nums">{formatDateTime(server.updatedAt)}</span>
                </div>
              </div>

              {/* Secrets (masked) */}
              {server.transport !== "builtin" && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-foreground">
                      Encrypted {server.transport === "stdio" ? "environment variables" : "HTTP headers"}
                    </span>
                    <button
                      type="button"
                      onClick={() => onEdit?.(server)}
                      className="text-primary hover:underline"
                    >
                      Manage
                    </button>
                  </div>
                  {secretEntries.length === 0 ? (
                    <p className="text-xs text-muted-foreground">None configured.</p>
                  ) : (
                    <div className="divide-y divide-border/70 rounded-lg border border-border">
                      {secretEntries.map(([k, meta]) => (
                        <div key={k} className="flex items-center justify-between px-3.5 py-2 text-xs">
                          <code className="font-mono text-foreground">{k}</code>
                          <span className="text-muted-foreground">{meta?.preview || "••••"}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Profiles containing this server */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-foreground">Exposed via profiles</div>
                {matchingProfiles.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {server.enabled
                      ? "Not assigned to any profile."
                      : "Enable this server to expose its tools on profiles."}
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {matchingProfiles.map((p) => (
                      <span
                        key={p.id}
                        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2.5 py-1 text-xs text-foreground"
                      >
                        <span className="font-medium">{p.name}</span>
                        <code className="font-mono text-[11px] text-muted-foreground">
                          {p.isDefault ? "/mcp" : `/mcp/${p.slug}`}
                        </code>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : tab === "tools" ? (
            <div className="space-y-3">
              {/* Filter controls */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[180px] flex-1">
                  <span className="material-symbols-outlined pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[15px]! leading-none text-muted-foreground">
                    search
                  </span>
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter tools…"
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
                      onClick={() => setToolView(m.id)}
                      className={`h-7 rounded-md px-2 font-medium transition-colors ${
                        toolView === m.id ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground tabular-nums">
                  Showing {filteredTools.length} of {tools.length} tools
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => { setDisabledSet(new Set()); setDirtyFilter(true); }}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    Enable all
                  </button>
                  <span className="text-border">·</span>
                  <button
                    type="button"
                    onClick={() => { setDisabledSet(new Set(tools.map((t) => t.name))); setDirtyFilter(true); }}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    Disable all
                  </button>
                </div>
              </div>

              {filteredTools.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
                  {tools.length === 0
                    ? "No tools cached yet. Click Refresh tools above to connect and discover them."
                    : "No tools match your search or filter."}
                </div>
              ) : (
                <div className="divide-y divide-border/70 rounded-lg border border-border">
                  {filteredTools.map((t) => {
                    const isOn = !disabledSet.has(t.name);
                    const isExpanded = expandedTool === t.name;
                    const props = t.inputSchema?.properties || {};
                    const propCount = Object.keys(props).length;
                    const exposedName = `${server.slug}__${t.name}`;

                    return (
                      <div key={t.name} className={`px-3.5 py-2.5 ${!isOn ? "opacity-60" : ""}`}>
                        <div className="flex items-start justify-between gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              setExpandedTool(isExpanded ? null : t.name);
                              setTestArgsText("{}");
                              setTestResult(null);
                            }}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <code className="break-all font-mono text-xs font-semibold text-foreground">
                                {exposedName}
                              </code>
                              <span className="text-[11px] text-muted-foreground">
                                ({propCount} {propCount === 1 ? "param" : "params"}) {isExpanded ? "▾" : "▸"}
                              </span>
                            </div>
                            {t.description && (
                              <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                                {t.description}
                              </p>
                            )}
                          </button>
                          <Toggle
                            checked={isOn}
                            onChange={(v) => handleToggleTool(t.name, v)}
                            size="sm"
                            aria-label={`Toggle ${t.name}`}
                          />
                        </div>

                        {isExpanded && (
                          <div className="mt-3 space-y-3 border-t border-border/60 pt-3">
                            {t.description && (
                              <p className="text-xs leading-relaxed text-foreground">{t.description}</p>
                            )}
                            <div>
                              <div className="mb-1 text-[11px] font-medium text-muted-foreground">Input schema</div>
                              <pre className="max-h-48 overflow-auto rounded-md border border-border bg-muted/40 p-2.5 font-mono text-[11px] text-foreground">
                                {JSON.stringify(t.inputSchema || { type: "object", properties: {} }, null, 2)}
                              </pre>
                            </div>

                            {server.enabled && isOn && (
                              <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
                                <div className="flex items-center justify-between text-xs">
                                  <span className="font-medium text-foreground">Test tool call</span>
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    loading={runningTool}
                                    onClick={() => handleRunTestTool(t.name)}
                                  >
                                    Run
                                  </Button>
                                </div>
                                <textarea
                                  value={testArgsText}
                                  onChange={(e) => setTestArgsText(e.target.value)}
                                  rows={3}
                                  placeholder='{"query": "example"}'
                                  className="w-full rounded-md border border-border bg-background p-2 font-mono text-[11px] text-foreground focus:border-primary focus:outline-none"
                                />
                                {testResult && (
                                  <div className="space-y-1">
                                    <div
                                      className={`text-[11px] font-medium tabular-nums ${
                                        testResult.ok
                                          ? "text-emerald-700 dark:text-emerald-400"
                                          : "text-red-600 dark:text-red-400"
                                      }`}
                                    >
                                      {testResult.ok ? "Succeeded" : "Error"} · {testResult.ms} ms
                                    </div>
                                    <pre className="max-h-48 overflow-auto rounded-md border border-border bg-background p-2 font-mono text-[11px] text-foreground whitespace-pre-wrap break-words">
                                      {testResult.output}
                                    </pre>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  Last 32 KB of stderr output (secrets redacted).
                </span>
                <div className="flex items-center gap-1.5">
                  {logs && (
                    <Button size="xs" variant="ghost" onClick={() => handleCopy("logs", logs)}>
                      {copied && copiedKey === "logs" ? "Copied" : "Copy"}
                    </Button>
                  )}
                  <Button size="xs" variant="outline" loading={loadingLogs} onClick={fetchLogs}>
                    Refresh
                  </Button>
                </div>
              </div>
              <pre className="max-h-[65vh] overflow-auto rounded-lg border border-border bg-neutral-950 p-3.5 font-mono text-[11px] leading-relaxed text-neutral-200 whitespace-pre-wrap">
                {loadingLogs && !logsLoaded ? "Loading logs…" : (logs || "(no stderr output recorded)")}
              </pre>
            </div>
          )}
        </div>

        {/* Sticky footer when tool filter has unsaved changes */}
        {tab === "tools" && dirtyFilter && (
          <div className="flex items-center justify-between border-t border-border bg-card px-5 py-3">
            <span className="text-xs text-muted-foreground">Unsaved tool visibility changes</span>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => { setDisabledSet(computeDisabledSet(server)); setDirtyFilter(false); }}
                disabled={savingFilter}
              >
                Reset
              </Button>
              <Button size="sm" onClick={handleSaveToolFilter} loading={savingFilter}>
                Save filter
              </Button>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
