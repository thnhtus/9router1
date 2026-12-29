"use client";

import { useState, useEffect, useMemo } from "react";
import PropTypes from "prop-types";
import { Card, SegmentedControl, Input, Toggle } from "@/shared/components";
import UsageLinesChart from "./UsageLinesChart";
import ResponseCacheCard from "./ResponseCacheCard";
import { formatNumber } from "@/i18n/format";

const fmt = (n) => formatNumber(n || 0);
const fmtCost = (n) => `$${(n || 0).toFixed((n || 0) >= 1 ? 2 : 4)}`;

const DIMENSIONS = [
  { value: "byProvider", label: "Provider" },
  { value: "byModel", label: "Model" },
  { value: "byAccount", label: "Account" },
  { value: "byApiKey", label: "API Key" },
  { value: "byEndpoint", label: "Endpoint" },
  { value: "byCombo", label: "Combo" },
];

const CHART_DIMS = [
  { value: "model", label: "Model" },
  { value: "account", label: "Account" },
  { value: "apiKey", label: "API Key" },
  { value: "endpoint", label: "Endpoint" },
  { value: "agent", label: "Agent" },
];

function buildRows(stats, dimension) {
  const map = stats?.[dimension] || {};
  return Object.entries(map).map(([key, item]) => {
    let name = key;
    let subtitle = "";

    if (dimension === "byModel") {
      name = item.rawModel || key;
      subtitle = item.provider || "";
    } else if (dimension === "byAccount") {
      name = item.accountName || key;
      subtitle = [item.rawModel, item.provider].filter(Boolean).join(" · ");
    } else if (dimension === "byApiKey") {
      name = item.keyName || item.apiKeyMasked || key;
      subtitle = [item.rawModel, item.provider].filter(Boolean).join(" · ");
    } else if (dimension === "byEndpoint") {
      name = item.endpoint || key;
      subtitle = [item.rawModel, item.provider].filter(Boolean).join(" · ");
    } else if (dimension === "byCombo") {
      name = item.rawModel || key;
      subtitle = "combo";
    }

    const promptTokens = item.promptTokens || 0;
    const cachedTokens = item.cachedTokens || 0;
    const cacheCreationTokens = item.cacheCreationTokens || 0;
    const uncachedInput = Math.max(0, promptTokens - cachedTokens - cacheCreationTokens);
    const hitRate = item.hitRate?.value !== undefined
      ? item.hitRate.value * 100
      : (promptTokens > 0 ? (cachedTokens / promptTokens) * 100 : 0);
    const hitWarn = item.hitRate?.warn === true;
    const savings = item.savings;

    return {
      key,
      name,
      subtitle,
      requests: item.requests || 0,
      promptTokens,
      cachedTokens,
      cacheCreationTokens,
      uncachedInput,
      hitRate,
      hitWarn,
      unamortized: savings?.unamortized === true,
      pricingFallback: savings?.pricingFallback === true,
      cost: item.cost || 0,
      promptCacheSavings: savings?.net ?? item.promptCacheSavings ?? 0,
    };
  });
}

