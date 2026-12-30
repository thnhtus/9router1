"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { Button, Toggle, Badge, Card, ConfirmModal, Input, Select } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { SKILLS, SKILLS_REPO_URL, getSkillRawUrl, getSkillBlobUrl } from "@/shared/constants/skills";
import SkillDetailDrawer from "./components/SkillDetailDrawer";
import SkillProfileModal from "./components/SkillProfileModal";
import SkillsHarnessSync from "./components/SkillsHarnessSync";
import ImportSkillsModal from "./components/ImportSkillsModal";
import AiCreateSkillModal from "./components/AiCreateSkillModal";
import SkillsDuplicatesCard from "./components/SkillsDuplicatesCard";
import SkillUpdatesCard from "./components/SkillUpdatesCard";
import ProfileBudgetCard from "./components/ProfileBudgetCard";
import SkillPickStats from "../cli-tools/components/SkillPickStats";

const BUDGET_TONES = [
  "bg-primary",
  "bg-primary/75",
  "bg-primary/55",
  "bg-primary/40",
  "bg-primary/28",
  "bg-foreground/25",
  "bg-foreground/15",
];

const GRADE_STYLE = {
  A: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  B: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
  C: "bg-red-500/10 text-red-600 dark:text-red-400",
};

function CopyButton({ value, label = "Copy link" }) {
  const { copied, copy } = useCopyToClipboard(2000);

  return (
    <Button
      size="sm"
      variant="outline"
      icon={copied ? "check" : "content_copy"}
      onClick={() => copy(value)}
      title={value}
    >
      {copied ? "Copied!" : label}
    </Button>
  );
}

