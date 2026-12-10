"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { Button, Toggle, ConfirmModal } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import ServerModal from "./components/ServerModal";
import ImportJsonModal from "./components/ImportJsonModal";
import AiAddServerModal from "./components/AiAddServerModal";
import ServerDetailDrawer from "./components/ServerDetailDrawer";
import ProfileModal from "./components/ProfileModal";
import CodeModeModal from "./components/CodeModeModal";
import CodeModeRunsPanel from "./components/CodeModeRunsPanel";
import HarnessSnippets from "./components/HarnessSnippets";

// Single-hue tonal ladder (primary blue) for the tool-budget breakdown bar — no rainbow hues.
const BUDGET_TONES = [
  "bg-primary",
  "bg-primary/75",
  "bg-primary/55",
  "bg-primary/40",
  "bg-primary/28",
  "bg-foreground/25",
  "bg-foreground/15",
];

function effectiveToolCount(server) {
  const all = Array.isArray(server?.cachedTools) ? server.cachedTools : [];
  const total = server?.runtime?.toolCount ?? all.length;
  const f = server?.toolFilter;
  if (!f || f.mode === "all" || all.length === 0) return { active: total, total };
  const set = new Set(Array.isArray(f.tools) ? f.tools : []);
  const active = f.mode === "allow"
    ? all.filter((t) => set.has(t.name)).length
    : all.filter((t) => !set.has(t.name)).length;
  return { active, total: all.length };
}

