"use client";

import { useState, useMemo, useEffect } from "react";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button, Badge, Input, Select, Toggle } from "@/shared/components";
import { scoreSkill } from "@/shared/utils/skillScore";

const CATEGORIES = [
  "CF Security & Data",
  "CF Apps & SDK",
  "Design & UI",
  "Business",
  "QA & Perf",
  "Research & Docs",
  "Browser & RE",
  "Agent workflow",
  "Other",
];

const GRADE_STYLE = {
  A: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25",
  B: "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/25",
  C: "bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/25",
};

const NEW_SKILL_TEMPLATE = `---
name: my-new-skill
description: Use when the user asks to perform this specialized workflow.
---

# My New Skill

## When to Use
Describe the exact triggers and scenarios where this skill applies.

## Steps
1. Step one
2. Step two

## Examples
\`\`\`bash
echo "example"
\`\`\`
`;

export default function SkillDetailDrawer({
  isOpen,
  onClose,
  skill,
  isNew = false,
  profiles = [],
  onSaved,
  onDelete,
}) {
  const [tab, setTab] = useState("editor"); // editor | resources | ai
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedNotice, setSavedNotice] = useState("");

  // Editable fields
  const [slug, setSlug] = useState("");
  const [content, setContent] = useState("");
  const [category, setCategory] = useState("Other");
  const [tagsText, setTagsText] = useState("");
  const [userRating, setUserRating] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [resources, setResources] = useState([]);
  const [trust, setTrust] = useState(null);
  const [versions, setVersions] = useState([]);

  // Resource preview
  const [selectedResource, setSelectedResource] = useState("");
  const [resourcePreview, setResourcePreview] = useState(null);
  const [loadingResource, setLoadingResource] = useState(false);

  // AI tab state
  const [suggesting, setSuggesting] = useState(false);
  const [suggestions, setSuggestions] = useState([]);
  const [routeQuery, setRouteQuery] = useState("");
  const [routeProfile, setRouteProfile] = useState("default");
  const [routing, setRouting] = useState(false);
  const [routeResult, setRouteResult] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    setError("");
    setSavedNotice("");
    setSuggestions([]);
    setRouteResult(null);
    setSelectedResource("");
    setResourcePreview(null);
    setTab("editor");

    if (isNew || !skill) {
      setSlug("my-new-skill");
      setContent(NEW_SKILL_TEMPLATE);
      setCategory("Other");
      setTagsText("");
      setUserRating("");
      setEnabled(true);
      setResources([]);
      setLoading(false);
      return;
    }

    setSlug(skill.slug || "");
    setCategory(skill.category || "Other");
    setTagsText(Array.isArray(skill.tags) ? skill.tags.join(", ") : "");
    setUserRating(skill.userRating != null ? String(skill.userRating) : "");
    setEnabled(skill.enabled !== false);
    setResources(Array.isArray(skill.resources) ? skill.resources : []);
    setTrust(null);
    setVersions([]);
    setLoading(true);

    let active = true;
    fetch(`/api/skills-hub/skills/${encodeURIComponent(skill.id)}`, { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load skill content");
        if (!active) return;
        setContent(data.raw || "");
        setResources(Array.isArray(data.resources) ? data.resources : []);
        setTrust(data.trust || null);
        setVersions(Array.isArray(data.versions) ? data.versions : []);
      })
      .catch((err) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [isOpen, skill, isNew]);

  const liveScore = useMemo(() => {
    const topFolders = [...new Set((resources || []).map((r) => String(r).split("/")[0]).filter(Boolean))];
    return scoreSkill({ raw: content, dirName: slug || "skill", resources: topFolders });
  }, [content, slug, resources]);

  const handleSave = async () => {
    setSaving(true);
    setError("");
    setSavedNotice("");
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const parsedRating = userRating.trim() === "" ? null : Math.max(0, Math.min(100, Math.round(Number(userRating))));
      if (userRating.trim() !== "" && Number.isNaN(parsedRating)) {
        throw new Error("User rating must be a number between 0 and 100");
      }

      if (isNew) {
        const res = await fetch("/api/skills-hub/skills", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            slug: slug.trim().toLowerCase(),
            content,
            category,
            tags,
            enabled,
            userRating: parsedRating,
            sourceType: "local",
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to create skill");
        onSaved?.(data.skill);
        onClose?.();
      } else {
        const res = await fetch(`/api/skills-hub/skills/${encodeURIComponent(skill.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content,
            category,
            tags,
            enabled,
            userRating: parsedRating,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to update skill");
        setSavedNotice("Saved");
        onSaved?.(data.skill);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const openResourceFile = async (relPath) => {
    if (!skill?.id) return;
    setSelectedResource(relPath);
    setLoadingResource(true);
    setResourcePreview(null);
    try {
      const res = await fetch(
        `/api/skills-hub/skills/${encodeURIComponent(skill.id)}?file=${encodeURIComponent(relPath)}`,
        { cache: "no-store" }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to read resource");
      setResourcePreview(data.fileContent);
    } catch (err) {
      setResourcePreview({ error: err.message });
    } finally {
      setLoadingResource(false);
    }
  };

  const handleSuggestDescriptions = async () => {
    setSuggesting(true);
    setError("");
    setSuggestions([]);
    try {
      const res = await fetch("/api/skills-hub/ai-generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "suggest-description",
          slug,
          content,
          currentDescription: skill?.description || "",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to suggest descriptions");
      setSuggestions(Array.isArray(data.suggestions) ? data.suggestions : []);
    } catch (err) {
      setError(err.message);
    } finally {
      setSuggesting(false);
    }
  };

  const applyDescriptionSuggestion = (desc) => {
    const safeDesc = String(desc || "").replace(/"/g, '\\"');
    if (/^---\r?\n([\s\S]*?)\r?\n---/.test(content)) {
      if (/^description:\s*.*$/m.test(content)) {
        setContent((prev) => prev.replace(/^description:\s*.*$/m, `description: "${safeDesc}"`));
      } else {
        setContent((prev) => prev.replace(/^---\r?\n/, `---\ndescription: "${safeDesc}"\n`));
      }
    } else {
      setContent((prev) => `---\nname: ${slug || "skill"}\ndescription: "${safeDesc}"\n---\n\n${prev}`);
    }
    setTab("editor");
  };

  const handleTestRoute = async () => {
    if (!routeQuery.trim()) return;
    setRouting(true);
    setRouteResult(null);
    setError("");
    try {
      const res = await fetch("/api/skills-hub/ai-generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test-route",
          query: routeQuery,
          profileSlug: routeProfile,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Routing test failed");
      setRouteResult(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setRouting(false);
    }
  };

  return (
    <Sheet open={isOpen} onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <SheetContent side="right" className="w-full sm:max-w-[680px] flex flex-col p-0 gap-0">
        <SheetHeader className="px-6 py-4 border-b border-border space-y-2">
          <div className="flex items-center justify-between gap-3 pr-6">
            <div className="min-w-0">
              <SheetTitle className="text-base font-semibold truncate">
                {isNew ? "New Skill" : (skill?.name || slug)}
              </SheetTitle>
              <div className="flex items-center gap-2 mt-1 flex-wrap text-xs text-muted-foreground">
                <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground">{slug || "—"}</code>
                <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${GRADE_STYLE[liveScore.grade] || GRADE_STYLE.C}`}>
                  Grade {liveScore.grade} · {liveScore.score}/100
                </span>
                <span className="tabular-nums">{content.length.toLocaleString()} chars (~{Math.round(content.length / 4)} tok)</span>
                {!isNew && trust && (
                  <span
                    title={trust.reason}
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                      trust.level === "high"
                        ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                        : trust.level === "medium"
                          ? "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                          : "border-red-500/25 bg-red-500/10 text-red-600 dark:text-red-400"
                    }`}
                  >
                    trust: {trust.level}
                  </span>
                )}
              </div>
            </div>
            {!isNew && (
              <Toggle checked={enabled} onChange={setEnabled} aria-label="Enable skill" />
            )}
          </div>

          <div className="flex items-center gap-4 border-t border-border/60 pt-2">
            {[
              { id: "editor", label: "SKILL.md & Metadata" },
              { id: "resources", label: `Resources (${resources.length})`, disabled: isNew },
              { id: "ai", label: "AI Assist & Route", disabled: isNew },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                disabled={t.disabled}
                onClick={() => setTab(t.id)}
                className={`text-xs font-medium pb-1 border-b-2 transition-colors disabled:opacity-40 ${
                  tab === t.id ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {error && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
              {error}
            </div>
          )}

          {loading ? (
            <div className="text-xs text-muted-foreground py-8 text-center">Loading SKILL.md…</div>
          ) : tab === "editor" ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {isNew && (
                  <Input
                    label="Slug"
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    placeholder="lowercase-hyphen-id"
                  />
                )}
                <Select
                  label="Category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  options={CATEGORIES.map((c) => ({ value: c, label: c }))}
                />
                <Input
                  label="Tags (comma-separated)"
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                  placeholder="frontend, react"
                />
                <Input
                  label="Manual Rating (0–100)"
                  type="number"
                  min={0}
                  max={100}
                  value={userRating}
                  onChange={(e) => setUserRating(e.target.value)}
                  placeholder="Optional"
                />
              </div>

              {liveScore.signals.length > 0 && (
                <div className="rounded-lg border border-border bg-muted/40 p-2.5 text-xs">
                  <span className="font-medium text-foreground">Quality hints: </span>
                  <span className="text-muted-foreground">{liveScore.signals.join(" · ")}</span>
                </div>
              )}

              {!isNew && trust && (trust.flags || []).length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-700 dark:text-amber-400">
                  <span className="font-medium">Review before enabling: </span>
                  {trust.flags.join(" · ")}
                </div>
              )}

              {!isNew && versions.length > 0 && (
                <div className="rounded-lg border border-border p-2.5 text-xs">
                  <div className="mb-1.5 font-medium text-foreground">Version history (last {versions.length})</div>
                  <div className="space-y-1">
                    {versions.map((v) => (
                      <div key={v.id} className="flex items-center justify-between gap-2 text-muted-foreground tabular-nums">
                        <span className="truncate">
                          <span className="text-foreground">{v.reason}</span> · {v.contentHash.slice(0, 8)}
                          {v.backupDir ? " · restorable" : ""}
                        </span>
                        <span className="shrink-0">{new Date(v.createdAt).toLocaleString()}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">SKILL.md Content</label>
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  rows={18}
                  spellCheck={false}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
            </>
          ) : tab === "resources" ? (
            <div className="space-y-3">
              {resources.length === 0 ? (
                <p className="text-xs text-muted-foreground py-6 text-center">
                  No bundled resources in this skill folder (scripts/, references/, assets/).
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-1.5">
                    {resources.map((rel) => (
                      <button
                        key={rel}
                        type="button"
                        onClick={() => openResourceFile(rel)}
                        className={`rounded-md border px-2.5 py-1 text-xs font-mono transition-colors ${
                          selectedResource === rel
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-card text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {rel}
                      </button>
                    ))}
                  </div>
                  {loadingResource && <div className="text-xs text-muted-foreground">Loading file…</div>}
                  {resourcePreview?.error && (
                    <div className="text-xs text-red-600 dark:text-red-400">{resourcePreview.error}</div>
                  )}
                  {resourcePreview?.content !== undefined && (
                    <pre className="max-h-[420px] overflow-auto rounded-lg border border-border bg-muted/40 p-3 text-xs font-mono text-foreground whitespace-pre-wrap">
                      {resourcePreview.content}
                    </pre>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              <div className="rounded-xl border border-border p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-medium text-foreground">Suggest Trigger Description</h4>
                    <p className="text-xs text-muted-foreground">Ask local 9Router LLM to write concise "Use when..." frontmatter descriptions.</p>
                  </div>
                  <Button size="sm" variant="outline" icon="auto_awesome" loading={suggesting} onClick={handleSuggestDescriptions}>
                    Suggest
                  </Button>
                </div>
                {suggestions.length > 0 && (
                  <div className="space-y-2">
                    {suggestions.map((s, idx) => (
                      <div key={idx} className="flex items-start justify-between gap-2 rounded-lg border border-border bg-muted/30 p-2.5 text-xs">
                        <span className="text-foreground">{s}</span>
                        <Button size="sm" variant="ghost" onClick={() => applyDescriptionSuggestion(s)}>Apply</Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-border p-4 space-y-3">
                <h4 className="text-sm font-medium text-foreground">Test Skill Routing</h4>
                <p className="text-xs text-muted-foreground">Verify whether 9Router's skill picker selects this skill for a sample prompt.</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="sm:col-span-2">
                    <Input
                      value={routeQuery}
                      onChange={(e) => setRouteQuery(e.target.value)}
                      placeholder="e.g., Audit Lighthouse LCP and CLS on my Next.js page"
                    />
                  </div>
                  <Select
                    value={routeProfile}
                    onChange={(e) => setRouteProfile(e.target.value)}
                    options={
                      profiles.length
                        ? profiles.map((p) => ({ value: p.slug, label: p.name }))
                        : [{ value: "default", label: "Default" }]
                    }
                  />
                </div>
                <Button size="sm" loading={routing} onClick={handleTestRoute} disabled={!routeQuery.trim()}>
                  Run Route Test
                </Button>
                {routeResult && (
                  <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs space-y-1">
                    <div>
                      <span className="font-medium">Picked: </span>
                      {routeResult.picked?.length ? (
                        <span className="inline-flex gap-1.5 flex-wrap">
                          {routeResult.picked.map((p) => (
                            <Badge key={p} variant={p === slug ? "success" : "default"} size="sm">{p}</Badge>
                          ))}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">None matched</span>
                      )}
                    </div>
                    {routeResult.reason && <div className="text-muted-foreground">{routeResult.reason}</div>}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="border-t border-border px-6 py-3 flex items-center justify-between gap-3 bg-card">
          <div>
            {!isNew && onDelete && (
              <Button variant="ghost" size="sm" onClick={() => onDelete(skill)} className="text-red-600 hover:text-red-700">
                Delete skill
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {savedNotice && <span className="text-xs text-emerald-600 dark:text-emerald-400">{savedNotice}</span>}
            <Button variant="outline" size="sm" onClick={onClose}>Close</Button>
            <Button size="sm" loading={saving} disabled={!content.trim() || !slug.trim()} onClick={handleSave}>
              {isNew ? "Create skill" : "Save changes"}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