export default function SkillsHubClient() {
  const [tab, setTab] = useState("skills"); // skills | profiles | connect | builtin | duplicates
  const [status, setStatus] = useState(null);
  const [skills, setSkills] = useState([]);
  const [profiles, setProfiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [quickSyncing, setQuickSyncing] = useState(false);
  const [quickImporting, setQuickImporting] = useState(false);
  const [dismissedDiscovery, setDismissedDiscovery] = useState(false);
  const [quickBanner, setQuickBanner] = useState(null);
  const unimported = status?.unimportedLocal;

  // Filters
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [gradeFilter, setGradeFilter] = useState("all");

  // Modals & Drawers
  const [detailTarget, setDetailTarget] = useState(null); // { skill, isNew }
  const [importOpen, setImportOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [profileModal, setProfileModal] = useState(null); // { profile } | null
  const [confirmDelete, setConfirmDelete] = useState(null); // { type: 'skill'|'profile', item }
  const [installingBuiltinId, setInstallingBuiltinId] = useState(null);

  const fetchAll = useCallback(async () => {
    const [stRes, skRes, prRes] = await Promise.all([
      fetch("/api/skills-hub/status", { cache: "no-store" }),
      fetch("/api/skills-hub/skills", { cache: "no-store" }),
      fetch("/api/skills-hub/profiles", { cache: "no-store" }),
    ]);
    const [stData, skData, prData] = await Promise.all([stRes.json(), skRes.json(), prRes.json()]);
    if (!stRes.ok) throw new Error(stData.error || "Couldn't load Skills Hub status");
    if (!skRes.ok) throw new Error(skData.error || "Couldn't load skills");
    if (!prRes.ok) throw new Error(prData.error || "Couldn't load profiles");
    return {
      status: stData,
      skills: Array.isArray(skData.skills) ? skData.skills : [],
      profiles: Array.isArray(prData.profiles) ? prData.profiles : [],
    };
  }, []);

  const loadAll = useCallback(async ({ silent = false } = {}) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const data = await fetchAll();
      setStatus(data.status);
      setSkills(data.skills);
      setProfiles(data.profiles);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [fetchAll]);

  useEffect(() => {
    loadAll(); // eslint-disable-line react-hooks/set-state-in-effect -- async loader, state settles after await
  }, [loadAll]);

  const categories = useMemo(() => {
    return [...new Set(skills.map((s) => s.category || "Other"))].sort();
  }, [skills]);

  const categoryShares = useMemo(() => {
    const map = new Map();
    let total = 0;
    for (const s of skills) {
      if (!s.enabled) continue;
      const chars = s.charCount || 0;
      total += chars;
      map.set(s.category || "Other", (map.get(s.category || "Other") || 0) + chars);
    }
    return {
      total,
      items: [...map.entries()].map(([category, chars]) => ({ category, chars })).sort((a, b) => b.chars - a.chars),
    };
  }, [skills]);

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase();
    return skills.filter((s) => {
      if (statusFilter === "enabled" && !s.enabled) return false;
      if (statusFilter === "disabled" && s.enabled) return false;
      if (categoryFilter !== "all" && s.category !== categoryFilter) return false;
      if (sourceFilter !== "all" && s.sourceType !== sourceFilter) return false;
      if (gradeFilter !== "all" && s.autoGrade !== gradeFilter) return false;
      if (!q) return true;
      return [s.slug, s.name, s.description, s.category, ...(s.tags || [])].some((f) =>
        String(f || "").toLowerCase().includes(q)
      );
    });
  }, [skills, search, statusFilter, categoryFilter, sourceFilter, gradeFilter]);

  const existingSlugs = useMemo(() => skills.map((s) => s.slug), [skills]);
  const existingSlugSet = useMemo(() => new Set(existingSlugs), [existingSlugs]);

  const handleToggleSkill = async (skill, nextEnabled) => {
    setBusyId(skill.id);
    try {
      const res = await fetch(`/api/skills-hub/skills/${encodeURIComponent(skill.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || "Toggle failed");
      }
      await loadAll({ silent: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDelete) return;
    const { type, item } = confirmDelete;
    setBusyId(item.id);
    try {
      const url = type === "profile"
        ? `/api/skills-hub/profiles/${encodeURIComponent(item.id)}`
        : `/api/skills-hub/skills/${encodeURIComponent(item.id)}`;
      const res = await fetch(url, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Delete failed");
      if (detailTarget?.skill?.id === item.id) setDetailTarget(null);
      setConfirmDelete(null);
      await loadAll({ silent: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickImportLocal = async () => {
    setQuickImporting(true);
    setQuickBanner(null);
    setError("");
    try {
      const res = await fetch("/api/skills-hub/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "import-local", conflictPolicy: "keep-best" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Import failed");
      const importedCount = data.result?.imported?.length || 0;
      const skippedCount = data.result?.skipped?.length || 0;
      setQuickBanner({
        ok: true,
        text: `Imported ${importedCount} local skill(s) (deduped, ${skippedCount} skipped).`,
      });
      await loadAll({ silent: true });
    } catch (err) {
      setQuickBanner({ ok: false, text: err.message });
    } finally {
      setQuickImporting(false);
    }
  };

  const handleQuickSyncAll = async () => {
    setQuickSyncing(true);
    setQuickBanner(null);
    try {
      const res = await fetch("/api/skills-hub/harnesses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync", profileSlug: "default" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Sync failed");
      const okCount = (data.results || []).filter((r) => r.ok).length;
      setQuickBanner({ ok: true, text: `Synced default profile to ${okCount} harness(es).` });
      await loadAll({ silent: true });
    } catch (err) {
      setQuickBanner({ ok: false, text: err.message });
    } finally {
      setQuickSyncing(false);
    }
  };

  const handleInstallBuiltin = async (ids) => {
    setInstallingBuiltinId(Array.isArray(ids) ? ids.join(",") : "all");
    setError("");
    try {
      const res = await fetch("/api/skills-hub/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "builtin", ids }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Built-in install failed");
      await loadAll({ silent: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setInstallingBuiltinId(null);
    }
  };

  return (
    <div className="mx-auto flex w-full flex-col gap-6">
      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {/* 1. Summary & Context Budget Strip */}
      <section className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">Canonical store:</span>
            <code className="rounded bg-muted px-2 py-0.5 font-mono text-[11px] text-foreground">
              {status?.storeDir || "~/.agents/skills"}
            </code>
            <Button size="sm" variant="outline" icon="download" onClick={() => setImportOpen(true)}>
              Import Local / URL
            </Button>
            <Button size="sm" variant="outline" icon="sync" loading={quickSyncing} onClick={handleQuickSyncAll}>
              Sync All
            </Button>
            {quickBanner && (
              <button
                type="button"
                onClick={() => setTab("connect")}
                className={`text-xs font-medium hover:underline ${quickBanner.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}
              >
                {quickBanner.text}
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => loadAll({ silent: true })}
            disabled={refreshing}
            title="Refresh Skills Hub"
            className="inline-flex size-8 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-muted/50 hover:text-foreground disabled:opacity-50"
          >
            <span className={`material-symbols-outlined text-[16px]! leading-none ${refreshing ? "animate-spin" : ""}`}>
              refresh
            </span>
          </button>
        </div>

        <div className="grid grid-cols-2 divide-y divide-border sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          <div className="px-5 py-4">
            <div className="text-xs text-muted-foreground">Active skills</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-[28px] font-semibold leading-tight text-foreground tabular-nums">
                {status?.counts?.enabled ?? 0}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                / {status?.counts?.total ?? 0} installed
              </span>
            </div>
          </div>

          <div className="px-5 py-4">
            <div className="text-xs text-muted-foreground">Enabled context budget</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-2xl font-medium leading-tight text-foreground tabular-nums">
                ~{(status?.budget?.estTokens ?? 0).toLocaleString()}
              </span>
              <span className="text-xs text-muted-foreground">tokens</span>
            </div>
          </div>

          <div className="px-5 py-4">
            <div className="text-xs text-muted-foreground">Synced harnesses</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-2xl font-medium leading-tight text-foreground tabular-nums">
                {status?.harnessSummary?.synced ?? 0}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                / {status?.harnessSummary?.installed ?? 0} detected
              </span>
            </div>
          </div>

          <div className="px-5 py-4">
            <div className="text-xs text-muted-foreground">Duplicates & MCP</div>
            <div className="mt-1 flex items-baseline gap-2 flex-wrap">
              <span className="text-2xl font-medium leading-tight text-foreground tabular-nums">
                {status?.duplicatesCount ?? 0}
              </span>
              <Badge variant={status?.mcpAdapter?.enabled ? "success" : "default"} size="sm">
                MCP: {status?.mcpAdapter?.enabled ? "On" : "Off"}
              </Badge>
            </div>
          </div>
        </div>

        {!loading && categoryShares.total > 0 && (
          <div className="border-t border-border px-5 py-3">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium text-foreground">Context budget by category</span>
              <span className="text-muted-foreground">Click a category to filter</span>
            </div>
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted gap-[2px]">
              {categoryShares.items.map((item, idx) => {
                const pct = (item.chars / categoryShares.total) * 100;
                const tone = BUDGET_TONES[Math.min(idx, BUDGET_TONES.length - 1)];

                return (
                  <button
                    key={item.category}
                    type="button"
                    onClick={() => { setTab("skills"); setCategoryFilter(item.category); }}
                    style={{ width: `${Math.max(pct, 1.5)}%` }}
                    title={`${item.category}: ~${Math.round(item.chars / 4)} tokens (${Math.round(pct)}%)`}
                    className={`${tone} h-full transition-opacity hover:opacity-80`}
                  />
                );
              })}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              {categoryShares.items.slice(0, 7).map((item, idx) => {
                const tone = BUDGET_TONES[Math.min(idx, BUDGET_TONES.length - 1)];

                return (
                  <button
                    key={item.category}
                    type="button"
                    onClick={() => { setTab("skills"); setCategoryFilter(item.category); }}
                    className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
                  >
                    <span className={`size-2 rounded-full ${tone}`} />
                    <span className="font-medium text-foreground">{item.category}</span>
                    <span className="tabular-nums">~{Math.round(item.chars / 4)} tok</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* 2. Tabs + Primary Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border">
        <nav className="-mb-px flex items-center gap-6" aria-label="Skills Hub views">
          {[
            { id: "skills", label: "Skills Registry", count: skills.length },
            { id: "profiles", label: "Profiles", count: profiles.length },
            { id: "connect", label: "Connect & Sync", count: null },
            { id: "builtin", label: "9Router Built-in", count: SKILLS.length },
            { id: "duplicates", label: "Duplicates", count: null },
            { id: "updates", label: "Updates", count: null },
          ].map((t) => {
            const active = tab === t.id;

            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`relative inline-flex items-center gap-2 pb-3 text-sm font-medium transition-colors ${
                  active ? "text-foreground" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <span>{t.label}</span>
                {t.count !== null && (
                  <span className="text-xs font-normal text-muted-foreground tabular-nums">{t.count}</span>
                )}
                {active && <span className="absolute inset-x-0 bottom-0 h-[2px] bg-foreground" />}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 pb-2.5">
          {tab === "skills" && (
            <>
              <Button variant="outline" size="sm" icon="auto_awesome" onClick={() => setAiOpen(true)}>
                AI Create
              </Button>
              <Button variant="outline" size="sm" icon="download" onClick={() => setImportOpen(true)}>
                Import
              </Button>
              <Button size="sm" icon="add" onClick={() => setDetailTarget({ skill: null, isNew: true })}>
                New Skill
              </Button>
            </>
          )}
          {tab === "profiles" && (
            <Button size="sm" icon="add" onClick={() => setProfileModal({ profile: null })}>
              New Profile
            </Button>
          )}
          {tab === "builtin" && (
            <Button
              size="sm"
              icon="download"
              loading={installingBuiltinId === "all"}
              onClick={() => handleInstallBuiltin(null)}
            >
              Install All Built-ins
            </Button>
          )}
        </div>
      </div>

      {/* 3. Tab Bodies */}
      {loading ? (
        <Card padding="md">
          <div className="py-10 text-center text-xs text-muted-foreground">Loading Skills Hub…</div>
        </Card>
      ) : tab === "skills" ? (
        <div className="space-y-4">
          {skills.length > 0 && unimported?.uniqueSlugs > 0 && !dismissedDiscovery && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="font-medium text-foreground">
                  {unimported.uniqueSlugs} unimported local skill(s) detected
                </span>
                <span className="text-muted-foreground">
                  in {unimported.byHarness.map((h) => `${h.name} (${h.count})`).join(", ")}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button size="sm" icon="download" loading={quickImporting} onClick={handleQuickImportLocal}>
                  Import New (Dedupe)
                </Button>
                <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                  Review
                </Button>
                <button
                  type="button"
                  onClick={() => setDismissedDiscovery(true)}
                  aria-label="Dismiss discovery banner"
                  className="px-1.5 text-muted-foreground hover:text-foreground"
                >
                  ×
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
            <div className="lg:col-span-2">
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search skills by slug, name, description, tags…"
                icon="search"
              />
            </div>
            <Select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              options={[
                { value: "all", label: "All status" },
                { value: "enabled", label: "Enabled" },
                { value: "disabled", label: "Disabled" },
              ]}
            />
            <Select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              options={[
                { value: "all", label: "All categories" },
                ...categories.map((c) => ({ value: c, label: c })),
              ]}
            />
            <Select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              options={[
                { value: "all", label: "All sources" },
                { value: "local", label: "Local" },
                { value: "github", label: "GitHub" },
                { value: "url", label: "URL" },
                { value: "builtin", label: "Built-in" },
                { value: "ai", label: "AI Draft" },
              ]}
            />
            <Select
              value={gradeFilter}
              onChange={(e) => setGradeFilter(e.target.value)}
              options={[
                { value: "all", label: "All grades" },
                { value: "A", label: "Grade A (80+)" },
                { value: "B", label: "Grade B (60-79)" },
                { value: "C", label: "Grade C (<60)" },
              ]}
            />
          </div>

          {filteredSkills.length === 0 ? (
            <Card padding="md">
              <div className="py-10 text-center space-y-3">
                <p className="text-sm font-medium text-foreground">
                  {skills.length === 0 ? "No skills in Skills Hub yet" : "No skills match your filters"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {skills.length === 0
                    ? unimported?.uniqueSlugs > 0
                      ? `Found ${unimported.uniqueSlugs} local skill(s) across ${unimported.byHarness.map((h) => `${h.name} (${h.count})`).join(", ")}.`
                      : "Import existing skills from your local harnesses, install from GitHub, or install 9Router built-ins."
                    : "Try clearing filters or search keywords."}
                </p>
                {skills.length === 0 && unimported?.uniqueSlugs > 0 && (
                  <div className="flex flex-wrap justify-center gap-1.5">
                    {unimported.byHarness.map((h) => (
                      <Badge key={h.id} size="sm">{h.name}: {h.count}</Badge>
                    ))}
                  </div>
                )}
                {skills.length === 0 && (
                  <div className="flex flex-wrap justify-center gap-2 pt-1">
                    {unimported?.uniqueSlugs > 0 ? (
                      <>
                        <Button size="sm" icon="download" loading={quickImporting} onClick={handleQuickImportLocal}>
                          Import All Local Skills (Dedupe)
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                          Review &amp; Select
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" icon="download" onClick={() => setImportOpen(true)}>
                        Import Local Skills
                      </Button>
                    )}
                    <Button size="sm" variant="outline" icon="auto_awesome" onClick={() => setAiOpen(true)}>Create with AI</Button>
                  </div>
                )}
              </div>
            </Card>
          ) : (
            <div className="rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden">
              {filteredSkills.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-muted/30 transition-colors">
                  <div
                    className="min-w-0 flex-1 cursor-pointer"
                    onClick={() => setDetailTarget({ skill: s, isNew: false })}
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-sm text-foreground">{s.name}</span>
                      <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{s.slug}</code>
                      <Badge size="sm">{s.category}</Badge>
                      <Badge variant="info" size="sm">{s.sourceType}</Badge>
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${GRADE_STYLE[s.autoGrade] || GRADE_STYLE.C}`}>
                        {s.autoGrade} · {s.autoScore}
                      </span>
                      {s.closeWith?.length > 0 && (
                        <Badge variant="warning" size="sm" title={`Similar description to: ${s.closeWith.join(", ")}`}>
                          Similar ({s.closeWith.length})
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground truncate mt-0.5">
                      {s.description || "(no frontmatter description)"}
                    </p>
                  </div>

                  <div className="flex items-center gap-3 shrink-0 text-xs">
                    {s.picks24h > 0 && (
                      <span className="text-muted-foreground tabular-nums" title="Auto-inject picks in last 24h">
                        {s.picks24h} picks
                      </span>
                    )}
                    <span className="text-muted-foreground tabular-nums">
                      ~{Math.round((s.charCount || 0) / 4)} tok
                    </span>
                    <Button size="sm" variant="ghost" onClick={() => setDetailTarget({ skill: s, isNew: false })}>
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setConfirmDelete({ type: "skill", item: s })}
                      className="text-red-600 hover:text-red-700"
                    >
                      Delete
                    </Button>
                    <Toggle
                      checked={s.enabled}
                      disabled={busyId === s.id}
                      onChange={(v) => handleToggleSkill(s, v)}
                      aria-label={`Toggle ${s.slug}`}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
          <SkillPickStats />
        </div>
      ) : tab === "duplicates" ? (
        <SkillsDuplicatesCard onChanged={() => loadAll({ silent: true })} />
      ) : tab === "updates" ? (
        <SkillUpdatesCard onChanged={() => loadAll({ silent: true })} />
      ) : tab === "profiles" ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {profiles.map((p) => (
            <Card key={p.id} padding="md">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-semibold text-sm text-foreground">{p.name}</h3>
                    <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{p.slug}</code>
                    {p.isDefault && <Badge variant="primary" size="sm">Default</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">{p.description || "Custom skill profile"}</p>
                  <div className="mt-3 flex items-center gap-4 text-xs text-muted-foreground tabular-nums">
                    <span><strong className="text-foreground">{p.skillCount}</strong> skills</span>
                    <span>~<strong className="text-foreground">{(p.estTokens || 0).toLocaleString()}</strong> tokens</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button size="sm" variant="outline" onClick={() => setProfileModal({ profile: p })}>Edit</Button>
                  {!p.isDefault && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setConfirmDelete({ type: "profile", item: p })}
                      className="text-red-600 hover:text-red-700"
                    >
                      Delete
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          ))}
          <div className="md:col-span-2">
            <ProfileBudgetCard onChanged={() => loadAll({ silent: true })} />
          </div>
        </div>
      ) : tab === "connect" ? (
        <SkillsHarnessSync
          profiles={profiles}
          mcpAdapter={status?.mcpAdapter}
          researchMcp={status?.researchMcp}
          onChanged={() => loadAll({ silent: true })}
        />
      ) : (
        <div className="space-y-4">
          <Card padding="md">
            <div className="text-xs text-muted-foreground mb-2">Paste this to any AI agent (no install needed):</div>
            <div className="px-3 py-2 rounded bg-muted font-mono text-[12px] text-foreground break-all">
              Read this skill and use it: {getSkillRawUrl("9router")}
            </div>
          </Card>

          <div className="space-y-2">
            {SKILLS.map((skill) => {
              const url = getSkillRawUrl(skill.id);
              const isInstalled = existingSlugSet.has(skill.id);

              return (
                <div
                  key={skill.id}
                  className={`flex flex-wrap items-center gap-3 p-4 rounded-[14px] border transition-colors ${
                    skill.isEntry ? "border-primary/40 bg-primary/5" : "border-border/60 bg-card hover:bg-muted/30"
                  }`}
                >
                  <div className={`size-9 rounded-lg flex items-center justify-center shrink-0 ${skill.isEntry ? "bg-primary text-white" : "bg-primary/10 text-primary"}`}>
                    <span className="material-symbols-outlined text-[18px]">{skill.icon}</span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-semibold text-sm text-foreground">{skill.name}</h3>
                      {skill.isEntry && <Badge variant="primary" size="sm">START HERE</Badge>}
                      {skill.endpoint && <Badge size="sm"><code className="text-[10px]">{skill.endpoint}</code></Badge>}
                      {isInstalled && <Badge variant="success" size="sm">Installed in Hub</Badge>}
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">{skill.description}</p>
                    <a
                      href={getSkillBlobUrl(skill.id)}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] text-muted-foreground hover:text-primary mt-1 inline-flex items-center gap-1 break-all"
                    >
                      {url}
                      <span className="material-symbols-outlined text-[12px]">open_in_new</span>
                    </a>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <CopyButton value={url} />
                    <Button
                      size="sm"
                      variant={isInstalled ? "outline" : "primary"}
                      loading={installingBuiltinId === skill.id}
                      onClick={() => handleInstallBuiltin([skill.id])}
                    >
                      {isInstalled ? "Reinstall" : "Install to Hub"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>

          <Card padding="md">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <h2 className="text-sm font-semibold text-foreground">More on GitHub</h2>
                <p className="text-xs text-muted-foreground mt-0.5">Browse source, README, and examples.</p>
              </div>
              <a
                href={`${SKILLS_REPO_URL}/tree/master/skills`}
                target="_blank"
                rel="noreferrer"
                className="text-sm text-primary hover:underline inline-flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-[16px]">open_in_new</span>
                View on GitHub
              </a>
            </div>
          </Card>
        </div>
      )}

      {/* Drawers & Modals */}
      <SkillDetailDrawer
        isOpen={Boolean(detailTarget)}
        onClose={() => setDetailTarget(null)}
        skill={detailTarget?.skill || null}
        isNew={Boolean(detailTarget?.isNew)}
        profiles={profiles}
        onSaved={() => loadAll({ silent: true })}
        onDelete={(sk) => setConfirmDelete({ type: "skill", item: sk })}
      />

      <ImportSkillsModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        existingSlugs={existingSlugs}
        onImported={() => loadAll({ silent: true })}
      />

      <AiCreateSkillModal
        isOpen={aiOpen}
        onClose={() => setAiOpen(false)}
        onCreated={() => loadAll({ silent: true })}
      />

      <SkillProfileModal
        isOpen={Boolean(profileModal)}
        onClose={() => setProfileModal(null)}
        profile={profileModal?.profile || null}
        skills={skills}
        onSaved={() => loadAll({ silent: true })}
      />

      <ConfirmModal
        isOpen={Boolean(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
        onConfirm={handleConfirmDelete}
        loading={Boolean(busyId)}
        title={confirmDelete?.type === "profile" ? "Delete Skill Profile" : "Delete Skill"}
        message={
          confirmDelete?.type === "profile"
            ? `Delete profile "${confirmDelete?.item?.name}"? Skills in the Hub will not be deleted.`
            : `Delete skill "${confirmDelete?.item?.slug}" from canonical store and prune its harness symlinks?`
        }
        confirmText="Delete"
        variant="danger"
      />
    </div>
  );
}