function getServerStatusMeta(server) {
  if (!server.enabled) {
    return { key: "disabled", label: "Disabled", dot: "bg-muted-foreground/40", text: "text-muted-foreground" };
  }
  if (server.config?.directOAuth || server.config?.authMode === "direct_oauth") {
    return { key: "oauth", label: "Direct OAuth", dot: "bg-primary", text: "text-primary" };
  }
  if (server.config?.authMode === "hub_oauth") {
    const os = server.oauthMeta?.status;
    if (os === "needs_auth") {
      return { key: "needs_auth", label: "Needs auth", dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-400" };
    }
    if (os === "pending") {
      return { key: "starting", label: "Authorizing", dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-400" };
    }
    if (!server.oauthMeta?.hasTokens) {
      return { key: "needs_auth", label: "OAuth required", dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-400" };
    }
  }
  const rt = server.runtime?.status || "stopped";
  if (rt === "connected") {
    return { key: "running", label: "Running", dot: "bg-emerald-500", text: "text-emerald-700 dark:text-emerald-400" };
  }
  if (rt === "starting") {
    return { key: "starting", label: "Starting", dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-400" };
  }
  if (rt === "error" || server.runtime?.lastError || server.lastError) {
    return { key: "error", label: "Error", dot: "bg-red-500", text: "text-red-600 dark:text-red-400" };
  }
  return { key: "stopped", label: "Idle", dot: "bg-muted-foreground/60", text: "text-muted-foreground" };
}

function formatTime(date) {
  if (!date) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export default function McpHubClient() {
  const [tab, setTab] = useState("servers");
  const [status, setStatus] = useState(null);
  const [servers, setServers] = useState([]);
  const [profiles, setProfiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  // Per-server connection test results: { [serverId]: { pending?, ok, latencyMs, toolCount, skipped, error, at } }
  const [testResults, setTestResults] = useState({});

  // Filters (Servers ledger)
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all"); // all | enabled | running | disabled
  const [transportFilter, setTransportFilter] = useState("all"); // all | stdio | http | sse | builtin

  // Quick endpoint bar state
  const [barProfileSlug, setBarProfileSlug] = useState("default");
  const [pingResult, setPingResult] = useState(null); // { ok, ms, text }
  const [pinging, setPinging] = useState(false);
  const [quickSyncing, setQuickSyncing] = useState(false);
  const [quickSyncResult, setQuickSyncResult] = useState(null); // { ok, text }
  const { copied, copy } = useCopyToClipboard(1800);
  const [copiedKey, setCopiedKey] = useState(null);

  // Modals & Detail Drawer
  const [serverModalOpen, setServerModalOpen] = useState(false);
  const [editingServer, setEditingServer] = useState(null);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [detailTarget, setDetailTarget] = useState(null); // { serverId, tab: 'overview'|'tools'|'logs' }
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [codeModeProfile, setCodeModeProfile] = useState(null);
  const [editingProfile, setEditingProfile] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [oauthPopupUrl, setOauthPopupUrl] = useState(null);

  const fetchHubData = useCallback(async () => {
    const [stRes, srvRes, profRes] = await Promise.all([
      fetch("/api/mcp-hub/status", { cache: "no-store" }),
      fetch("/api/mcp-hub/servers", { cache: "no-store" }),
      fetch("/api/mcp-hub/profiles", { cache: "no-store" }),
    ]);
    const [stData, srvData, profData] = await Promise.all([
      stRes.json(),
      srvRes.json(),
      profRes.json(),
    ]);
    if (!stRes.ok) throw new Error(stData.error || "Couldn't load MCP Hub status");
    if (!srvRes.ok) throw new Error(srvData.error || "Couldn't load MCP servers");
    if (!profRes.ok) throw new Error(profData.error || "Couldn't load MCP profiles");
    return {
      status: stData,
      servers: Array.isArray(srvData.servers) ? srvData.servers : [],
      profiles: Array.isArray(profData.profiles) ? profData.profiles : [],
    };
  }, []);

  const loadAll = useCallback(async ({ silent = false } = {}) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const data = await fetchHubData();
      setStatus(data.status);
      setServers(data.servers);
      setProfiles(data.profiles);
      setLastUpdated(new Date());
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [fetchHubData]);

  useEffect(() => {
    let active = true;
    fetchHubData()
      .then((data) => {
        if (!active) return;
        setStatus(data.status);
        setServers(data.servers);
        setProfiles(data.profiles);
        setLastUpdated(new Date());
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err.message);
        setLoading(false);
      });
    return () => { active = false; };
  }, [fetchHubData]);

  // Derived metrics computed strictly from live rows so every number reconciles
  const metrics = useMemo(() => {
    let enabledCount = 0;
    let hubEnabledCount = 0;
    let directOAuthCount = 0;
    let runningCount = 0;
    let errorCount = 0;
    let exposedTools = 0;
    const contributors = [];

    for (const s of servers) {
      if (s.enabled) enabledCount++;
      if (s.config?.directOAuth) {
        if (s.enabled) directOAuthCount++;
        continue;
      }
      if (s.enabled) hubEnabledCount++;
      const rt = s.runtime?.status || "stopped";
      if (rt === "connected") runningCount++;
      if (s.enabled && (rt === "error" || s.runtime?.lastError || s.lastError)) errorCount++;
      const { active } = effectiveToolCount(s);
      if (s.enabled) {
        exposedTools += active;
        if (active > 0) {
          contributors.push({ server: s, count: active });
        }
      }
    }

    contributors.sort((a, b) => b.count - a.count);
    const totalCalls24h = Object.values(status?.calls24h || {}).reduce((acc, n) => acc + (Number(n) || 0), 0);

    return {
      totalServers: servers.length,
      enabledCount,
      hubEnabledCount,
      directOAuthCount,
      disabledCount: servers.length - enabledCount,
      runningCount,
      errorCount,
      exposedTools,
      contributors,
      totalCalls24h,
      activeSessions: status?.activeSessions ?? 0,
      sseSubscribers: status?.sseSubscribers ?? 0,
    };
  }, [servers, status]);

  const filteredServers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return servers.filter((s) => {
      if (statusFilter === "enabled" && !s.enabled) return false;
      if (statusFilter === "disabled" && s.enabled) return false;
      if (statusFilter === "running" && s.runtime?.status !== "connected") return false;
      if (statusFilter === "oauth" && !s.config?.directOAuth) return false;
      if (transportFilter !== "all" && s.transport !== transportFilter) return false;
      if (!q) return true;
      const target = s.transport === "stdio"
        ? `${s.config?.command || ""} ${(s.config?.args || []).join(" ")}`
        : (s.config?.url || s.config?.builtinId || "");
      return (
        String(s.name || "").toLowerCase().includes(q) ||
        String(s.slug || "").toLowerCase().includes(q) ||
        target.toLowerCase().includes(q)
      );
    });
  }, [servers, search, statusFilter, transportFilter]);

  const serverById = useMemo(
    () => Object.fromEntries(servers.map((s) => [s.id, s])),
    [servers]
  );

  const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:20128";
  const activeEndpointUrl = barProfileSlug === "default" ? `${origin}/mcp` : `${origin}/mcp/${barProfileSlug}`;

  const handleCopy = (key, text) => {
    setCopiedKey(key);
    copy(text);
  };

  const handlePing = async () => {
    setPinging(true);
    setPingResult(null);
    const started = performance.now();
    try {
      const res = await fetch(activeEndpointUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      const ms = Math.round(performance.now() - started);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setPingResult({ ok: true, ms, text: `Healthy · ${ms} ms` });
    } catch (err) {
      setPingResult({ ok: false, ms: 0, text: err.message });
    } finally {
      setPinging(false);
    }
  };

  const handleQuickSyncHarnesses = async () => {
    setQuickSyncing(true);
    setQuickSyncResult(null);
    try {
      const res = await fetch("/api/mcp-hub/harnesses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync", profileSlug: barProfileSlug }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Sync failed");
      const okCount = (data.results || []).filter((r) => r.ok).length;
      const failCount = (data.results || []).filter((r) => !r.ok).length;
      setQuickSyncResult({
        ok: failCount === 0,
        text: failCount === 0 ? `Synced ${okCount} harnesses` : `Synced ${okCount}, ${failCount} failed`,
      });
    } catch (err) {
      setQuickSyncResult({ ok: false, text: err.message });
    } finally {
      setQuickSyncing(false);
    }
  };

  const handleServerAction = async (server, action) => {
    setBusyId(`${server.id}:${action}`);
    setError("");
    try {
      const res = await fetch(`/api/mcp-hub/servers/${server.id}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Action ${action} failed`);
      await loadAll({ silent: true });
    } catch (err) {
      setError(`${server.name}: ${err.message}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleTestServer = async (server) => {
    setBusyId(`${server.id}:test`);
    setTestResults((prev) => ({ ...prev, [server.id]: { pending: true } }));
    try {
      const res = await fetch(`/api/mcp-hub/servers/${server.id}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setTestResults((prev) => ({ ...prev, [server.id]: { ...data, at: Date.now() } }));
      // A successful probe refreshes cachedTools/lastConnectedAt server-side.
      if (data.ok) await loadAll({ silent: true });
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [server.id]: { ok: false, error: err.message, at: Date.now() },
      }));
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleServer = async (server, enabled) => {
    setBusyId(`${server.id}:toggle`);
    setError("");
    try {
      const res = await fetch(`/api/mcp-hub/servers/${server.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.error || "Failed to update server");
      }
      await loadAll({ silent: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  };

  const openServerDetail = (server, initialTab = "overview") => {
    if (!server?.id) return;
    setDetailTarget({ serverId: server.id, tab: initialTab });
  };

  const detailServer = detailTarget ? serverById[detailTarget.serverId] || null : null;

  const handleConfirmDelete = async () => {
    if (!confirmDelete) return;
    setBusyId(`delete:${confirmDelete.id}`);
    try {
      const endpoint = confirmDelete.kind === "profile"
        ? `/api/mcp-hub/profiles/${confirmDelete.id}`
        : `/api/mcp-hub/servers/${confirmDelete.id}`;
      const res = await fetch(endpoint, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Delete failed");
      if (confirmDelete.kind === "server" && detailTarget?.serverId === confirmDelete.id) {
        setDetailTarget(null);
      }
      setConfirmDelete(null);
      await loadAll({ silent: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  };

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const handleCallback = (payload) => {
      if (!payload || payload.type !== "mcp_oauth_callback") return;
      setOauthPopupUrl(null);
      if (payload.ok) {
        setQuickSyncResult({ ok: true, text: `OAuth connected for ${payload.serverSlug || "server"}` });
      } else if (payload.error) {
        setError(`OAuth failed: ${payload.error}`);
      }
      loadAll({ silent: true });
    };
    const onMessage = (e) => {
      if (e.origin !== window.location.origin) return;
      handleCallback(e.data);
    };
    const onStorage = (e) => {
      if (e.key !== "mcp_oauth_callback" || !e.newValue) return;
      try {
        const parsed = JSON.parse(e.newValue);
        handleCallback(parsed?.data);
      } catch {}
    };
    window.addEventListener("message", onMessage);
    window.addEventListener("storage", onStorage);
    let ch = null;
    try {
      ch = new BroadcastChannel("mcp_oauth_callback");
      ch.onmessage = (e) => handleCallback(e.data);
    } catch {}
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("storage", onStorage);
      try { ch?.close(); } catch {}
    };
  }, [loadAll]);

  const handleConnectOAuth = async (server) => {
    setBusyId(`${server.id}:oauth-connect`);
    setError("");
    setOauthPopupUrl(null);
    try {
      const res = await fetch(`/api/mcp-hub/servers/${server.id}/oauth/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to start OAuth flow");
      if (data.alreadyConnected) {
        await loadAll({ silent: true });
        return;
      }
      const popup = window.open(
        data.authorizationUrl,
        "mcp_oauth_popup",
        "width=600,height=720,menubar=no,toolbar=no"
      );
      if (!popup) {
        setOauthPopupUrl({ serverName: server.name, url: data.authorizationUrl });
      }
      await loadAll({ silent: true });
    } catch (err) {
      setError(`${server.name}: ${err.message}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnectOAuth = async (server) => {
    setBusyId(`${server.id}:oauth-disconnect`);
    setError("");
    try {
      const res = await fetch(`/api/mcp-hub/servers/${server.id}/oauth/disconnect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Disconnect failed");
      await loadAll({ silent: true });
    } catch (err) {
      setError(`${server.name}: ${err.message}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncSingleOAuth = async (server) => {
    setBusyId(`${server.id}:sync-oauth`);
    setError("");
    try {
      const res = await fetch("/api/mcp-hub/harnesses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "sync",
          oauthOnly: true,
          includeDirectOAuth: true,
          directOAuthServerIds: [server.id],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Sync failed");
      const okCount = (data.results || []).filter((r) => r.ok).length;
      setQuickSyncResult({ ok: true, text: `Pushed ${server.slug} to ${okCount} harnesses` });
    } catch (err) {
      setError(`${server.name}: ${err.message}`);
    } finally {
      setBusyId(null);
    }
  };

  const statusPills = [
    { id: "all", label: "All", count: metrics.totalServers },
    { id: "enabled", label: "Enabled", count: metrics.enabledCount },
    { id: "running", label: "Running", count: metrics.runningCount },
    { id: "oauth", label: "Direct OAuth", count: metrics.directOAuthCount },
    { id: "disabled", label: "Disabled", count: metrics.disabledCount },
  ];

  return (
    <div className="mx-auto w-full max-w-[1280px] space-y-6">
      {oauthPopupUrl && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/[0.08] px-4 py-2.5 text-xs text-foreground">
          <span>
            Popup blocked for <strong>{oauthPopupUrl.serverName}</strong>. Open the OAuth login link manually:
          </span>
          <div className="flex items-center gap-2">
            <a
              href={oauthPopupUrl.url}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-md bg-primary px-2.5 py-1 font-medium text-primary-foreground hover:opacity-90"
            >
              Open OAuth Login
            </a>
            <button
              type="button"
              onClick={() => copy(oauthPopupUrl.url)}
              className="rounded-md border border-border px-2 py-1 text-muted-foreground hover:text-foreground"
            >
              {copied ? "Copied" : "Copy URL"}
            </button>
          </div>
        </div>
      )}

      {/* 1. Divided KPI Strip + Live Gateway Endpoint (one cohesive surface, zero tile clutter) */}
      <section className="rounded-xl border border-border bg-card">
        {/* Top joined Gateway Endpoint row */}
        <div className="flex flex-col gap-3 border-b border-border px-5 py-3.5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
              <span className="size-2 rounded-full bg-emerald-500" />
              Gateway endpoint
            </span>
            <div className="flex min-w-0 max-w-full items-center overflow-hidden rounded-lg border border-border bg-background">
              <select
                aria-label="Select MCP profile"
                value={barProfileSlug}
                onChange={(e) => { setBarProfileSlug(e.target.value); setPingResult(null); }}
                className="h-8 border-r border-border bg-muted/40 px-2.5 text-xs font-medium text-foreground focus:outline-none"
              >
                {(profiles.length > 0 ? profiles : [{ slug: "default", name: "default" }]).map((p) => (
                  <option key={p.slug} value={p.slug}>{p.slug}</option>
                ))}
              </select>
              <code className="truncate px-3 py-1 font-mono text-xs text-foreground">
                {activeEndpointUrl}
              </code>
              <button
                type="button"
                onClick={() => handleCopy("top-url", activeEndpointUrl)}
                className="h-8 shrink-0 border-l border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
              >
                {copied && copiedKey === "top-url" ? "Copied" : "Copy"}
              </button>
            </div>
            <button
              type="button"
              onClick={handlePing}
              disabled={pinging}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground disabled:opacity-50"
            >
              <span className={`material-symbols-outlined text-[15px]! leading-none ${pinging ? "animate-spin" : ""}`}>
                {pinging ? "progress_activity" : "network_ping"}
              </span>
              {pinging ? "Pinging…" : "Ping"}
            </button>
            <button
              type="button"
              onClick={handleQuickSyncHarnesses}
              disabled={quickSyncing}
              title={`Sync ${activeEndpointUrl} to all installed AI harnesses`}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 disabled:opacity-50"
            >
              <span className={`material-symbols-outlined text-[15px]! leading-none ${quickSyncing ? "animate-spin" : ""}`}>
                {quickSyncing ? "progress_activity" : "sync"}
              </span>
              {quickSyncing ? "Syncing…" : "Sync to harnesses"}
            </button>
            {pingResult && (
              <span
                className={`text-xs font-medium tabular-nums ${
                  pingResult.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 dark:text-red-400"
                }`}
              >
                {pingResult.text}
              </span>
            )}
            {quickSyncResult && (
              <button
                type="button"
                onClick={() => setTab("connect")}
                className={`text-xs font-medium underline-offset-2 hover:underline ${
                  quickSyncResult.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 dark:text-red-400"
                }`}
              >
                {quickSyncResult.text}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {lastUpdated && (
              <span className="tabular-nums">Updated {formatTime(lastUpdated)}</span>
            )}
            <button
              type="button"
              onClick={() => loadAll({ silent: true })}
              disabled={refreshing}
              aria-label="Refresh MCP Hub status"
              title="Refresh"
              className="inline-flex size-8 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground disabled:opacity-50"
            >
              <span className={`material-symbols-outlined text-[16px]! leading-none ${refreshing ? "animate-spin" : ""}`}>
                refresh
              </span>
            </button>
          </div>
        </div>

        {/* Divided 4-column metric strip */}
        {loading ? (
          <div className="grid grid-cols-2 divide-y divide-border sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="space-y-2 px-5 py-4">
                <div className="h-3.5 w-24 rounded bg-muted" />
                <div className="h-7 w-16 rounded bg-muted" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 divide-y divide-border sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            <div className="px-5 py-4">
              <div className="text-xs text-muted-foreground">Exposed tools</div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-[28px] font-semibold leading-tight tracking-tight text-foreground tabular-nums">
                  {metrics.exposedTools.toLocaleString()}
                </span>
                <span className="text-xs text-muted-foreground">
                  across {metrics.hubEnabledCount} Hub{metrics.directOAuthCount > 0 ? ` · ${metrics.directOAuthCount} OAuth` : ""}
                </span>
              </div>
            </div>

            <div className="px-5 py-4">
              <div className="text-xs text-muted-foreground">Running servers</div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-2xl font-medium leading-tight text-foreground tabular-nums">
                  {metrics.runningCount}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  / {metrics.totalServers} configured
                </span>
              </div>
            </div>

            <div className="px-5 py-4">
              <div className="text-xs text-muted-foreground">Harness sessions</div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-2xl font-medium leading-tight text-foreground tabular-nums">
                  {metrics.activeSessions}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {metrics.sseSubscribers > 0 ? `${metrics.sseSubscribers} live SSE` : "Streamable HTTP"}
                </span>
              </div>
            </div>

            <div className="px-5 py-4">
              <div className="text-xs text-muted-foreground">Tool calls (24h)</div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-2xl font-medium leading-tight text-foreground tabular-nums">
                  {metrics.totalCalls24h.toLocaleString()}
                </span>
                {metrics.errorCount > 0 ? (
                  <span className="text-xs font-medium text-red-600 dark:text-red-400 tabular-nums">
                    {metrics.errorCount} errored
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">0 errors</span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Signature element: Tool Context Distribution Strip (click any server to prune tools) */}
        {!loading && metrics.exposedTools > 0 && metrics.contributors.length > 0 && (
          <div className="border-t border-border px-5 py-3">
            <div className="mb-2 flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-foreground">Tool context share</span>
              <span className="text-muted-foreground">Click a server to hide unused tools</span>
            </div>
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted gap-[2px]">
              {metrics.contributors.map((item, idx) => {
                const pct = (item.count / metrics.exposedTools) * 100;
                const tone = BUDGET_TONES[Math.min(idx, BUDGET_TONES.length - 1)];
                return (
                  <button
                    key={item.server.id}
                    type="button"
                    onClick={() => openServerDetail(item.server, "tools")}
                    style={{ width: `${Math.max(pct, 1.5)}%` }}
                    title={`${item.server.name}: ${item.count} tools (${Math.round(pct)}%). Click to filter tools`}
                    className={`${tone} h-full transition-opacity hover:opacity-80 focus:outline-none`}
                    aria-label={`${item.server.name}: ${item.count} tools`}
                  />
                );
              })}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              {metrics.contributors.slice(0, 7).map((item, idx) => {
                const tone = BUDGET_TONES[Math.min(idx, BUDGET_TONES.length - 1)];
                return (
                  <button
                    key={item.server.id}
                    type="button"
                    onClick={() => openServerDetail(item.server, "tools")}
                    className="inline-flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span className={`size-2 rounded-full ${tone}`} />
                    <span className="font-medium text-foreground">{item.server.slug}</span>
                    <span className="tabular-nums">{item.count}</span>
                  </button>
                );
              })}
              {metrics.contributors.length > 7 && (
                <span className="text-muted-foreground">
                  +{metrics.contributors.length - 7} more
                </span>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 2. Underline Tabs + Primary Actions on one balanced bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border">
        <nav className="-mb-px flex items-center gap-6" aria-label="MCP Hub views">
          {[
            { id: "servers", label: "Servers", count: metrics.totalServers },
            { id: "profiles", label: "Profiles", count: profiles.length },
            { id: "connect", label: "Connect harnesses", count: null },
            { id: "code-runs", label: "Code Mode runs", count: status?.codeMode?.runs24h || null },
          ].map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`relative inline-flex items-center gap-2 pb-3 text-sm font-medium transition-colors ${
                  active
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <span>{t.label}</span>
                {t.count !== null && (
                  <span className="text-xs font-normal text-muted-foreground tabular-nums">
                    {t.count}
                  </span>
                )}
                {active && (
                  <span className="absolute inset-x-0 bottom-0 h-[2px] bg-foreground" />
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 pb-2.5">
          {tab === "servers" && (
            <>
              <Button variant="outline" size="sm" icon="auto_awesome" onClick={() => setAiModalOpen(true)}>
                Add with AI
              </Button>
              <Button variant="outline" size="sm" onClick={() => setImportModalOpen(true)}>
                Import JSON
              </Button>
              <Button
                size="sm"
                icon="add"
                onClick={() => { setEditingServer(null); setServerModalOpen(true); }}
              >
                Add server
              </Button>
            </>
          )}
          {tab === "profiles" && (
            <Button
              size="sm"
              icon="add"
              onClick={() => { setEditingProfile(null); setProfileModalOpen(true); }}
            >
              New profile
            </Button>
          )}
        </div>
      </div>

      {/* Inline error notice */}
      {error && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-red-500/25 bg-red-500/[0.06] px-4 py-2.5 text-xs text-red-700 dark:text-red-400">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-[16px]! leading-none">error</span>
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => loadAll({ silent: true })}
            className="shrink-0 font-medium underline underline-offset-2 hover:opacity-80"
          >
            Retry
          </button>
        </div>
      )}

      {/* 3. Main View Content */}
      {loading ? (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="divide-y divide-border">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex items-center justify-between gap-4 px-5 py-4">
                <div className="space-y-2">
                  <div className="h-4 w-44 rounded bg-muted" />
                  <div className="h-3 w-72 rounded bg-muted/70" />
                </div>
                <div className="h-6 w-24 rounded bg-muted" />
              </div>
            ))}
          </div>
        </div>
      ) : tab === "servers" ? (
        <section className="space-y-3">
          {/* Toolbar: Search + Status scope + Transport filter */}
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-64">
                <span className="material-symbols-outlined pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[16px]! leading-none text-muted-foreground">
                  search
                </span>
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter by name, slug, or URL…"
                  className="h-8 w-full rounded-lg border border-border bg-card pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                />
              </div>

              <div className="inline-flex h-8 items-center rounded-lg border border-border bg-card p-0.5">
                {statusPills.map((p) => {
                  const active = statusFilter === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setStatusFilter(p.id)}
                      className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
                        active
                          ? "bg-muted text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <span>{p.label}</span>
                      <span className="text-[11px] text-muted-foreground tabular-nums">{p.count}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <select
                aria-label="Filter by transport"
                value={transportFilter}
                onChange={(e) => setTransportFilter(e.target.value)}
                className="h-8 rounded-lg border border-border bg-card px-2.5 text-xs text-foreground focus:border-primary focus:outline-none"
              >
                <option value="all">All transports</option>
                <option value="stdio">Local stdio</option>
                <option value="http">Streamable HTTP</option>
                <option value="sse">SSE (legacy)</option>
                <option value="builtin">Built-in</option>
              </select>
            </div>
          </div>

          {/* Unified Operational Ledger */}
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            {servers.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm font-medium text-foreground">No MCP servers registered yet</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Add a local stdio server, a remote HTTP/SSE endpoint, or paste an existing mcpServers JSON file.
                </p>
                <div className="mt-4 flex justify-center gap-2">
                  <Button variant="outline" size="sm" icon="auto_awesome" onClick={() => setAiModalOpen(true)}>
                    Add with AI
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setImportModalOpen(true)}>
                    Import JSON
                  </Button>
                  <Button size="sm" onClick={() => { setEditingServer(null); setServerModalOpen(true); }}>
                    Add server
                  </Button>
                </div>
              </div>
            ) : filteredServers.length === 0 ? (
              <div className="px-6 py-10 text-center text-xs text-muted-foreground">
                No servers match the current filter.{" "}
                <button
                  type="button"
                  onClick={() => { setSearch(""); setStatusFilter("all"); setTransportFilter("all"); }}
                  className="font-medium text-foreground underline underline-offset-2"
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-border text-xs font-normal text-muted-foreground">
                      <th className="py-2.5 pl-5 pr-3 font-normal">Server</th>
                      <th className="hidden px-3 py-2.5 font-normal md:table-cell">Transport</th>
                      <th className="px-3 py-2.5 font-normal">Status</th>
                      <th className="px-3 py-2.5 text-right font-normal">Tools</th>
                      <th className="hidden px-3 py-2.5 text-right font-normal lg:table-cell">Calls (24h)</th>
                      <th className="py-2.5 pl-3 pr-5 text-right font-normal">Controls</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {filteredServers.map((srv) => {
                      const st = getServerStatusMeta(srv);
                      const isConnected = srv.runtime?.status === "connected";
                      const { active: activeTools, total: totalTools } = effectiveToolCount(srv);
                      const calls = status?.calls24h?.[srv.slug] || 0;
                      const errMsg = srv.runtime?.lastError || srv.lastError;
                      const targetSummary = srv.transport === "stdio"
                        ? `${srv.config?.command || ""} ${(srv.config?.args || []).join(" ")}`.trim()
                        : srv.transport === "builtin"
                          ? `builtin://${srv.config?.builtinId || ""}`
                          : (srv.config?.url || "");

                      const isSelected = detailTarget?.serverId === srv.id;

                      return (
                        <tr
                          key={srv.id}
                          onClick={() => openServerDetail(srv, "overview")}
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openServerDetail(srv, "overview");
                            }
                          }}
                          className={`group cursor-pointer transition-colors focus:outline-none focus-visible:bg-muted/50 ${
                            isSelected ? "bg-muted/60" : "hover:bg-muted/35"
                          } ${!srv.enabled ? "opacity-70" : ""}`}
                        >
                          {/* Identity + endpoint/command subline */}
                          <td className="max-w-[440px] py-3 pl-5 pr-3 align-middle">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium text-foreground">
                                {srv.name}
                              </span>
                              <code className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                                {srv.slug}__
                              </code>
                            </div>
                            <div
                              className="mt-0.5 truncate font-mono text-xs text-muted-foreground"
                              title={targetSummary}
                            >
                              {targetSummary}
                            </div>
                            {errMsg && srv.enabled && (
                              <div className="mt-1 flex items-center gap-2 text-[11px] text-red-600 dark:text-red-400">
                                <span className="truncate" title={errMsg}>{errMsg}</span>
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); openServerDetail(srv, "logs"); }}
                                  className="shrink-0 font-medium underline underline-offset-2"
                                >
                                  Logs
                                </button>
                              </div>
                            )}
                          </td>

                          {/* Transport */}
                          <td className="hidden whitespace-nowrap px-3 py-3 align-middle md:table-cell">
                            <div className="text-xs font-medium text-foreground">{srv.transport}</div>
                            <div className="text-[11px] text-muted-foreground tabular-nums">
                              {srv.config?.directOAuth
                                ? "harness OAuth"
                                : srv.runtime?.pid
                                  ? `PID ${srv.runtime.pid}`
                                  : srv.options?.idleTimeoutSec > 0
                                    ? `idle ${srv.options.idleTimeoutSec}s`
                                    : "persistent"}
                            </div>
                          </td>

                          {/* Single clean status indicator + last connection test */}
                          <td className="whitespace-nowrap px-3 py-3 align-middle">
                            <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${st.text}`}>
                              <span className={`size-1.5 shrink-0 rounded-full ${st.dot}`} />
                              {st.label}
                            </span>
                            {(() => {
                              const probe = testResults[srv.id];
                              if (!probe) return null;
                              if (probe.pending) {
                                return (
                                  <div className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                                    Testing connection…
                                  </div>
                                );
                              }
                              const okLabel = probe.skipped
                                ? "Skipped · direct OAuth"
                                : `${probe.latencyMs}ms · ${probe.toolCount} tool${probe.toolCount === 1 ? "" : "s"}`;
                              return (
                                <div
                                  className={`mt-1 max-w-[210px] truncate text-[11px] font-medium tabular-nums ${
                                    probe.ok
                                      ? "text-emerald-700 dark:text-emerald-400"
                                      : "text-red-600 dark:text-red-400"
                                  }`}
                                  title={
                                    probe.ok
                                      ? `Connection OK${probe.stoppedByProbe ? " — temporary process stopped after test" : ""}`
                                      : probe.error || "Connection test failed"
                                  }
                                >
                                  {probe.ok ? "✓ " : "✕ "}
                                  {probe.ok ? okLabel : `Failed · ${probe.error || "unknown error"}`}
                                </div>
                              );
                            })()}
                          </td>

                          {/* Right-aligned tabular tool count */}
                          <td className="whitespace-nowrap px-3 py-3 text-right align-middle">
                            {srv.config?.directOAuth ? (
                              <span className="text-xs text-muted-foreground" title="Authenticated directly in each harness">
                                Harness
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); openServerDetail(srv, "tools"); }}
                                className="inline-flex items-baseline justify-end gap-1 rounded px-1.5 py-0.5 text-sm font-medium text-foreground tabular-nums transition-colors hover:bg-muted"
                                title="Inspect & toggle tools"
                              >
                                <span>{activeTools}</span>
                                {totalTools > activeTools && (
                                  <span className="text-xs font-normal text-muted-foreground">
                                    / {totalTools}
                                  </span>
                                )}
                              </button>
                            )}
                          </td>

                          {/* Right-aligned 24h calls */}
                          <td className="hidden whitespace-nowrap px-3 py-3 text-right align-middle text-sm text-muted-foreground tabular-nums lg:table-cell">
                            {srv.config?.directOAuth ? "—" : calls.toLocaleString()}
                          </td>

                          {/* Consistent row controls */}
                          <td
                            className="whitespace-nowrap py-3 pl-3 pr-5 text-right align-middle"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <Toggle
                                checked={srv.enabled}
                                onChange={(v) => handleToggleServer(srv, v)}
                                disabled={busyId === `${srv.id}:toggle`}
                                size="sm"
                                aria-label={`Enable ${srv.name}`}
                              />

                              {srv.config?.directOAuth || srv.config?.authMode === "direct_oauth" ? (
                                <button
                                  type="button"
                                  disabled={!srv.enabled || busyId === `${srv.id}:sync-oauth`}
                                  onClick={() => handleSyncSingleOAuth(srv)}
                                  title="Push this Direct OAuth MCP to all installed harnesses"
                                  aria-label={`Sync ${srv.name} to harnesses`}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-40"
                                >
                                  <span className={`material-symbols-outlined text-[14px]! leading-none ${busyId === `${srv.id}:sync-oauth` ? "animate-spin" : ""}`}>
                                    {busyId === `${srv.id}:sync-oauth` ? "progress_activity" : "sync"}
                                  </span>
                                  <span>Sync</span>
                                </button>
                              ) : srv.config?.authMode === "hub_oauth" && (!srv.oauthMeta?.hasTokens || srv.oauthMeta?.status === "needs_auth") ? (
                                <button
                                  type="button"
                                  disabled={!srv.enabled || busyId === `${srv.id}:oauth-connect`}
                                  onClick={() => handleConnectOAuth(srv)}
                                  title="Sign in via OAuth popup"
                                  aria-label={`Connect OAuth for ${srv.name}`}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 text-xs font-medium text-amber-700 transition-colors hover:bg-amber-500/20 disabled:opacity-40 dark:text-amber-300"
                                >
                                  <span className={`material-symbols-outlined text-[14px]! leading-none ${busyId === `${srv.id}:oauth-connect` ? "animate-spin" : ""}`}>
                                    {busyId === `${srv.id}:oauth-connect` ? "progress_activity" : "login"}
                                  </span>
                                  <span>{srv.oauthMeta?.status === "needs_auth" ? "Reconnect" : "Connect"}</span>
                                </button>
                              ) : isConnected ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={busyId === `${srv.id}:restart`}
                                    onClick={() => handleServerAction(srv, "restart")}
                                    title="Restart server"
                                    aria-label={`Restart ${srv.name}`}
                                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
                                  >
                                    <span className={`material-symbols-outlined text-[16px]! leading-none ${busyId === `${srv.id}:restart` ? "animate-spin" : ""}`}>
                                      restart_alt
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyId === `${srv.id}:stop`}
                                    onClick={() => handleServerAction(srv, "stop")}
                                    title="Stop server"
                                    aria-label={`Stop ${srv.name}`}
                                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
                                  >
                                    <span className="material-symbols-outlined text-[16px]! leading-none">
                                      stop_circle
                                    </span>
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={!srv.enabled || busyId === `${srv.id}:start`}
                                  onClick={() => handleServerAction(srv, "start")}
                                  title={srv.enabled ? "Connect & discover tools" : "Enable server first"}
                                  aria-label={`Start ${srv.name}`}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-40"
                                >
                                  <span className={`material-symbols-outlined text-[14px]! leading-none ${busyId === `${srv.id}:start` ? "animate-spin" : ""}`}>
                                    {busyId === `${srv.id}:start` ? "progress_activity" : "play_arrow"}
                                  </span>
                                  <span>Start</span>
                                </button>
                              )}

                              {!(srv.config?.directOAuth || srv.config?.authMode === "direct_oauth") && (
                                <button
                                  type="button"
                                  disabled={!srv.enabled || busyId === `${srv.id}:test`}
                                  onClick={() => handleTestServer(srv)}
                                  title={srv.enabled ? "Test connection (initialize + tools/list)" : "Enable server first"}
                                  aria-label={`Test connection for ${srv.name}`}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-40"
                                >
                                  <span className={`material-symbols-outlined text-[14px]! leading-none ${busyId === `${srv.id}:test` ? "animate-spin" : ""}`}>
                                    {busyId === `${srv.id}:test` ? "progress_activity" : "network_check"}
                                  </span>
                                  <span>Test</span>
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => openServerDetail(srv, "tools")}
                                title="Tools & stderr logs"
                                aria-label={`Inspect tools and logs for ${srv.name}`}
                                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                              >
                                <span className="material-symbols-outlined text-[16px]! leading-none">
                                  tune
                                </span>
                              </button>

                              <button
                                type="button"
                                onClick={() => { setEditingServer(srv); setServerModalOpen(true); }}
                                title="Edit server"
                                aria-label={`Edit ${srv.name}`}
                                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                              >
                                <span className="material-symbols-outlined text-[16px]! leading-none">
                                  edit
                                </span>
                              </button>

                              <button
                                type="button"
                                onClick={() => setConfirmDelete({ kind: "server", id: srv.id, name: srv.name })}
                                title="Delete server"
                                aria-label={`Delete ${srv.name}`}
                                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400"
                              >
                                <span className="material-symbols-outlined text-[16px]! leading-none">
                                  delete
                                </span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      ) : tab === "profiles" ? (
        <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {profiles.map((p) => {
            const ep = p.isDefault ? `${origin}/mcp` : `${origin}/mcp/${p.slug}`;
            const toolCount = p.cachedToolCount ?? 0;
            const totalHub = Math.max(metrics.exposedTools, 1);
            const sharePct = Math.min(Math.round((toolCount / totalHub) * 100), 100);
            const savedPct = Math.max(0, 100 - sharePct);
            const includedServers = p.isDefault && (!p.serverRules || p.serverRules.length === 0)
              ? servers.filter((s) => s.enabled)
              : (p.serverRules || [])
                  .filter((r) => r.enabled)
                  .map((r) => serverById[r.serverId])
                  .filter(Boolean);

            return (
              <div
                key={p.id}
                className="flex flex-col justify-between rounded-xl border border-border bg-card p-5"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="truncate text-[15px] font-semibold text-foreground">{p.name}</h3>
                        {p.isDefault && (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                            Default
                          </span>
                        )}
                      </div>
                      {p.description && (
                        <p className="mt-0.5 text-xs text-muted-foreground">{p.description}</p>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-lg font-semibold leading-none text-foreground tabular-nums">
                        {toolCount}
                      </div>
                      <div className="mt-1 text-[11px] text-muted-foreground">tools</div>
                    </div>
                  </div>

                  {/* Joined endpoint copy strip */}
                  <div className="flex items-center justify-between overflow-hidden rounded-lg border border-border bg-background">
                    <code className="truncate px-3 py-1.5 font-mono text-xs text-foreground">
                      {p.isDefault ? "/mcp" : `/mcp/${p.slug}`}
                    </code>
                    <button
                      type="button"
                      onClick={() => handleCopy(`prof-${p.id}`, ep)}
                      className="h-7 shrink-0 border-l border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                    >
                      {copied && copiedKey === `prof-${p.id}` ? "Copied" : "Copy URL"}
                    </button>
                  </div>

                  {/* Context footprint ratio bar */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                      <span>{includedServers.length} servers included</span>
                      <span>
                        {p.isDefault
                          ? "100% of active Hub"
                          : savedPct > 0
                            ? `${savedPct}% smaller context`
                            : "Full Hub"}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-primary transition-[width]"
                        style={{ width: `${sharePct}%` }}
                      />
                    </div>
                  </div>

                  {/* Code Mode status */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      p.codeMode?.enabled
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-500"
                        : "border-border bg-muted/40 text-muted-foreground"
                    }`}>
                      <span className={`size-1.5 rounded-full ${p.codeMode?.enabled ? "bg-emerald-500" : "bg-muted-foreground/40"}`} />
                      Code Mode {p.codeMode?.enabled ? "on" : "off"}
                    </span>
                    {p.codeMode?.enabled && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                        {p.codeMode.expose} · {p.codeMode.sandbox}
                      </span>
                    )}
                  </div>

                  {/* Server chips */}
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {includedServers.length === 0 ? (
                      <span className="text-xs text-muted-foreground">No enabled servers assigned</span>
                    ) : (
                      includedServers.map((s) => (
                        <span
                          key={s.id}
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-foreground"
                        >
                          {s.slug}
                        </span>
                      ))
                    )}
                  </div>
                </div>

                <div className="mt-5 flex items-center justify-end gap-2 border-t border-border/70 pt-3">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setCodeModeProfile(p)}
                  >
                    Code Mode
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => { setEditingProfile(p); setProfileModalOpen(true); }}
                  >
                    Edit
                  </Button>
                  {!p.isDefault && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setConfirmDelete({ kind: "profile", id: p.id, name: p.name })}
                    >
                      Delete
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      ) : tab === "code-runs" ? (
        <CodeModeRunsPanel profiles={profiles} />
      ) : (
        <HarnessSnippets profiles={profiles} />
      )}

      {/* Modals */}
      <CodeModeModal
        key={`cm-${codeModeProfile?.id || "none"}`}
        isOpen={!!codeModeProfile}
        onClose={() => setCodeModeProfile(null)}
        profile={codeModeProfile}
        onSaved={() => loadAll({ silent: true })}
      />
      <ServerModal
        key={`srv-${editingServer?.id || "new"}-${serverModalOpen ? "1" : "0"}`}
        isOpen={serverModalOpen}
        onClose={() => setServerModalOpen(false)}
        server={editingServer}
        builtinAdapters={status?.builtinAdapters || []}
        onSaved={() => loadAll({ silent: true })}
      />

      <ImportJsonModal
        isOpen={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onImported={() => loadAll({ silent: true })}
      />

      <AiAddServerModal
        key={`ai-${aiModalOpen ? "1" : "0"}`}
        isOpen={aiModalOpen}
        onClose={() => setAiModalOpen(false)}
        onAdded={() => loadAll({ silent: true })}
        onEditDraft={(draft) => {
          setEditingServer(draft);
          setServerModalOpen(true);
        }}
      />

      <ServerDetailDrawer
        key={`detail-${detailTarget?.serverId || "none"}-${detailTarget?.tab || "overview"}`}
        isOpen={Boolean(detailServer)}
        onClose={() => setDetailTarget(null)}
        server={detailServer}
        initialTab={detailTarget?.tab || "overview"}
        profiles={profiles}
        calls24h={detailServer ? status?.calls24h?.[detailServer.slug] || 0 : 0}
        busyId={busyId}
        onAction={handleServerAction}
        onSyncOAuth={handleSyncSingleOAuth}
        onConnectOAuth={handleConnectOAuth}
        onDisconnectOAuth={handleDisconnectOAuth}
        onToggleEnabled={handleToggleServer}
        onEdit={(srv) => { setEditingServer(srv); setServerModalOpen(true); }}
        onDelete={(srv) => setConfirmDelete({ kind: "server", id: srv.id, name: srv.name })}
        onUpdated={() => loadAll({ silent: true })}
      />

      <ProfileModal
        key={`prof-${editingProfile?.id || "new"}-${profileModalOpen ? "1" : "0"}`}
        isOpen={profileModalOpen}
        onClose={() => setProfileModalOpen(false)}
        profile={editingProfile}
        servers={servers}
        onSaved={() => loadAll({ silent: true })}
      />

      <ConfirmModal
        isOpen={Boolean(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
        onConfirm={handleConfirmDelete}
        title={`Delete ${confirmDelete?.kind === "profile" ? "profile" : "MCP server"}`}
        message={`Delete "${confirmDelete?.name}"? Any running child process for this server will be stopped immediately.`}
        confirmText="Delete"
        loading={Boolean(busyId?.startsWith("delete:"))}
      />
    </div>
  );
}
