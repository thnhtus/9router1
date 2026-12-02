"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import { Button, Toggle } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";

export default function HarnessSnippets({ profiles = [] }) {
  const [selectedSlug, setSelectedSlug] = useState("default");
  const { copied, copy } = useCopyToClipboard(1800);
  const [copiedId, setCopiedId] = useState(null);

  // Live harness sync state
  const [harnesses, setHarnesses] = useState([]);
  const [directOAuthServers, setDirectOAuthServers] = useState([]);
  const [includeDirectOAuth, setIncludeDirectOAuth] = useState(true);
  const [loadingHarnesses, setLoadingHarnesses] = useState(true);
  const [harnessProfiles, setHarnessProfiles] = useState({}); // harnessId -> profileSlug override
  const [syncingKey, setSyncingKey] = useState(null); // "all" | harnessId | `unsync:${id}`
  const [syncBanner, setSyncBanner] = useState(null); // { ok, text }

  // Live handshake probe state
  const [testing, setTesting] = useState(false);
  const [probe, setProbe] = useState(null);

  const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:20128";
  const endpointUrl = selectedSlug === "default" ? `${origin}/mcp` : `${origin}/mcp/${selectedSlug}`;

  const fetchHarnesses = useCallback(async () => {
    const res = await fetch("/api/mcp-hub/harnesses", { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed to inspect local harnesses");
    return {
      harnesses: Array.isArray(data.harnesses) ? data.harnesses : [],
      directOAuthServers: Array.isArray(data.directOAuthServers) ? data.directOAuthServers : [],
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetchHarnesses()
      .then((res) => {
        if (!active) return;
        setHarnesses(res.harnesses);
        setDirectOAuthServers(res.directOAuthServers);
        setLoadingHarnesses(false);
      })
      .catch((err) => {
        if (!active) return;
        setSyncBanner({ ok: false, text: err.message });
        setLoadingHarnesses(false);
      });
    return () => { active = false; };
  }, [fetchHarnesses]);

  const installedHarnesses = useMemo(() => harnesses.filter((h) => h.installed), [harnesses]);
  const syncedCount = useMemo(() => installedHarnesses.filter((h) => h.synced).length, [installedHarnesses]);

  const handleSync = async ({ harnessIds = null, profileSlug = selectedSlug, action = "sync", key = "all" }) => {
    setSyncingKey(key);
    setSyncBanner(null);
    try {
      const res = await fetch("/api/mcp-hub/harnesses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, harnessIds, profileSlug, includeDirectOAuth }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Sync failed");
      if (Array.isArray(data.harnesses)) setHarnesses(data.harnesses);
      if (Array.isArray(data.directOAuthServers)) setDirectOAuthServers(data.directOAuthServers);

      const okList = (data.results || []).filter((r) => r.ok);
      const failList = (data.results || []).filter((r) => !r.ok);
      const totalOAuthAdded = okList.reduce((acc, r) => acc + (r.oauthAdded || 0), 0);
      if (failList.length > 0) {
        setSyncBanner({
          ok: false,
          text: `Synced ${okList.length}, failed ${failList.length}: ${failList.map((f) => `${f.name} (${f.error})`).join(", ")}`,
        });
      } else if (action === "unsync") {
        setSyncBanner({
          ok: true,
          text: `Removed 9router-hub from ${okList.map((r) => r.name).join(", ")}.`,
        });
      } else {
        const pathLabel = profileSlug === "default" ? "/mcp" : `/mcp/${profileSlug}`;
        const oauthNote = includeDirectOAuth && totalOAuthAdded > 0
          ? ` (+${totalOAuthAdded} direct OAuth entries added for native harness login)`
          : "";
        setSyncBanner({
          ok: true,
          text: `Synced ${okList.map((r) => r.name).join(", ")} to ${pathLabel}${oauthNote}. Reconnect or open a new harness session to reload.`,
        });
      }
    } catch (err) {
      setSyncBanner({ ok: false, text: err.message });
    } finally {
      setSyncingKey(null);
    }
  };

  const snippets = useMemo(() => [
    {
      id: "claude-code",
      title: "Claude Code",
      subtitle: "CLI command or ~/.claude.json",
      tag: "Streamable HTTP",
      code: `claude mcp add --transport http 9router-hub ${endpointUrl}`,
    },
    {
      id: "antigravity",
      title: "Antigravity / Gemini",
      subtitle: "~/.gemini/config/mcp_config.json",
      tag: "serverUrl",
      code: JSON.stringify(
        {
          mcpServers: {
            "9router-hub": {
              serverUrl: endpointUrl,
            },
          },
        },
        null,
        2
      ),
    },
    {
      id: "cursor-pi",
      title: "Cursor / pi",
      subtitle: "~/.cursor/mcp.json or ~/.pi/agent/mcp-adapter.json",
      tag: "Streamable HTTP",
      code: JSON.stringify(
        {
          mcpServers: {
            "9router-hub": {
              url: endpointUrl,
            },
          },
        },
        null,
        2
      ),
    },
    {
      id: "codex",
      title: "Codex CLI",
      subtitle: "~/.codex/config.toml",
      tag: "TOML",
      code: `[mcp_servers.9router-hub]\nurl = "${endpointUrl}"`,
    },
    {
      id: "hermes",
      title: "Hermes",
      subtitle: "~/.hermes/config.yaml (under mcp_servers:)",
      tag: "YAML",
      code: `mcp_servers:\n  9router-hub:\n    url: ${endpointUrl}\n    transport: http\n    enabled: true`,
    },
    {
      id: "commandcode",
      title: "CommandCode",
      subtitle: "~/.commandcode/mcp.json",
      tag: "Streamable HTTP",
      code: JSON.stringify(
        {
          mcpServers: {
            "9router-hub": {
              transport: "http",
              enabled: true,
              url: endpointUrl,
            },
          },
        },
        null,
        2
      ),
    },
    {
      id: "stdio-shim",
      title: "Legacy stdio-only harness",
      subtitle: "Zero-dependency stdio-to-HTTP wrapper",
      tag: "stdio shim",
      code: JSON.stringify(
        {
          mcpServers: {
            "9router-hub": {
              command: "node",
              args: [
                "/path/to/9router1/cli/scripts/mcp-hub-stdio.mjs",
                "--url",
                endpointUrl,
              ],
            },
          },
        },
        null,
        2
      ),
    },
  ], [endpointUrl]);

  const handleCopy = (id, text) => {
    setCopiedId(id);
    copy(text);
  };

  const handleTestEndpoint = async () => {
    setTesting(true);
    setProbe(null);
    const started = performance.now();
    let sid = null;
    try {
      const initRes = await fetch(endpointUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "9router-dashboard-test", version: "1.0" },
          },
        }),
      });
      if (!initRes.ok) throw new Error(`HTTP ${initRes.status}`);
      sid = initRes.headers.get("mcp-session-id");
      const initJson = await initRes.json();

      const listRes = await fetch(endpointUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(sid ? { "Mcp-Session-Id": sid } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      if (!listRes.ok) throw new Error(`tools/list HTTP ${listRes.status}`);
      const listJson = await listRes.json();
      const ms = Math.round(performance.now() - started);
      const tools = listJson?.result?.tools || [];
      setProbe({
        ok: true,
        ms,
        toolCount: tools.length,
        serverName: initJson?.result?.serverInfo?.name || "9router-mcp-hub",
      });
    } catch (err) {
      setProbe({ ok: false, error: err.message });
    } finally {
      if (sid) {
        fetch(endpointUrl, { method: "DELETE", headers: { "Mcp-Session-Id": sid } }).catch(() => {});
      }
      setTesting(false);
    }
  };

  const profileList = profiles.length > 0 ? profiles : [{ slug: "default", name: "Default (All Enabled)" }];

  return (
    <div className="space-y-5">
      {/* 1. One-click Sync to Available Local Harnesses */}
      <section className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex flex-col gap-3 border-b border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-[15px] font-semibold text-foreground">Sync to available harnesses</h3>
            <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
              {loadingHarnesses
                ? "Detecting installed AI harnesses on this machine…"
                : `${installedHarnesses.length} installed harnesses detected, ${syncedCount} synced to 9Router MCP Hub. Existing MCP entries are preserved with automatic backups.`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {directOAuthServers.length > 0 && (
              <Toggle
                checked={includeDirectOAuth}
                onChange={setIncludeDirectOAuth}
                label={`Push ${directOAuthServers.length} Direct OAuth MCPs`}
                size="sm"
              />
            )}
            <select
              aria-label="Target MCP profile for sync all"
              value={selectedSlug}
              onChange={(e) => { setSelectedSlug(e.target.value); setProbe(null); }}
              className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground focus:border-primary focus:outline-none"
            >
              {profileList.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name} ({p.slug === "default" ? "/mcp" : `/mcp/${p.slug}`})
                </option>
              ))}
            </select>
            <Button
              size="sm"
              icon="sync"
              loading={syncingKey === "all"}
              disabled={loadingHarnesses || installedHarnesses.length === 0}
              onClick={() => handleSync({ profileSlug: selectedSlug, key: "all" })}
            >
              Sync all available
            </Button>
          </div>
        </div>

        {syncBanner && (
          <div
            className={`flex items-center gap-2 border-b border-border px-5 py-2.5 text-xs ${
              syncBanner.ok
                ? "bg-emerald-500/[0.06] text-emerald-700 dark:text-emerald-400"
                : "bg-red-500/[0.06] text-red-700 dark:text-red-400"
            }`}
          >
            <span className="material-symbols-outlined text-[15px]! leading-none">
              {syncBanner.ok ? "check_circle" : "error"}
            </span>
            <span>{syncBanner.text}</span>
          </div>
        )}

        {loadingHarnesses ? (
          <div className="divide-y divide-border">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center justify-between px-5 py-3.5">
                <div className="space-y-1.5">
                  <div className="h-3.5 w-36 rounded bg-muted" />
                  <div className="h-3 w-52 rounded bg-muted/70" />
                </div>
                <div className="h-7 w-24 rounded bg-muted" />
              </div>
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-border text-xs font-normal text-muted-foreground">
                  <th className="py-2.5 pl-5 pr-3 font-normal">Harness</th>
                  <th className="px-3 py-2.5 font-normal">Status</th>
                  <th className="px-3 py-2.5 font-normal">Target profile</th>
                  <th className="py-2.5 pl-3 pr-5 text-right font-normal">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {harnesses.map((h) => {
                  const rowProfile = harnessProfiles[h.id] ?? h.currentProfile ?? selectedSlug;
                  const targetPath = rowProfile === "default" ? "/mcp" : `/mcp/${rowProfile}`;
                  const needsUpdate = h.synced && h.currentProfile && h.currentProfile !== rowProfile;

                  return (
                    <tr key={h.id} className={!h.installed ? "opacity-55" : "hover:bg-muted/30"}>
                      <td className="py-3 pl-5 pr-3 align-middle">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-foreground">{h.name}</span>
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            {h.format}
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          <code className="text-[11px]">{h.displayPath}</code>
                          {h.installed && (
                            <span className="ml-2 tabular-nums">
                              · {h.otherServerCount} other {h.otherServerCount === 1 ? "MCP" : "MCPs"}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="whitespace-nowrap px-3 py-3 align-middle">
                        {!h.installed ? (
                          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                            <span className="size-1.5 rounded-full bg-muted-foreground/35" />
                            Not installed
                          </span>
                        ) : h.synced ? (
                          <div>
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                              <span className="size-1.5 rounded-full bg-emerald-500" />
                              Synced
                            </span>
                            <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                              <code>{h.currentProfile === "default" ? "/mcp" : `/mcp/${h.currentProfile || ""}`}</code>
                              {h.oauthTotalCount > 0 && (
                                <span className="ml-1.5">
                                  · OAuth {h.oauthSyncedCount}/{h.oauthTotalCount}
                                </span>
                              )}
                            </div>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                            <span className="size-1.5 rounded-full bg-muted-foreground/60" />
                            Not synced
                          </span>
                        )}
                      </td>

                      <td className="whitespace-nowrap px-3 py-3 align-middle">
                        <select
                          aria-label={`Profile for ${h.name}`}
                          value={rowProfile}
                          disabled={!h.installed}
                          onChange={(e) => setHarnessProfiles((prev) => ({ ...prev, [h.id]: e.target.value }))}
                          className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none disabled:opacity-50"
                        >
                          {profileList.map((p) => (
                            <option key={p.slug} value={p.slug}>
                              {p.slug === "default" ? "/mcp (default)" : `/mcp/${p.slug}`}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="whitespace-nowrap py-3 pl-3 pr-5 text-right align-middle">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <Button
                            size="xs"
                            variant={h.synced && !needsUpdate ? "ghost" : "outline"}
                            disabled={!h.installed}
                            loading={syncingKey === h.id}
                            title={`Write 9router-hub (${targetPath}) into ${h.displayPath}`}
                            onClick={() => handleSync({ harnessIds: [h.id], profileSlug: rowProfile, key: h.id })}
                          >
                            {h.synced ? (needsUpdate ? "Update" : "Re-sync") : "Sync"}
                          </Button>
                          {h.synced && (
                            <Button
                              size="xs"
                              variant="ghost"
                              loading={syncingKey === `unsync:${h.id}`}
                              onClick={() => handleSync({
                                harnessIds: [h.id],
                                action: "unsync",
                                key: `unsync:${h.id}`,
                              })}
                              className="text-muted-foreground hover:text-red-600 dark:hover:text-red-400"
                            >
                              Remove
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2. Profile Endpoint + Live Handshake Test */}
      <div className="rounded-xl border border-border bg-card p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-[15px] font-semibold text-foreground">Manual endpoint &amp; handshake test</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Copy a raw snippet for another harness or verify live JSON-RPC discovery against the selected profile.
            </p>
          </div>
        </div>

        <div className="mt-3.5 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-1 items-center justify-between overflow-hidden rounded-lg border border-border bg-background">
            <code className="truncate px-3 py-2 font-mono text-xs text-foreground">{endpointUrl}</code>
            <button
              type="button"
              onClick={() => handleCopy("url", endpointUrl)}
              className="h-9 shrink-0 border-l border-border px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
            >
              {copied && copiedId === "url" ? "Copied" : "Copy URL"}
            </button>
          </div>
          <Button
            size="sm"
            variant="outline"
            loading={testing}
            onClick={handleTestEndpoint}
            className="h-9 shrink-0"
          >
            Test handshake
          </Button>
        </div>

        {probe && (
          <div
            className={`mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
              probe.ok
                ? "border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-700 dark:text-emerald-400"
                : "border-red-500/25 bg-red-500/[0.06] text-red-700 dark:text-red-400"
            }`}
          >
            <span className="material-symbols-outlined text-[15px]! leading-none">
              {probe.ok ? "check_circle" : "error"}
            </span>
            {probe.ok ? (
              <span className="tabular-nums">
                Connected to <strong>{probe.serverName}</strong>: {probe.toolCount} tools discovered in {probe.ms} ms
              </span>
            ) : (
              <span>Handshake failed: {probe.error}</span>
            )}
          </div>
        )}
      </div>

      {/* 3. Balanced 2-column grid of manual snippets */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {snippets.map((s) => (
          <div
            key={s.id}
            className={`flex flex-col rounded-xl border border-border bg-card p-5 ${
              s.id === "stdio-shim" ? "lg:col-span-2" : ""
            }`}
          >
            <div className="mb-3 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-foreground">{s.title}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {s.tag}
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">{s.subtitle}</div>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(s.id, s.code)}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
              >
                <span className="material-symbols-outlined text-[14px]! leading-none">
                  {copied && copiedId === s.id ? "check" : "content_copy"}
                </span>
                {copied && copiedId === s.id ? "Copied" : "Copy"}
              </button>
            </div>
            <pre className="flex-1 overflow-x-auto rounded-lg border border-border bg-background p-3.5 font-mono text-xs leading-relaxed text-foreground">
              {s.code}
            </pre>
          </div>
        ))}
      </div>
    </div>
  );
}
