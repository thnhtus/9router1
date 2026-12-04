"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, Button, Input, Badge } from "@/shared/components";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import ModelCharts from "./ModelCharts";

const fetchStats = () => fetch("/api/llm-stats").then(async (res) => ({ ok: res.ok, json: await res.json() }));

function RoleTags({ value, placeholder, ariaLabel, onChange }) {
  const items = value.split(",").map((s) => s.trim()).filter(Boolean);
  const add = (text) => onChange([...items, text].join(", "));
  const remove = (i) => onChange(items.filter((_, j) => j !== i).join(", "));
  return (
    <div
      onClick={(e) => e.currentTarget.querySelector("input")?.focus()}
      className="flex cursor-text flex-wrap items-center gap-1 rounded-md border border-transparent px-1.5 py-1 transition-colors hover:border-border focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30"
    >
      {items.map((t, i) => (
        <span key={`${t}-${i}`} className="inline-flex items-center gap-0.5 rounded bg-secondary py-0.5 pr-0.5 pl-1.5 text-xs text-text-muted">
          {t}
          <button type="button" aria-label={`Remove ${t}`} className="inline-flex rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring" onClick={() => remove(i)}>
            <span aria-hidden className="material-symbols-outlined text-[14px]!">close</span>
          </button>
        </span>
      ))}
      <input
        aria-label={ariaLabel} placeholder={items.length ? "" : placeholder}
        className="min-w-[4rem] flex-1 bg-transparent text-sm outline-none placeholder:text-text-muted/70"
        onKeyDown={(e) => {
          const text = e.currentTarget.value.trim();
          if ((e.key === "Enter" || e.key === ",") && text) { e.preventDefault(); add(text); e.currentTarget.value = ""; }
          else if (e.key === "Backspace" && !e.currentTarget.value && items.length) { remove(items.length - 1); }
        }}
        onBlur={(e) => { const text = e.currentTarget.value.trim(); if (text) { add(text); e.currentTarget.value = ""; } }}
      />
    </div>
  );
}

// Same hues as the chart legend (ModelCharts TIER_COLOR).
const TIER_VARIANT = { free: "success", cheap: "info", mid: "warning", premium: "error", unknown: "default" };

// Automatic labels derived from ranking. Clicking one suppresses it for that model; clicking a
// suppressed chip restores it. The reason a row has no labels is always rendered inline (FR-025).
function AutoLabels({ model, onToggle }) {
  const auto = String(model.labelsAuto || "").split(",").map((s) => s.trim()).filter(Boolean);
  const off = new Set(model.autoLabelOff || []);
  if (!model.stats) {
    return <span className="text-xs text-text-muted">not ranked yet — refresh ranking</span>;
  }
  if (!auto.length && !off.size) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {auto.map((l) => (
        <button
          key={l} type="button" title={`Suppress automatic “${l}” for this model`}
          onClick={() => onToggle(model.id, l, true)}
          className="inline-flex items-center gap-1 rounded border border-dashed border-border bg-transparent px-1.5 py-0.5 text-xs text-text-muted hover:border-destructive/60 hover:text-destructive focus-visible:outline-2 focus-visible:outline-ring"
        >
          {l}<span className="text-[10px] uppercase tracking-wide opacity-60">auto</span>
        </button>
      ))}
      {[...off].filter((l) => !auto.includes(l)).map((l) => (
        <button
          key={`off-${l}`} type="button" title={`Restore automatic “${l}” for this model`}
          onClick={() => onToggle(model.id, l, false)}
          className="inline-flex items-center gap-1 rounded border border-border/60 bg-transparent px-1.5 py-0.5 text-xs text-text-muted/50 line-through hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          {l}<span className="text-[10px] uppercase tracking-wide no-underline opacity-60">off</span>
        </button>
      ))}
    </div>
  );
}