export default function CacheTab({ period }) {
  const [res, setRes] = useState({ period: null, stats: null, error: "" });
  const [dimension, setDimension] = useState("byProvider");
  const [search, setSearch] = useState("");
  const [onlyCached, setOnlyCached] = useState(false);
  const [sortBy, setSortBy] = useState("cachedTokens");
  const [sortDir, setSortDir] = useState("desc");
  const [chartDim, setChartDim] = useState("model");
  const [diagnostics, setDiagnostics] = useState({ total: 0, byEvent: {}, byProviderModelReason: {} });

  useEffect(() => {
    let active = true;
    fetch(`/api/usage/request-logs?diagnostics=1&period=${encodeURIComponent(period || "today")}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data) => { if (active) setDiagnostics(data || { total: 0, byEvent: {}, byProviderModelReason: {} }); })
      .catch(() => { if (active) setDiagnostics({ total: 0, byEvent: {}, byProviderModelReason: {} }); });
    return () => { active = false; };
  }, [period]);

  useEffect(() => {
    let active = true;
    fetch(`/api/usage/stats?period=${encodeURIComponent(period || "today")}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data) => {
        if (!active) return;
        setRes({ period, stats: data, error: "" });
      })
      .catch((err) => {
        if (!active) return;
        setRes((prev) => ({ period, stats: prev.stats, error: err.message || "Failed to load cache usage stats" }));
      });
    return () => { active = false; };
  }, [period]);

  const loading = res.period !== period;
  const stats = res.stats;
  const error = res.error;

  const totalInput = stats?.totalPromptTokens || 0;
  const totalCached = stats?.totalCachedTokens || 0;
  const totalCacheCreate = stats?.totalCacheCreationTokens || 0;
  const totalUncached = Math.max(0, totalInput - totalCached - totalCacheCreate);
  const overallHitRate = stats?.hitRate?.value !== undefined
    ? stats.hitRate.value * 100
    : (totalInput > 0 ? (totalCached / totalInput) * 100 : 0);
  const overallWarn = stats?.hitRate?.warn === true;
  const savings = stats?.savings;
  const unamortized = savings?.unamortized === true;
  const pricingFallback = savings?.pricingFallback === true;
  const createRate = totalInput > 0 ? (totalCacheCreate / totalInput) * 100 : 0;
  const uncachedRate = totalInput > 0 ? (totalUncached / totalInput) * 100 : 0;

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = buildRows(stats, dimension).filter((r) => {
      if (onlyCached && r.cachedTokens <= 0 && r.cacheCreationTokens <= 0) return false;
      if (q && !r.name.toLowerCase().includes(q) && !r.subtitle.toLowerCase().includes(q)) return false;
      return true;
    });
    list.sort((a, b) => {
      const av = a[sortBy];
      const bv = b[sortBy];
      if (typeof av === "string" || typeof bv === "string") {
        const cmp = String(av).localeCompare(String(bv));
        return sortDir === "asc" ? cmp : -cmp;
      }
      return sortDir === "asc" ? (av || 0) - (bv || 0) : (bv || 0) - (av || 0);
    });
    return list;
  }, [stats, dimension, search, onlyCached, sortBy, sortDir]);

  const toggleSort = (col) => {
    if (sortBy === col) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortBy(col);
      setSortDir(col === "name" ? "asc" : "desc");
    }
  };

  const sortIndicator = (col) => (sortBy === col ? (sortDir === "desc" ? " ↓" : " ↑") : "");

  const summaryCards = [
    { label: "Cache Read Tokens", value: fmt(totalCached), tone: "text-info", note: "Prompt cache hits" },
    { label: "Cache Hit Rate", value: `${overallHitRate.toFixed(1)}%${overallWarn ? " ⚠" : ""}`, tone: overallWarn ? "text-warning" : "text-success", note: overallWarn ? "Below warning threshold" : "Share of total input" },
    { label: "Cache Write Tokens", value: fmt(totalCacheCreate), tone: "text-warning", note: "cache_creation_input_tokens" },
    { label: "Uncached Input", value: fmt(totalUncached), tone: "text-primary", note: "Billed at full input rate" },
    { label: "Prompt Cache Saved", value: fmtCost(savings?.net ?? stats?.totalPromptCacheSavings ?? 0), tone: unamortized ? "text-warning" : "text-success", note: `${unamortized ? "Not yet amortized" : "Net savings"}${pricingFallback ? " · pricing fallback" : ""} · ${fmt(totalInput)} input · ${fmt(stats?.totalRequests || 0)} reqs` },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {error && (
        <div className="rounded-lg border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger">
          {error}
        </div>
      )}

      {/* Prompt Cache KPI summary + composition bar */}
      {loading && !stats ? (
        <div className="py-10 text-center text-sm text-muted-foreground">Loading cache statistics...</div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="grid min-w-0 grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-5">
            {summaryCards.map((c) => (
              <Card key={c.label} padding="sm" className="flex min-w-0 flex-col gap-1 last:col-span-2 md:last:col-span-1">
                <span className="text-[13px] text-muted-foreground">{c.label}</span>
                <span className={`truncate text-xl font-semibold tracking-tight tabular-nums ${c.tone || ""}`} title={c.value}>
                  {c.value}
                </span>
                <span className="text-[11px] text-muted-foreground">{c.note}</span>
              </Card>
            ))}
          </div>

          <Card padding="sm" className="min-w-0">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-foreground">Input Token Composition</span>
              <div className="flex flex-wrap items-center gap-4 tabular-nums text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-info" />
                  Cache Read {overallHitRate.toFixed(1)}%
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-warning" />
                  Cache Write {createRate.toFixed(1)}%
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-primary/50" />
                  Uncached {uncachedRate.toFixed(1)}%
                </span>
              </div>
            </div>
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
              {totalInput > 0 && (
                <>
                  {totalCached > 0 && (
                    <div
                      className="h-full bg-info transition-all"
                      style={{ width: `${overallHitRate}%` }}
                      title={`Cache Read: ${fmt(totalCached)} (${overallHitRate.toFixed(1)}%)`}
                    />
                  )}
                  {totalCacheCreate > 0 && (
                    <div
                      className="h-full bg-warning transition-all"
                      style={{ width: `${createRate}%` }}
                      title={`Cache Write: ${fmt(totalCacheCreate)} (${createRate.toFixed(1)}%)`}
                    />
                  )}
                  {totalUncached > 0 && (
                    <div
                      className="h-full bg-primary/50 transition-all"
                      style={{ width: `${uncachedRate}%` }}
                      title={`Uncached Input: ${fmt(totalUncached)} (${uncachedRate.toFixed(1)}%)`}
                    />
                  )}
                </>
              )}
            </div>
          </Card>
        </div>
      )}

      {/* Cache diagnostics (marker budget overflow etc.) */}
      <Card title="Cache Diagnostics" subtitle={`Skipped cache-marker reasons in this window (${fmt(diagnostics?.total || 0)} events)`} padding="sm" className="min-w-0">
        {Object.keys(diagnostics?.byEvent || {}).length === 0 ? (
          <div className="py-2 text-xs text-muted-foreground">No cache diagnostic events in this window.</div>
        ) : (
          <div className="flex flex-wrap gap-3">
            {Object.entries(diagnostics.byEvent).map(([event, count]) => (
              <div key={event} className="rounded-md border border-border px-3 py-1.5 text-xs">
                <span className="font-medium text-foreground">{event}</span>
                <span className="ml-2 tabular-nums text-muted-foreground">{fmt(count)}</span>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Detailed breakdown table */}
      <Card
        title="Cache Breakdown"
        subtitle="Prompt cache read, write, and hit rate across dimensions"
        padding="sm"
        className="min-w-0"
        action={
          <SegmentedControl
            size="sm"
            value={dimension}
            onChange={setDimension}
            options={DIMENSIONS}
          />
        }
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <Input
            placeholder="Filter by name or provider..."
            icon="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full sm:w-64"
          />
          <Toggle
            size="sm"
            checked={onlyCached}
            onChange={setOnlyCached}
            label="Cached > 0 only"
          />
        </div>

        <div className="max-h-[420px] overflow-auto rounded-lg border border-border">
          <table className="w-full min-w-[760px] border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-card shadow-[0_1px_0_0_var(--border)]">
              <tr className="text-muted-foreground">
                <th className="cursor-pointer px-3 py-2 text-left font-medium hover:text-foreground" onClick={() => toggleSort("name")}>
                  Name{sortIndicator("name")}
                </th>
                <th className="cursor-pointer px-3 py-2 text-right font-medium hover:text-foreground" onClick={() => toggleSort("requests")}>
                  Requests{sortIndicator("requests")}
                </th>
                <th className="cursor-pointer px-3 py-2 text-right font-medium hover:text-foreground" onClick={() => toggleSort("promptTokens")}>
                  Total Input{sortIndicator("promptTokens")}
                </th>
                <th className="cursor-pointer px-3 py-2 text-right font-medium hover:text-foreground" onClick={() => toggleSort("cachedTokens")}>
                  Cache Read{sortIndicator("cachedTokens")}
                </th>
                <th className="cursor-pointer px-3 py-2 text-right font-medium hover:text-foreground" onClick={() => toggleSort("cacheCreationTokens")}>
                  Cache Write{sortIndicator("cacheCreationTokens")}
                </th>
                <th className="cursor-pointer px-3 py-2 text-right font-medium hover:text-foreground" onClick={() => toggleSort("uncachedInput")}>
                  Uncached{sortIndicator("uncachedInput")}
                </th>
                <th className="cursor-pointer px-3 py-2 text-right font-medium hover:text-foreground" onClick={() => toggleSort("hitRate")}>
                  Hit Rate{sortIndicator("hitRate")}
                </th>
                <th className="cursor-pointer px-3 py-2 text-right font-medium hover:text-foreground" onClick={() => toggleSort("cost")}>
                  Est. Cost{sortIndicator("cost")}
                </th>
                <th className="cursor-pointer px-3 py-2 text-right font-medium hover:text-foreground" onClick={() => toggleSort("promptCacheSavings")}>
                  Cache Saved{sortIndicator("promptCacheSavings")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-3 py-8 text-center text-sm text-muted-foreground">
                    No matching cache records for this period.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.key} className="hover:bg-muted/40">
                    <td className="max-w-[260px] px-3 py-2">
                      <div className="truncate font-medium text-foreground" title={r.name}>{r.name}</div>
                      {r.subtitle && (
                        <div className="truncate text-[11px] text-muted-foreground" title={r.subtitle}>{r.subtitle}</div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{fmt(r.requests)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmt(r.promptTokens)}</td>
                    <td className="px-3 py-2 text-right font-medium tabular-nums text-info">
                      {r.cachedTokens > 0 ? fmt(r.cachedTokens) : "—"}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-warning">
                      {r.cacheCreationTokens > 0 ? fmt(r.cacheCreationTokens) : "—"}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{fmt(r.uncachedInput)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      <div className="inline-flex items-center justify-end gap-2">
                        <span className="h-1.5 w-14 overflow-hidden rounded-full bg-muted">
                          <span
                            className="block h-full bg-info"
                            style={{ width: `${Math.min(100, Math.max(0, r.hitRate))}%` }}
                          />
                        </span>
                        <span className={`w-11 text-right font-medium ${r.hitWarn ? "text-warning" : ""}`}>{r.hitRate.toFixed(1)}%{r.hitWarn ? " ⚠" : ""}</span>
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{fmtCost(r.cost)}</td>
                    <td className="px-3 py-2 text-right font-medium tabular-nums text-success">
                      {r.promptCacheSavings !== 0 ? fmtCost(r.promptCacheSavings) : "—"}
                      {(r.unamortized || r.pricingFallback) && (
                        <span className="ml-1 text-[10px] text-warning">{r.unamortized ? "unamortized" : "fallback"}</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Cached tokens over time */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium text-foreground">Cached Tokens Over Time</span>
          <SegmentedControl
            size="sm"
            value={chartDim}
            onChange={setChartDim}
            options={CHART_DIMS}
          />
        </div>
        <UsageLinesChart
          key={`${chartDim}-cached`}
          period={period}
          dim={chartDim}
          defaultMode="cached"
          title={`Cached Tokens by ${CHART_DIMS.find((d) => d.value === chartDim)?.label || "Model"}`}
        />
      </div>

      {/* Response Cache telemetry + controls */}
      <ResponseCacheCard period={period} />
    </div>
  );
}

CacheTab.propTypes = {
  period: PropTypes.string.isRequired,
};
