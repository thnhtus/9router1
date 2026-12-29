"use client";

import PropTypes from "prop-types";
import Card from "@/shared/components/Card";
import { formatNumber } from "@/i18n/format";

const fmt = (n) => formatNumber(n || 0);
const fmtCost = (n) => `$${(n || 0).toFixed(2)}`;

export default function OverviewCards({ stats }) {
  const promptTotal = stats.totalPromptTokens || 0;
  const cachedTotal = stats.totalCachedTokens || 0;
  const cacheCreateTotal = stats.totalCacheCreationTokens || 0;
  const hitRate = stats.hitRate?.value !== undefined ? stats.hitRate.value * 100 : (promptTotal > 0 ? (cachedTotal / promptTotal) * 100 : 0);
  const warn = stats.hitRate?.warn === true;
  const savings = stats.savings;
  const cacheNote = `${hitRate.toFixed(1)}% of input${cacheCreateTotal > 0 ? ` · +${fmt(cacheCreateTotal)} write` : ""}${warn ? " · ⚠ low hit rate" : ""}`;

  const items = [
    { label: "Total Requests", value: fmt(stats.totalRequests) },
    { label: "Total Input Tokens", value: fmt(stats.totalPromptTokens), tone: "text-primary" },
    { label: "Cached Tokens", value: fmt(stats.totalCachedTokens), tone: warn ? "text-warning" : "text-info", note: cacheNote },
    { label: "Output Tokens", value: fmt(stats.totalCompletionTokens), tone: "text-success" },
    { label: "Cache Saved", value: `~${fmtCost(savings?.net ?? stats.totalPromptCacheSavings ?? 0)}`, tone: (savings?.unamortized ? "text-warning" : "text-success"), note: savings?.unamortized ? "Not yet amortized" : (savings?.pricingFallback ? "Est. pricing fallback" : "Estimated net savings") },
    { label: "Est. Cost", value: `~${fmtCost(stats.totalCost)}`, tone: "text-warning", note: "Estimated, not actual billing" },
  ];

  return (
    <div className="grid min-w-0 grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-5">
      {items.map(({ label, value, tone, note }) => (
        <Card key={label} padding="sm" className="flex min-w-0 flex-col gap-1 last:col-span-2 md:last:col-span-1">
          <span className="text-[13px] text-muted-foreground">{label}</span>
          <span className={`truncate text-xl font-semibold tracking-tight tabular-nums ${tone || ""}`} title={value}>{value}</span>
          {note && <span className="text-[11px] text-muted-foreground">{note}</span>}
        </Card>
      ))}
    </div>
  );
}

OverviewCards.propTypes = {
  stats: PropTypes.object.isRequired,
};
