"use client";

import { useState } from "react";
import { Modal, Button, Input, Toggle } from "@/shared/components";

const TRANSPORTS = [
  { id: "stdio", label: "Local stdio" },
  { id: "http", label: "Streamable HTTP" },
  { id: "sse", label: "SSE (legacy)" },
  { id: "builtin", label: "Built-in" },
];

function slugify(val) {
  return String(val || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

export default function ServerModal({
  isOpen,
  onClose,
  server,
  builtinAdapters = [],
  onSaved,
}) {
  const isEdit = Boolean(server?.id);

  const [name, setName] = useState(() => server?.name || "");
  const [slug, setSlug] = useState(() => server?.slug || "");
  const [slugEdited, setSlugEdited] = useState(() => Boolean(server?.id));
  const [transport, setTransport] = useState(() => server?.transport || "stdio");
  const [enabled, setEnabled] = useState(() => (server ? server.enabled !== false : true));

  const [command, setCommand] = useState(() => (server ? server.config?.command || "" : "npx"));
  const [argsText, setArgsText] = useState(() =>
    server
      ? (Array.isArray(server.config?.args) ? server.config.args.join("\n") : "")
      : "-y\n@modelcontextprotocol/server-filesystem\n/tmp"
  );
  const [cwd, setCwd] = useState(() => server?.config?.cwd || "");

  const [url, setUrl] = useState(() => server?.config?.url || "");
  const [allowLocalNetwork, setAllowLocalNetwork] = useState(() => Boolean(server?.config?.allowLocalNetwork));
  const [directOAuth, setDirectOAuth] = useState(() => Boolean(server?.config?.directOAuth));

  const [builtinId, setBuiltinId] = useState(() => server?.config?.builtinId || builtinAdapters[0]?.id || "9router-memory");

  const [idleTimeoutSec, setIdleTimeoutSec] = useState(() => Number(server?.options?.idleTimeoutSec || 0));
  const [callTimeoutMs, setCallTimeoutMs] = useState(() => Number(server?.options?.callTimeoutMs || 60000));
  const [smartFilterOutput, setSmartFilterOutput] = useState(() => (server ? server.options?.smartFilterOutput !== false : true));
  const [delegatedAuth, setDelegatedAuth] = useState(() => Boolean(server?.options?.delegatedAuth?.enabled));
  const [delegatedHeader, setDelegatedHeader] = useState(() => server?.options?.delegatedAuth?.header || "Authorization");
  const [delegatedScheme, setDelegatedScheme] = useState(() => server?.options?.delegatedAuth?.scheme || "Bearer");
  const [connectNow, setConnectNow] = useState(() => !isEdit);

  const [secretRows, setSecretRows] = useState(() => {
    if (!server) return [];
    if (Array.isArray(server.draftSecrets)) return server.draftSecrets;
    const bucket = server.transport === "stdio" ? server.secretsMeta?.env : server.secretsMeta?.headers;
    return Object.entries(bucket || {}).map(([k, meta]) => ({
      key: k,
      value: "",
      isExisting: true,
      preview: meta?.preview || "••••",
      removed: false,
    }));
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleNameChange = (val) => {
    setName(val);
    if (!slugEdited) setSlug(slugify(val));
  };

  const addSecretRow = () => {
    setSecretRows((prev) => [...prev, { key: "", value: "", isExisting: false, preview: "", removed: false }]);
  };

  const updateSecretRow = (idx, patch) => {
    setSecretRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const removeSecretRow = (idx) => {
    setSecretRows((prev) => {
      const row = prev[idx];
      if (row?.isExisting) {
        return prev.map((r, i) => (i === idx ? { ...r, removed: !r.removed } : r));
      }
      return prev.filter((_, i) => i !== idx);
    });
  };

  const handleSubmit = async (e) => {
    e?.preventDefault();
    setSaving(true);
    setError("");

    try {
      let config = {};
      if (transport === "stdio") {
        const args = argsText
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l.length > 0);
        config = {
          command: command.trim(),
          args,
          ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
        };
      } else if (transport === "http" || transport === "sse") {
        config = {
          url: url.trim(),
          allowLocalNetwork,
          ...(directOAuth ? { directOAuth: true } : {}),
        };
      } else if (transport === "builtin") {
        config = { builtinId };
      }

      const secretBucket = transport === "stdio" ? "env" : "headers";
      const secretMap = {};
      let hasSecretChanges = false;
      for (const row of secretRows) {
        const k = row.key.trim();
        if (!k) continue;
        if (row.removed) {
          secretMap[k] = null;
          hasSecretChanges = true;
        } else if (row.value) {
          secretMap[k] = row.value;
          hasSecretChanges = true;
        }
      }

      const payload = {
        name: name.trim(),
        slug: slug.trim().toLowerCase(),
        transport,
        enabled,
        config,
        options: {
          idleTimeoutSec: Number(idleTimeoutSec) || 0,
          callTimeoutMs: Number(callTimeoutMs) || 60000,
          smartFilterOutput,
          delegatedAuth: {
            enabled: delegatedAuth,
            header: delegatedHeader.trim() || "Authorization",
            scheme: delegatedScheme.trim() || "Bearer",
          },
        },
        ...(hasSecretChanges ? { secrets: { [secretBucket]: secretMap } } : {}),
        ...(!isEdit ? { connectNow } : {}),
      };

      const endpoint = isEdit ? `/api/mcp-hub/servers/${server.id}` : "/api/mcp-hub/servers";
      const res = await fetch(endpoint, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save MCP server");

      onSaved?.(data);
      onClose?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const secretLabel = transport === "stdio" ? "Environment variables (AES-256-GCM encrypted)" : "HTTP headers (AES-256-GCM encrypted)";

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isEdit ? `Edit server: ${server.name}` : "Add MCP server"}
      size="lg"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button size="sm" onClick={handleSubmit} loading={saving}>
            {isEdit ? "Save changes" : "Add server"}
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3 py-2 text-xs text-red-700 dark:text-red-400">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-foreground">Display name</label>
            <Input
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="e.g. GitHub MCP"
              required
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-foreground">
              Slug <span className="font-normal text-muted-foreground">(prefix: <code className="text-foreground">{slug || "slug"}__</code>)</span>
            </label>
            <Input
              value={slug}
              onChange={(e) => { setSlug(slugify(e.target.value)); setSlugEdited(true); }}
              placeholder="e.g. github"
              required
            />
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-foreground">Transport</label>
          <div className="inline-flex flex-wrap rounded-lg border border-border bg-background p-0.5">
            {TRANSPORTS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTransport(t.id)}
                className={`h-7 rounded-md px-3 text-xs font-medium transition-colors ${
                  transport === t.id
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {transport === "stdio" && (
          <div className="space-y-3 rounded-lg border border-border bg-muted/25 p-3.5">
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Command</label>
              <Input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx, uvx, node, python3…" required />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Arguments (one per line)</label>
              <textarea
                value={argsText}
                onChange={(e) => setArgsText(e.target.value)}
                rows={3}
                placeholder={"-y\n@modelcontextprotocol/server-github"}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground focus:border-primary focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Working directory (optional)</label>
              <Input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="/path/to/workspace" />
            </div>
          </div>
        )}

        {(transport === "http" || transport === "sse") && (
          <div className="space-y-3 rounded-lg border border-border bg-muted/25 p-3.5">
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Endpoint URL</label>
              <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.context7.com/mcp" required />
            </div>
            <Toggle
              checked={directOAuth}
              onChange={setDirectOAuth}
              label="Direct OAuth (authenticate in each harness)"
              description="Skip proxying through 9Router Hub. Syncs this server URL straight into Claude Code, Codex, Hermes, AGY, CommandCode, Cursor, and Pi so each harness runs its native OAuth login."
              size="sm"
            />
            <Toggle
              checked={allowLocalNetwork}
              onChange={setAllowLocalNetwork}
              label="Allow localhost / private LAN IP"
              description="Keep off for public remote MCP servers (SSRF guard). Cloud metadata IPs are always blocked."
              size="sm"
            />
          </div>
        )}

        {transport === "builtin" && (
          <div className="rounded-lg border border-border bg-muted/25 p-3.5">
            <label className="mb-1 block text-xs font-medium text-foreground">Built-in adapter</label>
            <select
              value={builtinId}
              onChange={(e) => setBuiltinId(e.target.value)}
              className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs text-foreground focus:border-primary focus:outline-none"
            >
              {(builtinAdapters.length > 0 ? builtinAdapters : [{ id: "9router-memory", name: "9Router Memory" }]).map((a) => (
                <option key={a.id} value={a.id}>{a.name} ({a.id})</option>
              ))}
            </select>
          </div>
        )}

        {transport !== "builtin" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-foreground">{secretLabel}</label>
              <Button type="button" variant="ghost" size="xs" onClick={addSecretRow}>
                + Add {transport === "stdio" ? "variable" : "header"}
              </Button>
            </div>
            {secretRows.length === 0 ? (
              <p className="text-xs text-muted-foreground">No encrypted secrets configured.</p>
            ) : (
              <div className="space-y-2">
                {secretRows.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <Input
                      value={row.key}
                      disabled={row.isExisting}
                      onChange={(e) => updateSecretRow(idx, { key: e.target.value })}
                      placeholder={transport === "stdio" ? "GITHUB_TOKEN" : "Authorization"}
                      className="font-mono text-xs"
                    />
                    <Input
                      type="password"
                      value={row.value}
                      disabled={row.removed}
                      onChange={(e) => updateSecretRow(idx, { value: e.target.value })}
                      placeholder={row.isExisting ? `Saved (${row.preview}), leave blank to keep` : "Secret value"}
                      className="font-mono text-xs"
                    />
                    <Button
                      type="button"
                      variant={row.removed ? "secondary" : "ghost"}
                      size="xs"
                      onClick={() => removeSecretRow(idx)}
                    >
                      {row.removed ? "Undo" : "Remove"}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 border-t border-border pt-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-foreground">Idle auto-stop (seconds, 0 = stay alive)</label>
            <Input
              type="number"
              min={0}
              max={86400}
              value={idleTimeoutSec}
              onChange={(e) => setIdleTimeoutSec(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-foreground">Tool call timeout (ms)</label>
            <Input
              type="number"
              min={1000}
              max={300000}
              value={callTimeoutMs}
              onChange={(e) => setCallTimeoutMs(e.target.value)}
            />
          </div>
        </div>

        <div className="flex flex-col gap-2.5 pt-1">
          <Toggle
            checked={smartFilterOutput}
            onChange={setSmartFilterOutput}
            label="Smart output filter"
            description="Trim accessibility noise and truncate oversized tool responses (>50k chars)."
            size="sm"
          />
          <Toggle
            checked={delegatedAuth}
            onChange={setDelegatedAuth}
            label="Forward the client's delegated token"
            description="Only enable for servers that need a per-user token (Microsoft Teams, mailbox settings, Graph). Clients send x-9r-upstream-auth; the hub keeps it in memory and never stores it."
            size="sm"
          />
          {delegatedAuth && (
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">Upstream header</label>
                <Input value={delegatedHeader} onChange={(e) => setDelegatedHeader(e.target.value)} placeholder="Authorization" />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">Scheme</label>
                <Input value={delegatedScheme} onChange={(e) => setDelegatedScheme(e.target.value)} placeholder="Bearer" />
              </div>
            </div>
          )}
          <Toggle checked={enabled} onChange={setEnabled} label="Enabled" size="sm" />
          {!isEdit && (
            <Toggle
              checked={connectNow}
              onChange={setConnectNow}
              label="Connect and discover tools immediately"
              size="sm"
            />
          )}
        </div>
      </form>
    </Modal>
  );
}
