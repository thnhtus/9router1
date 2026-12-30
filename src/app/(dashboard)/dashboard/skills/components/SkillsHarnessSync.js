"use client";

import { useState, useEffect, useCallback } from "react";
import { Button, Badge, Card, Input, Select, Toggle } from "@/shared/components";
import SkillPickStats from "../../cli-tools/components/SkillPickStats";

export default function SkillsHarnessSync({
  profiles = [],
  mcpAdapter = { installed: false, enabled: false },
  researchMcp = { installed: false, enabled: false },
  onChanged,
}) {
  const [harnesses, setHarnesses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [globalProfile, setGlobalProfile] = useState("default");
  const [harnessProfiles, setHarnessProfiles] = useState({});
  const [replaceConflicts, setReplaceConflicts] = useState(false);
  const [busyKey, setBusyKey] = useState(null);
  const [banner, setBanner] = useState(null);

  // Proxy auto-inject settings
  const [skillCfg, setSkillCfg] = useState({
    skillAutoInject: false,
    skillAutoInjectProfile: "default",
    skillPickMode: "llm",
    skillMaxSkills: 2,
    skillMaxChars: 8000,
    skillMinConfidence: 0.3,
  });

  // MCP Adapter toggle state
  const [mcpBusy, setMcpBusy] = useState(false);
  const [researchBusy, setResearchBusy] = useState(false);

  const loadHarnesses = useCallback(async () => {
    try {
      const res = await fetch("/api/skills-hub/harnesses", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to inspect harnesses");
      setHarnesses(Array.isArray(data.harnesses) ? data.harnesses : []);
    } catch (err) {
      setBanner({ ok: false, text: err.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // async loader: setState runs after the await, not synchronously
    loadHarnesses(); // eslint-disable-line react-hooks/set-state-in-effect
    fetch("/api/settings", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        setSkillCfg((prev) => ({
          skillAutoInject: Boolean(d?.skillAutoInject),
          skillAutoInjectProfile: d?.skillAutoInjectProfile || "default",
          skillPickMode: d?.skillPickMode || prev.skillPickMode,
          skillMaxSkills: d?.skillMaxSkills ?? prev.skillMaxSkills,
          skillMaxChars: d?.skillMaxChars ?? prev.skillMaxChars,
          skillMinConfidence: d?.skillMinConfidence ?? prev.skillMinConfidence,
        }));
      })
      .catch(() => {});
  }, [loadHarnesses]);

  const handleSync = async ({ harnessIds = null, profileSlug = globalProfile, action = "sync", key = "all" }) => {
    setBusyKey(key);
    setBanner(null);
    try {
      const res = await fetch("/api/skills-hub/harnesses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          harnessIds,
          profileSlug,
          replaceConflicts,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Harness sync failed");
      if (Array.isArray(data.harnesses)) setHarnesses(data.harnesses);

      const results = data.results || [];
      const failed = results.filter((r) => !r.ok);
      const conflicts = results.flatMap((r) => (r.conflicts || []).map((c) => `${r.name}:${c.slug}`));
      if (failed.length > 0) {
        setBanner({ ok: false, text: `Failed: ${failed.map((f) => `${f.name} (${f.error})`).join(", ")}` });
      } else if (action === "unsync") {
        setBanner({ ok: true, text: `Unsynced Hub symlinks from ${results.map((r) => r.name).join(", ")}.` });
      } else {
        const conflictNote = conflicts.length
          ? ` Skipped ${conflicts.length} unmanaged conflict(s): ${conflicts.slice(0, 4).join(", ")}${conflicts.length > 4 ? "…" : ""}. Import them or enable "Replace unmanaged conflicts".`
          : "";
        setBanner({
          ok: true,
          text: `Synced ${results.map((r) => r.name).join(", ")} using profile "${profileSlug}".${conflictNote}`,
        });
      }
      onChanged?.();
    } catch (err) {
      setBanner({ ok: false, text: err.message });
    } finally {
      setBusyKey(null);
    }
  };

  const saveSkillField = (key, value, [min, max] = []) => {
    let v = value;
    if (min != null) v = Math.min(max, Math.max(min, Number(value) || min));
    setSkillCfg((c) => ({ ...c, [key]: v }));
    fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [key]: v }),
    }).catch(() => {});
  };

  const toggleBuiltinAdapter = async ({
    endpoint,
    setBusy,
    label,
    enabledMessage,
    disabledMessage,
    nextEnabled,
  }) => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Failed to toggle ${label} MCP adapter`);
      setBanner({
        ok: true,
        text: data.enabled ? enabledMessage : disabledMessage,
      });
      onChanged?.();
    } catch (err) {
      setBanner({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const toggleMcpAdapter = (nextEnabled) =>
    toggleBuiltinAdapter({
      endpoint: "/api/skills-hub/mcp-adapter",
      setBusy: setMcpBusy,
      label: "9router-skills",
      enabledMessage:
        "Enabled 9router-skills MCP adapter in MCP Hub (tools: list_skills, search_skills, read_skill).",
      disabledMessage: "Disabled 9router-skills MCP adapter.",
      nextEnabled,
    });

  const toggleResearchAdapter = (nextEnabled) =>
    toggleBuiltinAdapter({
      endpoint: "/api/mcp-hub/research-adapter",
      setBusy: setResearchBusy,
      label: "9router-research",
      enabledMessage:
        "Enabled 9router-research MCP adapter in MCP Hub (8 academic databases, Hugging Face, alphaXiv + fallback).",
      disabledMessage: "Disabled 9router-research MCP adapter.",
      nextEnabled,
    });

  const profileOptions = profiles.length
    ? profiles.map((p) => ({ value: p.slug, label: `${p.name} (${p.skillCount ?? "?"})` }))
    : [{ value: "default", label: "Default (All Enabled)" }];

  return (
    <div className="space-y-6">
      {banner && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs ${
            banner.ok
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
              : "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400"
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* 1. Local Harnesses Symlink Sync */}
      <Card
        padding="none"
        title="1. Local Harness Symlink Sync"
        subtitle="Manifest-tracked folder symlinks so SKILL.md and bundled scripts/references work natively in each CLI."
        icon="folder_copy"
        className="[&>div:first-child]:px-5 [&>div:first-child]:pt-5 [&>div:first-child]:pb-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3 bg-muted/20">
          <div className="flex flex-wrap items-center gap-3">
            <div className="w-56">
              <Select
                value={globalProfile}
                onChange={(e) => setGlobalProfile(e.target.value)}
                options={profileOptions}
              />
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={replaceConflicts}
                onChange={(e) => setReplaceConflicts(e.target.checked)}
                className="rounded border-border"
              />
              Replace unmanaged conflicts (backs up to <code>.bak-skills-hub/</code>)
            </label>
          </div>
          <Button
            size="sm"
            icon="sync"
            loading={busyKey === "all"}
            onClick={() => handleSync({ harnessIds: null, profileSlug: globalProfile, action: "sync", key: "all" })}
          >
            Sync All Installed
          </Button>
        </div>

        {loading ? (
          <div className="p-6 text-xs text-muted-foreground text-center">Inspecting local harnesses…</div>
        ) : (
          <div className="divide-y divide-border border-t border-border">
            {harnesses.map((h) => {
              const rowProfile = harnessProfiles[h.id] || h.profileSlug || globalProfile;
              return (
                <div key={h.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`size-2 rounded-full ${h.installed ? (h.synced ? "bg-emerald-500" : "bg-amber-500") : "bg-muted-foreground/30"}`} />
                      <span className="font-medium text-sm text-foreground">{h.name}</span>
                      <code className="text-[11px] text-muted-foreground">{h.displayPath}</code>
                      {h.installed ? (
                        <Badge variant={h.synced ? "success" : "default"} size="sm">
                          {h.synced ? `Synced (${h.profileSlug || "default"})` : "Detected"}
                        </Badge>
                      ) : (
                        <Badge size="sm">Not detected</Badge>
                      )}
                      {h.isCanonicalStore && (
                        <Badge variant="success" size="sm" title="This IS the canonical store — every harness links back here.">
                          Canonical store
                        </Badge>
                      )}
                      {h.isSharedRoot && !h.isCanonicalStore && (
                        <Badge variant="warning" size="sm" title="Other harnesses may also read this folder natively.">
                          Shared root
                        </Badge>
                      )}
                      {h.brokenLinks?.length > 0 && (
                        <Badge variant="error" size="sm">
                          {h.brokenLinks.length} broken link(s)
                        </Badge>
                      )}
                    </div>
                    <div className="text-[11px] text-muted-foreground flex items-center gap-3 flex-wrap">
                      <span>Hub symlinks: <strong className="text-foreground tabular-nums">{h.managedCount}</strong></span>
                      <span>Local unmanaged: <strong className="text-foreground tabular-nums">{h.unmanagedCount}</strong></span>
                      {h.isCanonicalStore ? (
                        <span>Canonical store: skills live here, other harnesses symlink into it.</span>
                      ) : h.isSharedRoot ? (
                        <span>Shared root — also scanned natively by other harnesses.</span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <div className="w-40">
                      <Select
                        value={rowProfile}
                        onChange={(e) => setHarnessProfiles((p) => ({ ...p, [h.id]: e.target.value }))}
                        options={profileOptions}
                      />
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      loading={busyKey === h.id}
                      onClick={() => handleSync({ harnessIds: [h.id], profileSlug: rowProfile, action: "sync", key: h.id })}
                    >
                      Sync
                    </Button>
                    {h.synced && (
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={busyKey === `unsync:${h.id}`}
                        onClick={() => handleSync({ harnessIds: [h.id], action: "unsync", key: `unsync:${h.id}` })}
                      >
                        Unsync
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* 2. Built-in MCP Adapter (9router-skills) */}
      <Card
        padding="md"
        title="2. On-Demand MCP Adapter (9router-skills)"
        subtitle="Expose list_skills, search_skills, and read_skill via 9Router MCP Hub so harnesses load skills on-demand without prompt bloat."
        icon="cable"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Badge variant={mcpAdapter.enabled ? "success" : "default"} size="sm">
                {mcpAdapter.enabled ? "Enabled in MCP Hub" : mcpAdapter.installed ? "Disabled in MCP Hub" : "Not enabled"}
              </Badge>
              <a href="/dashboard/mcp-hub" className="text-primary hover:underline">
                Manage in MCP Hub →
              </a>
            </div>
            <p className="text-muted-foreground">
              Tools: <code>list_skills</code>, <code>search_skills</code>, <code>read_skill</code> (filtered by Skills Hub profiles).
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">{mcpAdapter.enabled ? "On" : "Off"}</span>
            <Toggle
              checked={Boolean(mcpAdapter.enabled)}
              disabled={mcpBusy}
              onChange={(v) => toggleMcpAdapter(v)}
              aria-label="Enable 9router-skills MCP adapter"
            />
          </div>
        </div>
      </Card>

      {/* 2b. Built-in Research Adapter (9router-research) */}
      <Card
        padding="md"
        title="2b. Scientific Research MCP Adapter (9router-research)"
        subtitle="Opt-in Feynman research tools (arXiv, OpenAlex, Semantic Scholar, PubMed, Europe PMC, bioRxiv/medRxiv, Crossref, Hugging Face, alphaXiv)."
        icon="science"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Badge variant={researchMcp.enabled ? "success" : "default"} size="sm">
                {researchMcp.enabled
                  ? "Enabled in MCP Hub"
                  : researchMcp.installed
                    ? "Disabled in MCP Hub"
                    : "Not enabled"}
              </Badge>
              <a href="/dashboard/mcp-hub" className="text-primary hover:underline">
                Configure optional API keys →
              </a>
            </div>
            <p className="text-muted-foreground">
              Tools: <code>science_database_search</code>, <code>hf_search</code>, <code>hf_dataset_info</code>,{" "}
              <code>hf_repo_read_file</code>, <code>alpha_*</code>.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">{researchMcp.enabled ? "On" : "Off"}</span>
            <Toggle
              checked={Boolean(researchMcp.enabled)}
              disabled={researchBusy}
              onChange={(v) => toggleResearchAdapter(v)}
              aria-label="Enable 9router-research MCP adapter"
            />
          </div>
        </div>
      </Card>

      {/* 3. Proxy Auto-Inject + Stats */}
      <Card
        padding="md"
        title="3. Proxy Auto-Inject"
        subtitle="Automatically injects matching Skills Hub skills into /v1/chat/completions requests when the client sends no <available_skills>."
        icon="auto_awesome"
      >
        <div className="flex flex-col gap-4 text-sm">
          <div className="flex items-center justify-between gap-4">
            <span className="font-medium">Enabled</span>
            <Toggle
              checked={skillCfg.skillAutoInject}
              onChange={(v) => saveSkillField("skillAutoInject", v)}
              aria-label="Enable proxy skill auto-inject"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <Select
              label="Skill Profile"
              value={skillCfg.skillAutoInjectProfile}
              onChange={(e) => saveSkillField("skillAutoInjectProfile", e.target.value)}
              options={profileOptions}
            />
            <Select
              label="Picker Mode"
              value={skillCfg.skillPickMode}
              onChange={(e) => saveSkillField("skillPickMode", e.target.value)}
              options={[
                { value: "llm", label: "LLM (auto)" },
                { value: "embedding", label: "Embedding" },
              ]}
            />
            <Input
              label="Max Skills"
              type="number"
              min={1}
              max={10}
              value={skillCfg.skillMaxSkills}
              onChange={(e) => setSkillCfg((c) => ({ ...c, skillMaxSkills: e.target.value }))}
              onBlur={(e) => saveSkillField("skillMaxSkills", e.target.value, [1, 10])}
            />
            <Input
              label="Max Chars"
              type="number"
              min={500}
              max={50000}
              value={skillCfg.skillMaxChars}
              onChange={(e) => setSkillCfg((c) => ({ ...c, skillMaxChars: e.target.value }))}
              onBlur={(e) => saveSkillField("skillMaxChars", e.target.value, [500, 50000])}
            />
            {skillCfg.skillPickMode === "embedding" && (
              <Input
                label="Min Similarity"
                type="number"
                step={0.05}
                min={0}
                max={1}
                value={skillCfg.skillMinConfidence}
                onChange={(e) => setSkillCfg((c) => ({ ...c, skillMinConfidence: e.target.value }))}
                onBlur={(e) => saveSkillField("skillMinConfidence", e.target.value, [0, 1])}
              />
            )}
          </div>
        </div>
      </Card>

      <SkillPickStats />
    </div>
  );
}
