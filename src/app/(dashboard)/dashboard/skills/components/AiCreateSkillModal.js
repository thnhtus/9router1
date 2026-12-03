"use client";

import { useState, useMemo } from "react";
import { Modal, Button, Input, Select, Badge } from "@/shared/components";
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

export default function AiCreateSkillModal({ isOpen, onClose, onCreated }) {
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState("auto");
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState(null);

  const liveScore = useMemo(() => {
    if (!draft?.content) return null;
    return scoreSkill({ raw: draft.content, dirName: draft.slug || "skill", resources: [] });
  }, [draft]);

  const handleGenerate = async (e) => {
    e?.preventDefault();
    if (!prompt.trim()) return;
    setGenerating(true);
    setError("");
    try {
      const res = await fetch("/api/skills-hub/ai-generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", prompt: prompt.trim(), model: model.trim() || "auto" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to generate skill draft");
      setDraft(data.draft);
    } catch (err) {
      setError(err.message);
    } finally {
      setGenerating(false);
    }
  };

  const handleSave = async () => {
    if (!draft) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/skills-hub/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: draft.slug,
          category: draft.category,
          tags: draft.tags || [],
          content: draft.content,
          sourceType: "ai",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save skill");
      onCreated?.(data.skill);
      setPrompt("");
      setDraft(null);
      onClose?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Create Skill with AI" size="lg">
      <div className="space-y-4">
        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        <form onSubmit={handleGenerate} className="space-y-3">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">Describe the skill</label>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={3}
              placeholder="e.g., Create a skill for reviewing SQLite migrations for backwards compatibility, lock contention, and rollback safety."
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <div className="flex items-end justify-between gap-3">
            <div className="w-48">
              <Input label="Model" value={model} onChange={(e) => setModel(e.target.value)} placeholder="auto" />
            </div>
            <Button type="submit" size="sm" icon="auto_awesome" loading={generating} disabled={!prompt.trim()}>
              {draft ? "Regenerate" : "Generate Draft"}
            </Button>
          </div>
        </form>

        {draft && (
          <div className="space-y-3 border-t border-border pt-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-medium text-foreground">Preview & Edit Draft</span>
              {liveScore && (
                <Badge variant={liveScore.grade === "A" ? "success" : liveScore.grade === "B" ? "warning" : "error"} size="sm">
                  Grade {liveScore.grade} · {liveScore.score}/100
                </Badge>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Slug"
                value={draft.slug}
                onChange={(e) => setDraft((d) => ({ ...d, slug: e.target.value }))}
              />
              <Select
                label="Category"
                value={draft.category}
                onChange={(e) => setDraft((d) => ({ ...d, category: e.target.value }))}
                options={CATEGORIES.map((c) => ({ value: c, label: c }))}
              />
            </div>

            <textarea
              value={draft.content}
              onChange={(e) => setDraft((d) => ({ ...d, content: e.target.value }))}
              rows={12}
              spellCheck={false}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
            />

            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
              <Button size="sm" loading={saving} disabled={!draft.slug || !draft.content} onClick={handleSave}>
                Save to Hub
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
