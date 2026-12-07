"use client";

import { useState } from "react";
import { Modal, Button, Input, Toggle } from "@/shared/components";

function slugify(val) {
  return String(val || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

export default function ProfileModal({ isOpen, onClose, profile, servers = [], onSaved }) {
  const isEdit = Boolean(profile?.id);
  const initialRules = Array.isArray(profile?.serverRules) ? profile.serverRules : [];
  const [name, setName] = useState(() => profile?.name || "");
  const [slug, setSlug] = useState(() => profile?.slug || "");
  const [slugEdited, setSlugEdited] = useState(() => Boolean(profile?.id));
  const [description, setDescription] = useState(() => profile?.description || "");
  const [useAllDefault, setUseAllDefault] = useState(() => Boolean(profile?.isDefault && initialRules.length === 0));
  const [selectedIds, setSelectedIds] = useState(() =>
    profile
      ? new Set(initialRules.filter((r) => r.enabled).map((r) => r.serverId))
      : new Set(servers.filter((s) => s.enabled).map((s) => s.id))
  );
  const [policyEnabled, setPolicyEnabled] = useState(() => Boolean(profile?.scopePolicy?.enabled));
  const [policyMode, setPolicyMode] = useState(() => profile?.scopePolicy?.mode || "bounded");
  const [deniedPathsText, setDeniedPathsText] = useState(() =>
    (profile?.scopePolicy?.deniedPathPatterns || []).join("\n")
  );
  const [allowedToolsText, setAllowedToolsText] = useState(() =>
    (profile?.scopePolicy?.allowedToolNames || []).join(", ")
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const toggleServer = (id, checked) => {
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
      const serverRules = useAllDefault
        ? []
        : [...selectedIds].map((serverId) => ({ serverId, enabled: true }));

      const scopePolicy = {
        enabled: policyEnabled,
        mode: policyEnabled ? policyMode : "unrestricted",
        deniedPathPatterns: deniedPathsText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
        allowedToolNames: allowedToolsText.split(",").map((s) => s.trim()).filter(Boolean),
      };

      const payload = {
        name: name.trim(),
        ...(profile?.isDefault ? {} : { slug: slug.trim().toLowerCase() }),
        description: description.trim(),
        serverRules,
        scopePolicy,
      };

      const endpoint = isEdit ? `/api/mcp-hub/profiles/${profile.id}` : "/api/mcp-hub/profiles";
      const res = await fetch(endpoint, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save profile");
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
      title={isEdit ? `Edit profile: ${profile.name}` : "New MCP profile"}
      size="lg"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button size="sm" onClick={handleSave} loading={saving}>
            {isEdit ? "Save profile" : "Create profile"}
          </Button>
        </>
      }
    >
      <form onSubmit={handleSave} className="space-y-4">
        {error && (
          <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3 py-2 text-xs text-red-700 dark:text-red-400">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-foreground">Profile name</label>
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (!slugEdited && !profile?.isDefault) setSlug(slugify(e.target.value));
              }}
              placeholder="e.g. Coding"
              required
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-foreground">
              Endpoint path <span className="font-normal text-muted-foreground">(<code>/mcp/{slug || "slug"}</code>)</span>
            </label>
            <Input
              value={slug}
              disabled={Boolean(profile?.isDefault)}
              onChange={(e) => { setSlug(slugify(e.target.value)); setSlugEdited(true); }}
              placeholder="e.g. coding"
              required
            />
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-foreground">Description</label>
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Curated tool subset to keep LLM context compact"
          />
        </div>

        {profile?.isDefault && (
          <Toggle
            checked={useAllDefault}
            onChange={setUseAllDefault}
            label="Automatically include all enabled servers"
            description="When on, every newly enabled MCP server appears on /mcp automatically."
            size="sm"
          />
        )}

        {!useAllDefault && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-foreground">Included MCP servers</span>
              <span className="text-muted-foreground tabular-nums">{selectedIds.size} selected</span>
            </div>
            <div className="divide-y divide-border/70 rounded-lg border border-border">
              {servers.length === 0 ? (
                <div className="p-4 text-center text-xs text-muted-foreground">No MCP servers configured yet.</div>
              ) : (
                servers.map((s) => (
                  <div key={s.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                        <span className="truncate">{s.name}</span>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
                          {s.transport}
                        </span>
                        {!s.enabled && (
                          <span className="text-[11px] font-normal text-amber-700 dark:text-amber-400">
                            disabled globally
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                        {s.slug} · {(s.cachedTools || []).length} tools
                      </div>
                    </div>
                    <Toggle
                      checked={selectedIds.has(s.id)}
                      onChange={(v) => toggleServer(s.id, v)}
                      size="sm"
                      aria-label={`Include ${s.name}`}
                    />
                  </div>
                ))
              )}
            </div>
          </div>
        )}
        <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
          <Toggle
            checked={policyEnabled}
            onChange={setPolicyEnabled}
            label="Enable Tool Scope Policy (opt-in)"
            description="Restrict mutating tools or deny calls targeting protected paths before forwarding."
            size="sm"
          />
          {policyEnabled && (
            <div className="space-y-3 pt-1">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
                  Policy mode
                  <select
                    className="h-9 rounded-md border bg-background px-2 text-xs font-normal text-foreground"
                    value={policyMode}
                    onChange={(e) => setPolicyMode(e.target.value)}
                  >
                    <option value="bounded">Bounded (deny protected paths)</option>
                    <option value="read-only">Read-only (block mutating tools)</option>
                    <option value="unrestricted">Unrestricted</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
                  Allowed tool overrides (comma-separated)
                  <Input
                    value={allowedToolsText}
                    onChange={(e) => setAllowedToolsText(e.target.value)}
                    placeholder="read_file, search_code"
                  />
                </label>
              </div>
              <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
                Denied path patterns (one glob per line)
                <textarea
                  className="min-h-16 w-full resize-y rounded-md border bg-background p-2 font-mono text-xs font-normal text-foreground"
                  value={deniedPathsText}
                  onChange={(e) => setDeniedPathsText(e.target.value)}
                  placeholder={"**/.env*\nsrc/auth/**"}
                />
              </label>
            </div>
          )}
        </div>
      </form>
    </Modal>
  );
}
