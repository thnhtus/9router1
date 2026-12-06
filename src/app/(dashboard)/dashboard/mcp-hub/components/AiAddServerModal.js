"use client";

import { useState, useEffect } from "react";
import { Modal, Button, Input, Toggle } from "@/shared/components";

const QUICK_EXAMPLES = [
  {
    label: "Playwright MCP",
    prompt: "Add Playwright MCP via npx (@playwright/mcp@latest) with 10 min idle auto-stop",
  },
  {
    label: "Filesystem",
    prompt: "Add official MCP filesystem server for /Users/thanhtu1/persona",
  },
  {
    label: "Sequential Thinking",
    prompt: "npx -y @modelcontextprotocol/server-sequential-thinking",
  },
  {
    label: "Exa Web Search",
    prompt: "Add Exa remote MCP server at https://mcp.exa.ai/mcp",
  },
];

export default function AiAddServerModal({ isOpen, onClose, onAdded, onEditDraft }) {
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState("auto");
  const [modelOptions, setModelOptions] = useState({ combos: [], models: [] });

  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Generated draft state
  const [usedModel, setUsedModel] = useState("");
  const [warnings, setWarnings] = useState([]);
  const [drafts, setDrafts] = useState([]); // [{ ...server, selected: true, secretsInput: { "env:KEY": "" } }]
  const [connectNow, setConnectNow] = useState(true);
  const [saveReport, setSaveReport] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    Promise.all([
      fetch("/api/combos", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      fetch("/api/v1/models", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    ]).then(([comboData, modelData]) => {
      if (!active) return;
      const combos = Array.isArray(comboData?.combos)
        ? comboData.combos.map((c) => c.name).filter(Boolean)
        : [];
      const comboSet = new Set(["auto", ...combos]);
      const models = Array.isArray(modelData?.data)
        ? modelData.data.map((m) => m.id).filter((id) => id && !comboSet.has(id)).slice(0, 60)
        : [];
      setModelOptions({ combos, models });
    });
    return () => { active = false; };
  }, [isOpen]);

  const handleGenerate = async (e) => {
    e?.preventDefault();
    if (!prompt.trim()) return;
    setGenerating(true);
    setError("");
    setSaveReport(null);
    try {
      const res = await fetch("/api/mcp-hub/ai-generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: prompt.trim(), model }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to generate MCP configuration");

      setUsedModel(data.model || model);
      setWarnings(Array.isArray(data.warnings) ? data.warnings : []);
      setDrafts(
        (data.servers || []).map((srv) => {
          const secretsInput = {};
          for (const sec of srv.requiredSecrets || []) {
            secretsInput[`${sec.bucket}:${sec.key}`] = sec.value || "";
          }
          return {
            ...srv,
            selected: true,
            secretsInput,
          };
        })
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setGenerating(false);
    }
  };

  const updateDraft = (idx, patch) => {
    setDrafts((prev) => prev.map((d, i) => (i === idx ? { ...d, ...patch } : d)));
  };

  const updateSecret = (idx, secretId, value) => {
    setDrafts((prev) =>
      prev.map((d, i) =>
        i === idx ? { ...d, secretsInput: { ...d.secretsInput, [secretId]: value } } : d
      )
    );
  };

  const buildPayloadFromDraft = (d) => {
    const secrets = { env: {}, headers: {} };
    for (const sec of d.requiredSecrets || []) {
      const val = String(d.secretsInput?.[`${sec.bucket}:${sec.key}`] || "").trim();
      if (val) {
        if (sec.bucket === "headers") secrets.headers[sec.key] = val;
        else secrets.env[sec.key] = val;
      }
    }
    const hasSecrets = Object.keys(secrets.env).length > 0 || Object.keys(secrets.headers).length > 0;
    const isDirectOAuth = Boolean(d.config?.directOAuth || d.config?.authMode === "direct_oauth");
    const isHubOAuth = !isDirectOAuth && Boolean(d.requiresOAuth || d.config?.authMode === "hub_oauth");
    return {
      slug: String(d.slug || "").trim().toLowerCase(),
      name: String(d.name || d.slug || "").trim(),
      transport: d.transport,
      enabled: true,
      config: isDirectOAuth
        ? { ...d.config, authMode: "direct_oauth", directOAuth: true }
        : isHubOAuth
          ? { ...d.config, authMode: "hub_oauth" }
          : d.config,
      options: d.options,
      ...(hasSecrets ? { secrets } : {}),
      connectNow: connectNow && !isDirectOAuth && !isHubOAuth,
    };
  };

  const handleOpenInFullEditor = (d) => {
    const draftSecrets = (d.requiredSecrets || []).map((sec) => ({
      key: sec.key,
      value: String(d.secretsInput?.[`${sec.bucket}:${sec.key}`] || ""),
      isExisting: false,
      preview: "",
      removed: false,
    }));
    const isDirectOAuth = Boolean(d.config?.directOAuth || d.config?.authMode === "direct_oauth");
    const isHubOAuth = !isDirectOAuth && Boolean(d.requiresOAuth || d.config?.authMode === "hub_oauth");
    onEditDraft?.({
      name: d.name,
      slug: d.slug,
      transport: d.transport,
      enabled: true,
      config: isDirectOAuth
        ? { ...d.config, authMode: "direct_oauth", directOAuth: true }
        : isHubOAuth
          ? { ...d.config, authMode: "hub_oauth" }
          : d.config,
      options: d.options,
      draftSecrets,
    });
    onClose?.();
  };

  const selectedCount = drafts.filter((d) => d.selected).length;

  const handleSaveSelected = async () => {
    const targets = drafts.filter((d) => d.selected);
    if (targets.length === 0) return;

    setSaving(true);
    setError("");
    const added = [];
    const failed = [];

    for (const d of targets) {
      try {
        const res = await fetch("/api/mcp-hub/servers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildPayloadFromDraft(d)),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Save failed");
        added.push({ name: d.name, slug: d.slug, startError: data.startError || null });
      } catch (err) {
        failed.push({ name: d.name, slug: d.slug, error: err.message });
      }
    }

    setSaving(false);
    setSaveReport({ added, failed });
    if (added.length > 0) {
      onAdded?.();
      if (failed.length === 0) {
        onClose?.();
      }
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Add MCP server with 9Router LLM"
      size="xl"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {drafts.length > 0
              ? "Review the exact command/URL before adding to Hub."
              : "Uses your local 9Router /v1/chat/completions endpoint."}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onClose} disabled={generating || saving}>
              Close
            </Button>
            {drafts.length > 0 ? (
              <Button
                size="sm"
                onClick={handleSaveSelected}
                loading={saving}
                disabled={selectedCount === 0}
              >
                Add {selectedCount} {selectedCount === 1 ? "server" : "servers"}
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={handleGenerate}
                loading={generating}
                disabled={!prompt.trim()}
              >
                Generate config
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Prompt + 9Router Model Selector */}
        <form onSubmit={handleGenerate} className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="mcp-ai-prompt" className="text-xs font-medium text-foreground">
              Describe an MCP server, or paste a GitHub README, CLI command, or JSON/TOML snippet
            </label>
            <div className="flex items-center gap-2">
              <label htmlFor="mcp-ai-model" className="text-xs text-muted-foreground">
                9Router model
              </label>
              <select
                id="mcp-ai-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="h-8 max-w-[220px] rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground focus:border-primary focus:outline-none"
              >
                <option value="auto">auto (9Router default)</option>
                {modelOptions.combos.length > 0 && (
                  <optgroup label="Combos">
                    {modelOptions.combos.map((c) => (
                      <option key={`combo-${c}`} value={c}>{c}</option>
                    ))}
                  </optgroup>
                )}
                {modelOptions.models.length > 0 && (
                  <optgroup label="Models">
                    {modelOptions.models.map((m) => (
                      <option key={`model-${m}`} value={m}>{m}</option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>
          </div>

          <textarea
            id="mcp-ai-prompt"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={4}
            placeholder="e.g. 'Thêm Playwright MCP qua npx' or paste README / claude mcp add / mcpServers JSON..."
            className="w-full rounded-lg border border-border bg-background p-3 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">Examples:</span>
              {QUICK_EXAMPLES.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  onClick={() => setPrompt(ex.prompt)}
                  className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  {ex.label}
                </button>
              ))}
            </div>
            {drafts.length > 0 && (
              <Button
                type="submit"
                size="xs"
                variant="outline"
                loading={generating}
                disabled={!prompt.trim()}
              >
                Regenerate
              </Button>
            )}
          </div>
        </form>

        {error && (
          <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3 py-2 text-xs text-red-700 dark:text-red-400">
            {error}
          </div>
        )}

        {warnings.length > 0 && (
          <div className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/[0.07] px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
            {warnings.map((w, i) => (
              <div key={i}>{w}</div>
            ))}
          </div>
        )}

        {saveReport && (
          <div className="space-y-1 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-xs">
            {saveReport.added.map((a, i) => (
              <div key={`ok-${i}`} className="text-emerald-700 dark:text-emerald-400">
                Added {a.name} ({a.slug}){a.startError ? ` (saved, connect note: ${a.startError})` : ""}
              </div>
            ))}
            {saveReport.failed.map((f, i) => (
              <div key={`err-${i}`} className="text-red-600 dark:text-red-400">
                Failed {f.name}: {f.error}
              </div>
            ))}
          </div>
        )}

        {/* Review generated drafts */}
        {drafts.length > 0 && (
          <div className="space-y-3 border-t border-border pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-medium text-foreground">
                Proposed configuration ({drafts.length})
                {usedModel && (
                  <span className="ml-2 font-normal text-muted-foreground">
                    via {usedModel}
                  </span>
                )}
              </div>
              <Toggle
                checked={connectNow}
                onChange={setConnectNow}
                label="Connect & discover tools on save"
                size="sm"
              />
            </div>

            <div className="space-y-3">
              {drafts.map((d, idx) => {
                const targetPreview = d.transport === "stdio"
                  ? `${d.config?.command || ""} ${(d.config?.args || []).join(" ")}`.trim()
                  : d.config?.url || "";

                return (
                  <div
                    key={`${d.slug}-${idx}`}
                    className={`space-y-3 rounded-lg border border-border bg-card p-3.5 ${!d.selected ? "opacity-55" : ""}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
                        <input
                          type="checkbox"
                          checked={d.selected}
                          onChange={(e) => updateDraft(idx, { selected: e.target.checked })}
                          className="size-4 rounded border-border accent-primary"
                        />
                        <span>Include</span>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
                          {d.transport}
                        </span>
                        {(d.requiresOAuth || d.config?.directOAuth) && (
                          <span className="text-[11px] font-normal text-primary">
                            Direct OAuth (syncs to harnesses)
                          </span>
                        )}
                      </label>
                      <button
                        type="button"
                        onClick={() => handleOpenInFullEditor(d)}
                        className="text-xs font-medium text-primary hover:underline"
                      >
                        Open in full editor
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] text-muted-foreground">Display name</label>
                        <Input
                          value={d.name}
                          onChange={(e) => updateDraft(idx, { name: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-muted-foreground">Slug (tool prefix)</label>
                        <Input
                          value={d.slug}
                          onChange={(e) => updateDraft(idx, { slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") })}
                        />
                      </div>
                    </div>

                    <div className="rounded-md border border-border bg-muted/35 px-3 py-2">
                      <div className="text-[11px] text-muted-foreground">
                        {d.transport === "stdio" ? "Command (shell disabled)" : "Endpoint URL"}
                      </div>
                      <code className="mt-0.5 block break-all font-mono text-xs text-foreground">
                        {targetPreview}
                      </code>
                      {d.config?.cwd && (
                        <div className="mt-1 text-[11px] text-muted-foreground">
                          cwd: <code>{d.config.cwd}</code>
                        </div>
                      )}
                    </div>

                    {d.notes && (
                      <p className="text-xs text-muted-foreground">{d.notes}</p>
                    )}

                    {Array.isArray(d.requiredSecrets) && d.requiredSecrets.length > 0 && (
                      <div className="space-y-2 border-t border-border/60 pt-2.5">
                        <div className="text-[11px] font-medium text-foreground">
                          Required {d.transport === "stdio" ? "environment variables" : "HTTP headers"} (stored AES-256-GCM encrypted)
                        </div>
                        {d.requiredSecrets.map((sec) => {
                          const secId = `${sec.bucket}:${sec.key}`;
                          return (
                            <div key={secId} className="grid grid-cols-1 gap-2 sm:grid-cols-[180px_1fr] sm:items-center">
                              <code className="truncate font-mono text-xs text-foreground">{sec.key}</code>
                              <Input
                                type="password"
                                value={d.secretsInput?.[secId] || ""}
                                onChange={(e) => updateSecret(idx, secId, e.target.value)}
                                placeholder={sec.hint || `Enter ${sec.key}`}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
