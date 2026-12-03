"use client";

import { useState, useMemo, useEffect } from "react";
import { Modal, Button, Input, Toggle, Badge } from "@/shared/components";

function slugify(val) {
  return String(val || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export default function SkillProfileModal({ isOpen, onClose, profile, skills = [], onSaved }) {
  const isEdit = Boolean(profile?.id);
  const isDefault = Boolean(profile?.isDefault);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    setError("");
    setSearch("");
    if (profile) {
      setName(profile.name || "");
      setSlug(profile.slug || "");
      setSlugEdited(true);
      setDescription(profile.description || "");
      const rules = Array.isArray(profile.skillRules) ? profile.skillRules : [];
      if (profile.isDefault) {
        const disabledIds = new Set(rules.filter((r) => r.enabled === false).map((r) => r.skillId));
        setSelectedIds(new Set(skills.filter((s) => s.enabled && !disabledIds.has(s.id)).map((s) => s.id)));
      } else {
        setSelectedIds(new Set(rules.filter((r) => r.enabled).map((r) => r.skillId)));
      }
    } else {
      setName("");
      setSlug("");
      setSlugEdited(false);
      setDescription("");
      setSelectedIds(new Set(skills.filter((s) => s.enabled).map((s) => s.id)));
    }
  }, [isOpen, profile, skills]);

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter((s) =>
      [s.slug, s.name, s.description, s.category].some((f) => String(f || "").toLowerCase().includes(q))
    );
  }, [skills, search]);

  const budget = useMemo(() => {
    let chars = 0;
    let count = 0;
    for (const s of skills) {
      if (s.enabled && selectedIds.has(s.id)) {
        count++;
        chars += s.charCount || 0;
      }
    }
    return { count, chars, estTokens: Math.round(chars / 4) };
  }, [skills, selectedIds]);

  const toggleSkill = (id, checked) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleSave = async (e) => {
    e?.preventDefault();
    setSaving(true);
    setError("");
    try {
      let skillRules;
      if (isDefault) {
        // Default profile stores explicit opt-outs
        skillRules = skills
          .filter((s) => s.enabled && !selectedIds.has(s.id))
          .map((s) => ({ skillId: s.id, enabled: false }));
      } else {
        skillRules = [...selectedIds].map((skillId) => ({ skillId, enabled: true }));
      }

      const payload = {
        name: name.trim(),
        ...(isDefault ? {} : { slug: slug.trim().toLowerCase() }),
        description: description.trim(),
        skillRules,
      };

      const endpoint = isEdit ? `/api/skills-hub/profiles/${profile.id}` : "/api/skills-hub/profiles";
      const res = await fetch(endpoint, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save skill profile");
      onSaved?.();
      onClose?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isEdit ? `Edit profile: ${profile.name}` : "New skill profile"}
      size="lg"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground tabular-nums">
            {budget.count} skills · ~{budget.estTokens.toLocaleString()} tokens
          </span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
            <Button size="sm" loading={saving} disabled={!name.trim() || (!isDefault && !slug.trim())} onClick={handleSave}>
              {isEdit ? "Save profile" : "Create profile"}
            </Button>
          </div>
        </div>
      }
    >
      <form onSubmit={handleSave} className="space-y-4">
        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Profile Name"
            value={name}
            onChange={(e) => {
              const v = e.target.value;
              setName(v);
              if (!slugEdited && !isDefault) setSlug(slugify(v));
            }}
            placeholder="Frontend Stack"
            required
          />
          <Input
            label="Slug"
            value={slug}
            disabled={isDefault}
            onChange={(e) => { setSlug(slugify(e.target.value)); setSlugEdited(true); }}
            placeholder="frontend"
            required={!isDefault}
          />
        </div>

        <Input
          label="Description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Optional note about when to use this profile"
        />

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-medium text-foreground">
              {isDefault ? "Active skills (uncheck to opt out)" : "Included skills"}
            </label>
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                className="text-primary hover:underline"
                onClick={() => setSelectedIds(new Set(skills.filter((s) => s.enabled).map((s) => s.id)))}
              >
                Select all
              </button>
              <span className="text-muted-foreground">·</span>
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground hover:underline"
                onClick={() => setSelectedIds(new Set())}
              >
                Clear
              </button>
            </div>
          </div>

          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter skills by name or category…"
            icon="search"
          />

          <div className="max-h-64 overflow-y-auto rounded-xl border border-border divide-y divide-border">
            {filteredSkills.length === 0 ? (
              <div className="p-4 text-center text-xs text-muted-foreground">No matching skills</div>
            ) : (
              filteredSkills.map((s) => {
                const checked = selectedIds.has(s.id);
                return (
                  <div key={s.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-muted/40">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium text-foreground">{s.name}</span>
                        <code className="text-[11px] text-muted-foreground">{s.slug}</code>
                        <Badge size="sm">{s.category}</Badge>
                        {!s.enabled && <Badge variant="warning" size="sm">Globally disabled</Badge>}
                      </div>
                      {s.description && (
                        <p className="text-[11px] text-muted-foreground truncate mt-0.5">{s.description}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        ~{Math.round((s.charCount || 0) / 4)} tok
                      </span>
                      <Toggle
                        checked={checked}
                        disabled={!s.enabled}
                        onChange={(v) => toggleSkill(s.id, v)}
                        aria-label={`Include ${s.slug}`}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </form>
    </Modal>
  );
}
