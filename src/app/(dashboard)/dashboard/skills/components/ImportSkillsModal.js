"use client";

import { useState, useEffect } from "react";
import { Modal, Button, Input, Select, Badge } from "@/shared/components";
import { SKILLS, FEYNMAN_RESEARCH_SKILLS } from "@/shared/constants/skills";

export default function ImportSkillsModal({ isOpen, onClose, existingSlugs = [], onImported }) {
  const [tab, setTab] = useState("local"); // local | url | builtin
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Local scan state
  const [scanning, setScanning] = useState(false);
  const [scanData, setScanData] = useState(null);
  const [selectedKeys, setSelectedKeys] = useState(() => new Set());
  const [conflictPolicy, setConflictPolicy] = useState("keep-best");
  const [importingLocal, setImportingLocal] = useState(false);

  // URL / GitHub state
  const [urlInput, setUrlInput] = useState("");
  const [slugOverride, setSlugOverride] = useState("");
  const [overwriteUrl, setOverwriteUrl] = useState(false);
  const [importingUrl, setImportingUrl] = useState(false);

  // Built-in state
  const [builtinPack, setBuiltinPack] = useState("core"); // core | feynman-research
  const [builtinIds, setBuiltinIds] = useState(() => new Set(SKILLS.map((s) => s.id)));
  const [overwriteBuiltin, setOverwriteBuiltin] = useState(false);
  const [importingBuiltin, setImportingBuiltin] = useState(false);

  const activePackSkills = builtinPack === "feynman-research" ? FEYNMAN_RESEARCH_SKILLS : SKILLS;

  const selectBuiltinPack = (packId) => {
    setBuiltinPack(packId);
    const list = packId === "feynman-research" ? FEYNMAN_RESEARCH_SKILLS : SKILLS;
    setBuiltinIds(new Set(list.map((s) => s.id)));
  };

  const existingSet = new Set(existingSlugs);

  const runScan = async () => {
    setScanning(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/skills-hub/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "scan-local" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Scan failed");
      setScanData(data.result);
      const items = data.result?.items || [];
      setSelectedKeys(new Set(items.filter((i) => !i.inHub).map((i) => i.key)));
    } catch (err) {
      setError(err.message);
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setError("");
    setNotice("");
    if (tab === "local" && !scanData) {
      runScan();
    }
  }, [isOpen, tab]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleImportLocal = async () => {
    if (selectedKeys.size === 0) return;
    setImportingLocal(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/skills-hub/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "import-local",
          conflictPolicy,
          items: [...selectedKeys],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Import failed");
      const r = data.result || {};
      setNotice(`Imported ${r.imported?.length || 0}, skipped ${r.skipped?.length || 0}, errors ${r.errors?.length || 0}.`);
      onImported?.();
      await runScan();
    } catch (err) {
      setError(err.message);
    } finally {
      setImportingLocal(false);
    }
  };

  const handleImportUrl = async (e) => {
    e?.preventDefault();
    if (!urlInput.trim()) return;
    setImportingUrl(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/skills-hub/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "url",
          url: urlInput.trim(),
          slugOverride: slugOverride.trim(),
          overwrite: overwriteUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "URL install failed");
      const installed = data.result?.skill;
      setNotice(`Installed "${installed?.slug}" (Score ${installed?.autoScore}/100 · Grade ${installed?.autoGrade}).`);
      setUrlInput("");
      setSlugOverride("");
      onImported?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setImportingUrl(false);
    }
  };

  const handleImportBuiltins = async () => {
    if (builtinIds.size === 0) return;
    setImportingBuiltin(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/skills-hub/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "builtin",
          pack: builtinPack,
          ids: [...builtinIds],
          overwrite: overwriteBuiltin,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Built-in install failed");
      const r = data.result || {};
      setNotice(`Installed ${r.installed?.length || 0}, skipped ${r.skipped?.length || 0}.`);
      onImported?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setImportingBuiltin(false);
    }
  };

  const items = scanData?.items || [];
  const dupCount = (scanData?.duplicates?.sameName?.length || 0) + (scanData?.duplicates?.closePairs?.length || 0);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Import Skills to Hub" size="lg">
      <div className="space-y-4">
        <div className="flex items-center gap-4 border-b border-border">
          {[
            { id: "local", label: "Local Harnesses (Scan & Dedupe)" },
            { id: "url", label: "GitHub / Raw URL" },
            { id: "builtin", label: "9Router Built-in" },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => { setTab(t.id); setError(""); setNotice(""); }}
              className={`pb-2 text-xs font-medium border-b-2 transition-colors ${
                tab === t.id ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-400">
            {notice}
          </div>
        )}

        {tab === "local" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>Found <strong className="text-foreground">{items.length}</strong> local skills</span>
                {dupCount > 0 && <Badge variant="warning" size="sm">{dupCount} duplicate group(s)</Badge>}
              </div>
              <div className="flex items-center gap-2">
                <div className="w-48">
                  <Select
                    value={conflictPolicy}
                    onChange={(e) => setConflictPolicy(e.target.value)}
                    options={[
                      { value: "keep-best", label: "Dedupe: Keep best score" },
                      { value: "skip", label: "Skip existing in Hub" },
                      { value: "overwrite", label: "Overwrite existing" },
                    ]}
                  />
                </div>
                <Button size="sm" variant="outline" loading={scanning} onClick={runScan}>Rescan</Button>
              </div>
            </div>

            <div className="max-h-64 overflow-y-auto rounded-xl border border-border divide-y divide-border">
              {scanning ? (
                <div className="p-6 text-center text-xs text-muted-foreground">Scanning harness skill directories…</div>
              ) : items.length === 0 ? (
                <div className="p-6 text-center text-xs text-muted-foreground">No unimported local skills detected.</div>
              ) : (
                items.map((it) => {
                  const checked = selectedKeys.has(it.key);
                  return (
                    <label key={it.key} className="flex items-center justify-between gap-3 px-3 py-2 text-xs cursor-pointer hover:bg-muted/40">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = new Set(selectedKeys);
                            if (e.target.checked) next.add(it.key);
                            else next.delete(it.key);
                            setSelectedKeys(next);
                          }}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-medium text-foreground">{it.slug}</span>
                            <Badge size="sm">{it.harnessName}</Badge>
                            <Badge size="sm">Grade {it.autoGrade} ({it.autoScore})</Badge>
                            {it.inHub && <Badge variant="info" size="sm">In Hub</Badge>}
                          </div>
                          {it.description && <p className="text-[11px] text-muted-foreground truncate">{it.description}</p>}
                        </div>
                      </div>
                    </label>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-between pt-1">
              <div className="flex items-center gap-2 text-xs">
                <button type="button" className="text-primary hover:underline" onClick={() => setSelectedKeys(new Set(items.map((i) => i.key)))}>
                  Select all
                </button>
                <button type="button" className="text-muted-foreground hover:underline" onClick={() => setSelectedKeys(new Set())}>
                  Clear
                </button>
              </div>
              <Button size="sm" loading={importingLocal} disabled={selectedKeys.size === 0} onClick={handleImportLocal}>
                Import Selected ({selectedKeys.size})
              </Button>
            </div>
          </div>
        )}

        {tab === "url" && (
          <form onSubmit={handleImportUrl} className="space-y-3">
            <Input
              label="GitHub Repo, Tree URL, or Raw SKILL.md URL"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="e.g. https://github.com/owner/repo/tree/main/skills/my-skill or owner/repo"
              required
            />
            <Input
              label="Custom Slug (optional)"
              value={slugOverride}
              onChange={(e) => setSlugOverride(e.target.value)}
              placeholder="Auto-detected from SKILL.md frontmatter or URL"
            />
            <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
              <input type="checkbox" checked={overwriteUrl} onChange={(e) => setOverwriteUrl(e.target.checked)} />
              Overwrite if slug already exists in Skills Hub
            </label>
            <div className="flex justify-end pt-2">
              <Button type="submit" size="sm" loading={importingUrl} disabled={!urlInput.trim()}>
                Install from URL
              </Button>
            </div>
          </form>
        )}

        {tab === "builtin" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-border p-0.5 text-xs">
                {[
                  { id: "core", label: `9Router Core (${SKILLS.length})` },
                  { id: "feynman-research", label: `Feynman Research (${FEYNMAN_RESEARCH_SKILLS.length})` },
                ].map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => selectBuiltinPack(p.id)}
                    className={`px-2.5 py-1 rounded-md transition-colors ${
                      builtinPack === p.id
                        ? "bg-primary text-primary-foreground font-medium"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              {builtinPack === "feynman-research" && (
                <span className="text-[11px] text-muted-foreground">
                  MIT · Companion-Inc/feynman (self-contained workflows)
                </span>
              )}
            </div>
            <div className="max-h-64 overflow-y-auto rounded-xl border border-border divide-y divide-border">
              {activePackSkills.map((s) => (
                <label key={s.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs cursor-pointer hover:bg-muted/40">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={builtinIds.has(s.id)}
                      onChange={(e) => {
                        const next = new Set(builtinIds);
                        if (e.target.checked) next.add(s.id);
                        else next.delete(s.id);
                        setBuiltinIds(next);
                      }}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-foreground">{s.name}</span>
                        <code className="text-[11px] text-muted-foreground">{s.id}</code>
                        {existingSet.has(s.id) && <Badge variant="success" size="sm">Installed</Badge>}
                      </div>
                      <p className="text-[11px] text-muted-foreground truncate">{s.description}</p>
                    </div>
                  </div>
                </label>
              ))}
            </div>
            <div className="flex items-center justify-between">
              <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                <input type="checkbox" checked={overwriteBuiltin} onChange={(e) => setOverwriteBuiltin(e.target.checked)} />
                Overwrite existing built-ins
              </label>
              <Button size="sm" loading={importingBuiltin} disabled={builtinIds.size === 0} onClick={handleImportBuiltins}>
                Install Selected ({builtinIds.size})
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
