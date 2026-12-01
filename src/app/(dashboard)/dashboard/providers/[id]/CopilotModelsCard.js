"use client";

import { useMemo, useState } from "react";
import PropTypes from "prop-types";
import { Card, Badge } from "@/shared/components";
import { useNotificationStore } from "@/store/notificationStore";

const POLICIES = [
  {
    id: "entitled",
    label: "Only models this account can use",
    hint: "Probes each model once (~2s, cached 5 minutes) and hides the ones that answer 400 model_not_supported — e.g. Claude/Gemini/Kimi on a free Copilot plan.",
  },
  {
    id: "catalog",
    label: "Everything the catalog lists",
    hint: "Advertises the full upstream chat catalog without probing. Fast, but models this plan cannot invoke stay selectable and fail at request time.",
  },
  {
    id: "manual",
    label: "Only the models I pick",
    hint: "Saved to this connection's enabledModels, which /v1/models treats as the authoritative list for this provider.",
  },
];

const STATE_ORDER = ["entitled", "not-entitled", "unknown"];

export default function CopilotModelsCard({ connections, catalog, onReload }) {
  const notify = useNotificationStore();
  const connection = connections.find((item) => item.isActive !== false) || connections[0] || null;
  // Kept stable so the memos below don't recompute on every render.
  const stored = useMemo(() => connection?.providerSpecificData || {}, [connection]);
  const [policy, setPolicy] = useState(stored.copilotModelPolicy || "entitled");
  const [selected, setSelected] = useState(
    Array.isArray(stored.enabledModels) ? stored.enabledModels : []
  );
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);

  // Re-sync after the connection list reloads post-save, without an effect:
  // adjusting state during render is the supported "derive from props" pattern.
  const syncKey = `${connection?.id || ""}:${stored.copilotModelPolicy || ""}:${(stored.enabledModels || []).join(",")}`;
  const [syncedKey, setSyncedKey] = useState(syncKey);
  if (syncKey !== syncedKey) {
    setSyncedKey(syncKey);
    setPolicy(stored.copilotModelPolicy || "entitled");
    setSelected(Array.isArray(stored.enabledModels) ? stored.enabledModels : []);
  }

  const unavailable = useMemo(() => {
    const map = new Map();
    for (const item of catalog?.unavailable || []) map.set(item.id, item);
    return map;
  }, [catalog]);

  const rows = useMemo(() => {
    const models = catalog?.models || [];
    const list = models.map((m) => ({
      id: m.id,
      name: m.name || m.id,
      state: unavailable.has(m.id) ? "not-entitled" : "entitled",
      reason: unavailable.get(m.id)?.reason || null,
    }));
    // Selected ids that the live catalog does not mention at all
    for (const id of selected) {
      if (!list.some((m) => m.id === id)) {
        list.push({ id, name: id, state: "unknown", reason: "not in the live catalog" });
      }
    }
    const ranked = [...list].sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state));
    const needle = search.trim().toLowerCase();
    return needle ? ranked.filter((m) => m.id.toLowerCase().includes(needle)) : ranked;
  }, [catalog, selected, search, unavailable]);

  const dirty = useMemo(() => {
    const storedPolicy = stored.copilotModelPolicy || "entitled";
    if (policy !== storedPolicy) return true;
    const before = Array.isArray(stored.enabledModels) ? stored.enabledModels : [];
    if (policy !== "manual") return false;
    return before.length !== selected.length || before.some((id) => !selected.includes(id));
  }, [policy, selected, stored]);

  const toggle = (id) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const selectAllEntitled = () =>
    setSelected((catalog?.models || []).map((m) => m.id).filter((id) => !unavailable.has(id)));

  const save = async () => {
    if (!connection?.id) {
      notify.error("No Copilot connection to update");
      return;
    }
    if (policy === "manual" && selected.length === 0) {
      notify.error("Pick at least one model, or switch to another mode", "Manual selection is empty");
      return;
    }
    setSaving(true);
    try {
      const providerSpecificData = { copilotModelPolicy: policy };
      // Leaving manual mode must clear the stored pick list, otherwise it keeps
      // overriding the live catalog for /v1/models.
      if (policy === "manual") providerSpecificData.enabledModels = selected;
      else if (Array.isArray(stored.enabledModels) && stored.enabledModels.length > 0) providerSpecificData.enabledModels = [];

      const res = await fetch(`/api/providers/${connection.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerSpecificData }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        notify.error(data?.error || "Failed to save the model policy");
        return;
      }
      notify.success(
        policy === "manual"
          ? `${selected.length} model${selected.length === 1 ? "" : "s"} available`
          : POLICIES.find((p) => p.id === policy)?.label || "Saved",
        "Copilot models"
      );
      onReload?.();
    } catch (error) {
      notify.error(error.message || "Failed to save the model policy");
    } finally {
      setSaving(false);
    }
  };

  if (!connection) return null;

  const catalogSize = catalog?.models?.length || 0;
  const hiddenCount = policy === "manual"
    ? (catalog?.models || []).filter((m) => !selected.includes(m.id)).length
    : unavailable.size;

  return (
    <Card padding="xs">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <span className="material-symbols-outlined text-primary text-[20px]">rule</span>
          <span className="text-sm font-semibold">Available Models</span>
          <Badge variant={policy === "entitled" ? "success" : policy === "manual" ? "info" : "warning"} size="sm">
            {POLICIES.find((p) => p.id === policy)?.label || policy}
          </Badge>
          {catalogSize > 0 && (
            <span className="text-xs text-muted-foreground">
              {catalogSize} usable{hiddenCount > 0 ? ` · ${hiddenCount} hidden` : ""}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {onReload && (
            <button
              type="button"
              onClick={onReload}
              className="flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-black/[0.03] dark:hover:bg-white/[0.03]"
            >
              <span className="material-symbols-outlined text-[16px]">refresh</span>
              Re-probe
            </button>
          )}
          <button
            type="button"
            disabled={saving || !dirty}
            title={dirty ? "" : "Nothing changed"}
            onClick={save}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save"}
          </button>
        </div>
      </div>

      <div className="mt-3 grid gap-2 border-t border-border pt-3 sm:grid-cols-3">
        {POLICIES.map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => setPolicy(option.id)}
            className={`rounded-md border p-2.5 text-left transition-colors ${
              policy === option.id
                ? "border-primary bg-primary/5"
                : "border-border hover:bg-black/[0.03] dark:hover:bg-white/[0.03]"
            }`}
          >
            <div className="flex items-center gap-2">
              <span
                className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${
                  policy === option.id ? "border-primary" : "border-muted-foreground/40"
                }`}
              >
                {policy === option.id && <span className="h-2 w-2 rounded-full bg-primary" />}
              </span>
              <span className="text-xs font-medium">{option.label}</span>
            </div>
            <p className="mt-1 text-[11px] leading-snug text-muted-foreground">{option.hint}</p>
          </button>
        ))}
      </div>

      {policy === "catalog" && unavailable.size > 0 && (
        <p className="mt-2 rounded-md bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-600 dark:text-amber-400">
          {unavailable.size} of these models will answer <code>400 model_not_supported</code> on this account
          ({[...unavailable.keys()].slice(0, 4).join(", ")}{unavailable.size > 4 ? ", ..." : ""}).
        </p>
      )}

      {policy === "manual" && (
        <div className="mt-3 border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter models"
              spellCheck={false}
              className="w-48 rounded-md border border-border bg-background px-2 py-1.5 text-xs focus:border-primary focus:outline-none"
            />
            <button
              type="button"
              onClick={selectAllEntitled}
              className="rounded-md border border-border px-2 py-1.5 text-xs hover:bg-black/[0.03] dark:hover:bg-white/[0.03]"
            >
              Select usable ({Math.max(0, catalogSize - unavailable.size)})
            </button>
            <button
              type="button"
              onClick={() => setSelected([])}
              className="rounded-md border border-border px-2 py-1.5 text-xs hover:bg-black/[0.03] dark:hover:bg-white/[0.03]"
            >
              Clear
            </button>
            <span className="text-xs text-muted-foreground">{selected.length} selected</span>
          </div>
          <div className="mt-2 max-h-64 overflow-auto rounded-md border border-border">
            {rows.map((row) => (
              <label
                key={row.id}
                className="flex cursor-pointer items-center gap-2 border-b border-border px-2 py-1.5 text-xs last:border-b-0 hover:bg-black/[0.03] dark:hover:bg-white/[0.03]"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(row.id)}
                  onChange={() => toggle(row.id)}
                  className="accent-primary"
                />
                <span className="min-w-0 flex-1 truncate font-mono">{row.id}</span>
                {row.state !== "entitled" && (
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                      row.state === "not-entitled"
                        ? "bg-red-500/10 text-red-600 dark:text-red-400"
                        : "bg-amber-500/10 text-amber-600 dark:text-amber-400"
                    }`}
                  >
                    {row.reason || row.state}
                  </span>
                )}
              </label>
            ))}
            {rows.length === 0 && (
              <p className="px-2 py-2 text-xs text-muted-foreground">No models match.</p>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

CopilotModelsCard.propTypes = {
  connections: PropTypes.array,
  catalog: PropTypes.shape({
    models: PropTypes.array,
    unavailable: PropTypes.array,
  }),
  onReload: PropTypes.func,
};