function ThCell({ k, className = "", children, sort, onSort }) {
  return (
    <th className={`py-2 pr-3 font-medium whitespace-nowrap ${className}`} aria-sort={sort.key === k ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
      <button type="button" className="inline-flex items-center gap-0.5 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring" onClick={() => onSort(k)}>
        {children}{sort.key === k && <span aria-hidden className="material-symbols-outlined text-[14px]!">{sort.dir === 1 ? "arrow_upward" : "arrow_downward"}</span>}
      </button>
    </th>
  );
}

export default function ModelStatsPage() {
  const [data, setData] = useState(null);
  const [apiKey, setApiKey] = useState("");
  const [roles, setRoles] = useState({});
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState({ label: "", text: "" }); // label routes the message to the card that triggered it
  const [filter, setFilter] = useState("");
  const [tier, setTier] = useState("");
  const [usedOnly, setUsedOnly] = useState(false);
  const [sort, setSort] = useState({ key: "usage", dir: -1 });

  const apply = useCallback(({ ok, json }) => {
    if (!ok) return setMsg({ label: "Load", text: json.error || "Load failed" });
    setData(json);
    setRoles(Object.fromEntries(json.models.filter((m) => m.role).map((m) => [m.id, m.role])));
  }, []);
  const load = () => fetchStats().then(apply);

  useEffect(() => {
    let alive = true;
    fetchStats().then((r) => alive && apply(r));
    return () => { alive = false; };
  }, [apply]);

  const post = async (label, body) => {
    setBusy(label); setMsg({ label: "", text: "" });
    try {
      const res = await fetch("/api/llm-stats", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const json = await res.json();
      setMsg({ label, text: res.ok
        ? `${label}: done${json.catalogSize ? ` (${json.catalogSize} models via ${json.source}${json.mcpError ? ", MCP failed so REST was used" : ""})` : ""}`
        : json.error });
      if (res.ok) await load();
    } finally { setBusy(""); }
  };

  // Suppress / restore one automatic label. Suppressing adds to the off set;
  // restoring removes it from the off set (the derive filter would otherwise keep
  // hiding the label even after the user asked for it back).
  const toggleAutoLabel = (modelId, label, suppress) => {
    if (!suppress) {
      const model = (data?.models || []).find((m) => m.id === modelId);
      if (model && Array.isArray(model.autoLabelOff) && model.autoLabelOff.includes(label)) {
        const off = model.autoLabelOff.filter((x) => x !== label);
        post("Label", { suppressAutoLabel: { [modelId]: off } });
        return;
      }
    }
    post("Label", suppress ? { suppressAutoLabel: { [modelId]: [label] } } : { action: "autolabel", model: modelId, label, enabled: true });
  };

  const toggleSort = (key) => setSort((s) => ({ key, dir: s.key === key ? -s.dir : key === "id" ? 1 : -1 }));
  const SORT_VAL = {
    id: (m) => m.id.toLowerCase(),
    tier: (m) => ["free", "cheap", "mid", "premium", "unknown"].indexOf(m.tier),
    price: (m) => m.stats?.inPrice ?? Infinity,
    usage: (m) => m.usage7d || 0,
    score: (m) => Math.max(0, ...Object.values(m.ranks || {})),
  };
  const models = (data?.models || [])
    .filter((m) => !filter || m.id.toLowerCase().includes(filter.toLowerCase()))
    .filter((m) => !tier || m.tier === tier)
    .filter((m) => !usedOnly || m.usage7d > 0)
    .sort((a, b) => { const x = SORT_VAL[sort.key](a), y = SORT_VAL[sort.key](b); return (x > y ? 1 : x < y ? -1 : 0) * sort.dir; });

  let emptyText = "No models from active providers.";
  if (!data) emptyText = "Loading…";
  else if (filter || tier || usedOnly) emptyText = "No models match the current filters.";

  return (
    <div className="flex flex-col gap-6">
      <Card title="LLM Stats" subtitle="Benchmarks and prices from llm-stats.com (MCP). Smart combos send these profiles to Jev so it picks the cheapest model that fits.">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <Input
              label={`API key ${data?.hasKey ? "(saved — enter a new one to replace)" : ""}`}
              type="password" autoComplete="off" placeholder="sk_ze_..."
              value={apiKey} onChange={(e) => setApiKey(e.target.value)}
            />
          </div>
          <Button onClick={() => post("Save key", { apiKey }).then(() => setApiKey(""))} disabled={!apiKey || !!busy}>Save key</Button>
          <Button variant="secondary" onClick={() => post("Sync", { action: "sync" })} disabled={!data?.hasKey || !!busy}>
            {busy === "Sync" ? "Syncing…" : "Sync catalog"}
          </Button>
          <Button variant="secondary" onClick={() => post("Auto-label", { action: "autolabel" })} disabled={!data?.catalogSize || !!busy}>
            {busy === "Auto-label" ? "Labelling…" : "Auto-label now"}
          </Button>
        </div>
        {data && data.catalogFresh === false && (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm" role="alert">
            <span className="text-text-muted">
              Ranking data is stale (older than 7 days). Orchestration runs on the planner&rsquo;s picks until it is refreshed.
            </span>
            <Button size="sm" variant="secondary" onClick={() => post("Sync", { action: "sync" })} disabled={!data.hasKey || !!busy}>Refresh ranking</Button>
          </div>
        )}
        <p className="mt-3 text-sm text-text-muted" role="status">
          {data?.fetchedAt ? `Catalog: ${data.catalogSize} models${data.source ? ` (${data.source})` : ""}, synced ${new Date(data.fetchedAt).toLocaleString()}` : "Catalog not synced yet."}
          {msg.text && msg.label !== "Save roles" && ` · ${msg.text}`}
        </p>
      </Card>

      <ModelCharts models={data?.models || []} />

      <Card title="Available models and roles" subtitle="Manual roles (typed) always win. Dashed chips are automatic labels derived from ranking — click one to suppress it for that model.">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <Input placeholder="Filter models" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter models" className="w-full sm:w-56" />
          <NativeSelect aria-label="Filter by tier" value={tier} onChange={(e) => setTier(e.target.value)} className="[&_select]:h-9 [&_select]:text-sm">
            <NativeSelectOption value="">All tiers</NativeSelectOption>
            {["free", "cheap", "mid", "premium", "unknown"].map((t) => <NativeSelectOption key={t} value={t}>{t}</NativeSelectOption>)}
          </NativeSelect>
          <label className="flex h-9 cursor-pointer items-center gap-2 text-sm text-text-muted select-none">
            <input type="checkbox" checked={usedOnly} onChange={(e) => setUsedOnly(e.target.checked)} className="accent-primary" />
            Used in 7d
          </label>
          <span className="ml-auto text-xs text-text-muted tabular-nums" role="status">
            {msg.label === "Save roles" && msg.text && `${msg.text} · `}{models.length} / {data?.models?.length ?? 0}
          </span>
          <Button onClick={() => post("Save roles", { roles })} disabled={!!busy}>{busy === "Save roles" ? "Saving…" : "Save roles"}</Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-text-muted">
              <tr><ThCell k="id" sort={sort} onSort={toggleSort}>Model</ThCell><ThCell k="tier" sort={sort} onSort={toggleSort}>Cost</ThCell><ThCell k="price" sort={sort} onSort={toggleSort}>Price in/out per 1M</ThCell><ThCell k="usage" sort={sort} onSort={toggleSort} className="text-right">Requests 7d</ThCell><ThCell k="score" sort={sort} onSort={toggleSort}>Top scores</ThCell><th className="py-2 pr-3 font-medium">Role</th></tr>
            </thead>
            <tbody>
              {models.map((m) => (
                <tr key={m.id} className="border-t border-border align-middle transition-colors hover:bg-muted/40">
                  <td className="min-w-[12rem] py-2 pr-3 font-mono [overflow-wrap:anywhere]">{m.id}{m.stats && <div className="font-sans text-xs text-text-muted">{m.stats.name}</div>}
                    {m.combos?.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{m.combos.map((c) => <Badge key={c} size="sm">{c}</Badge>)}</div>}</td>
                  <td className="py-2 pr-3"><Badge variant={TIER_VARIANT[m.tier]}>{m.tier}</Badge></td>
                  <td className="py-2 pr-3 whitespace-nowrap tabular-nums">{m.stats?.inPrice != null ? `$${m.stats.inPrice} / $${m.stats.outPrice ?? "?"}` : "—"}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{m.usage7d ? m.usage7d.toLocaleString() : "—"}</td>
                  <td className="min-w-[9.5rem] py-2 pr-3 text-xs tabular-nums">
                    {Object.entries(m.ranks || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, p]) => `${k} top ${101 - p}%`).join(", ") || "—"}
                  </td>
                  <td className="min-w-[12rem] py-2">
                    <RoleTags
                      value={roles[m.id] || ""} placeholder={m.suggestedRole} ariaLabel={`Role for ${m.id}`}
                      onChange={(v) => setRoles((r) => ({ ...r, [m.id]: v }))}
                    />
                    <AutoLabels model={m} onToggle={toggleAutoLabel} />
                  </td>
                </tr>
              ))}
              {!models.length && <tr><td colSpan={6} className="py-6 text-center text-text-muted">{emptyText}</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
