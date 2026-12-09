"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { FREE_PROVIDERS, AI_PROVIDERS } from "@/shared/constants/providers";

// Keep providers without serviceKinds (default LLM) or with "llm" in serviceKinds
function isLLMProvider(id) {
  const p = AI_PROVIDERS[id];
  if (!p?.serviceKinds) return true;
  return p.serviceKinds.includes("llm");
}
import Card from "./Card";
import SegmentedControl from "./SegmentedControl";
import OverviewCards from "@/app/(dashboard)/dashboard/usage/components/OverviewCards";
const fmt = (n) => formatNumber(n || 0);
import dynamic from "next/dynamic";
import { formatNumber } from "@/i18n/format";
// Lazy-load: keeps recharts out of the initial bundle
const ProviderTopology = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/ProviderTopology"), { ssr: false });
const LiveQueue = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/LiveQueue"), { ssr: false });
const UsageCalendar = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/UsageCalendar"), { ssr: false });
const ProviderBarChart = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/ProviderBarChart"), { ssr: false });
const UsageLinesChart = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/UsageLinesChart"), { ssr: false });
const TopModelsChart = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/TopModelsChart"), { ssr: false });
const AgentsOverviewStrip = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/AgentsOverviewStrip"), { ssr: false });

function timeAgo(timestamp, now = Date.now()) {
  const diff = Math.max(0, Math.floor((now - new Date(timestamp)) / 1000));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function getRequestKey(r) {
  return `${r.timestamp || ""}|${r.model || ""}|${r.provider || ""}|${r.promptTokens || 0}|${r.completionTokens || 0}|${r.status || "ok"}`;
}

function buildRowKeys(requests) {
  const counts = new Map();
  return requests.map((r) => {
    const base = getRequestKey(r);
    const n = (counts.get(base) || 0) + 1;
    counts.set(base, n);
    return n === 1 ? base : `${base}#${n}`;
  });
}

function RecentRequests({ requests = [] }) {
  const [now, setNow] = useState(() => Date.now());
  const prevKeysRef = useRef(null);
  const timersRef = useRef(new Map());
  const [freshKeys, setFreshKeys] = useState(() => new Set());
  const hasRequests = requests.length > 0;

  // Single shared 1s ticker for relative timestamps instead of one interval per row
  useEffect(() => {
    if (!hasRequests) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasRequests]);

  const rowKeys = useMemo(() => buildRowKeys(requests), [requests]);

  // Highlight newly arrived rows after initial load without animating the first batch
  useEffect(() => {
    if (prevKeysRef.current === null) {
      if (rowKeys.length > 0) {
        prevKeysRef.current = new Set(rowKeys);
      }
      return;
    }

    const added = rowKeys.filter((k) => !prevKeysRef.current.has(k));
    prevKeysRef.current = new Set(rowKeys);
    if (!added.length) return;

    setFreshKeys((prev) => {
      const next = new Set(prev);
      added.forEach((k) => next.add(k));
      return next;
    });

    added.forEach((k) => {
      const existing = timersRef.current.get(k);
      if (existing) clearTimeout(existing);
      const t = setTimeout(() => {
        timersRef.current.delete(k);
        setFreshKeys((prev) => {
          if (!prev.has(k)) return prev;
          const next = new Set(prev);
          next.delete(k);
          return next;
        });
      }, 1200);
      timersRef.current.set(k, t);
    });
  }, [rowKeys]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  return (
    <Card title="Recent Requests" className="flex h-[480px] min-w-0 flex-col overflow-hidden lg:h-auto" padding="sm">
      {!requests.length ? (
        <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm">No requests yet.</div>
      ) : (
        // Absolute scroller: rows don't grow the grid row, so height follows Provider topology
        <div className="relative flex-1"><div className="absolute inset-0 overflow-y-auto [scrollbar-gutter:stable]">
          <table className="w-full min-w-[300px] table-fixed border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-card">
              <tr className="border-b border-border">
                <th className="w-5 py-1.5 pl-1"><span className="sr-only">Status</span></th>
                <th className="py-1.5 pr-2 text-left font-medium text-muted-foreground">Model</th>
                <th className="w-[124px] py-1.5 text-right font-medium text-muted-foreground whitespace-nowrap">In / Out</th>
                <th className="w-[56px] py-1.5 pr-1 text-right font-medium text-muted-foreground whitespace-nowrap">When</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {requests.map((r, i) => {
                const ok = !r.status || r.status === "ok" || r.status === "success";
                const rowKey = rowKeys[i];
                const isFresh = freshKeys.has(rowKey);
                return (
                  <tr
                    key={rowKey}
                    className={`align-top transition-colors hover:bg-muted/40 ${isFresh ? "animate-recent-row" : ""}`}
                  >
                    <td className="py-2 pl-1">
                      <span title={ok ? "OK" : r.status} className={`mt-1 block size-1.5 rounded-full ${ok ? "bg-success" : "bg-danger"}`} />
                    </td>
                    <td className="min-w-0 py-2 pr-2" title={r.seat ? `${r.model} · ${r.seat}` : r.model}>
                      <div className="truncate font-mono text-foreground">{r.model}</div>
                      {r.seat && <div className="truncate text-[10px] leading-tight text-muted-foreground">{r.seat}</div>}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap tabular-nums">
                      <div>
                        <span className="font-semibold text-primary">{fmt(r.promptTokens)}</span>
                        <span className="text-muted-foreground"> / </span>
                        <span className="font-semibold text-success">{fmt(r.completionTokens)}</span>
                      </div>
                      {(r.cachedTokens > 0 || r.cacheCreationTokens > 0) && (
                        <div
                          className="text-[10px] leading-tight text-info tabular-nums"
                          title={`Cache Read: ${fmt(r.cachedTokens)}${r.cacheCreationTokens > 0 ? ` · Cache Write: ${fmt(r.cacheCreationTokens)}` : ""}`}
                        >
                          {r.cachedTokens > 0 && (
                            <>↻ {fmt(r.cachedTokens)}{r.promptTokens > 0 ? ` (${Math.round((r.cachedTokens / r.promptTokens) * 100)}%)` : ""}</>
                          )}
                          {r.cacheCreationTokens > 0 && (
                            <>{r.cachedTokens > 0 ? " · " : ""}+{fmt(r.cacheCreationTokens)}</>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-1 text-right text-muted-foreground whitespace-nowrap tabular-nums">
                      {timeAgo(r.timestamp, now)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div></div>
      )}
    </Card>
  );
}

const TABLE_OPTIONS = [
  { value: "model", label: "Usage by Model" },
  { value: "account", label: "Usage by Account" },
  { value: "apiKey", label: "Usage by API Key" },
  { value: "endpoint", label: "Usage by Endpoint" },
  { value: "agent", label: "Usage by Rig / Seat" },
];

const PERIODS = [
  { value: "today", label: "Today" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "60d", label: "60D" },
  { value: "all", label: "All" },
];

export default function UsageStats({ period: periodProp, setPeriod: setPeriodProp, hidePeriodSelector = false } = {}) {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [fetching, setFetching] = useState(false);
  const [tableView, setTableView] = useState("model");
  const [providers, setProviders] = useState([]);
  const [periodLocal, setPeriodLocal] = useState("today");
  const isInitialLoad = useRef(true);
  const hasLoadedStats = useRef(false);
  const period = periodProp ?? periodLocal;
  const setPeriod = setPeriodProp ?? setPeriodLocal;

  // Fetch connected providers once, deduplicate by provider type
  // Always include noAuth free providers (e.g. opencode) regardless of connections
  useEffect(() => {
    Promise.all([
      fetch("/api/providers").then((r) => r.ok ? r.json() : null),
      fetch("/api/provider-nodes").then((r) => r.ok ? r.json() : null),
    ])
      .then(([d, nodesData]) => {
        // Build node name lookup for custom providers
        const nodeNameMap = {};
        for (const node of (nodesData?.nodes || [])) {
          nodeNameMap[node.id] = node.name;
        }
        const seen = new Set();
        const unique = (d?.connections || []).filter((c) => {
          if (c.isActive === false) return false;
          if (!isLLMProvider(c.provider)) return false;
          if (AI_PROVIDERS[c.provider]?.hidden) return false;
          if (seen.has(c.provider)) return false;
          seen.add(c.provider);
          return true;
        }).map((c) => ({
          ...c,
          nodeName: nodeNameMap[c.provider] || null,
        }));
        const noAuthProviders = Object.values(FREE_PROVIDERS)
          .filter((p) => p.noAuth && !p.hidden && !seen.has(p.id) && isLLMProvider(p.id))
          .map((p) => ({ provider: p.id, name: p.name }));
        setProviders([...unique, ...noAuthProviders]);
      })
      .catch(() => {});
  }, []);

  // Fetch filtered stats via REST when period changes
  useEffect(() => {
    // First load: show full spinner; subsequent: show subtle fetching indicator
    if (isInitialLoad.current) {
      isInitialLoad.current = false;
      setLoading(true);
    } else {
      setFetching(true);
    }

    fetch(`/api/usage/stats?period=${period}`)
      .then((r) => r.ok ? r.json() : null)
      .then((data) => {
        if (data) {
          hasLoadedStats.current = true;
          setStats((prev) => ({ ...prev, ...data }));
        }
      })
      .catch(() => {})
      .finally(() => {
        setLoading(false);
        setFetching(false);
      });
  }, [period]);

  // SSE connection - real-time updates for activeRequests + recentRequests only
  useEffect(() => {
    const es = new EventSource("/api/usage/stream");

    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        // Always merge only real-time fields, never overwrite full stats from REST
        setStats((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            activeRequests: data.activeRequests,
            recentRequests: data.recentRequests,
            errorProvider: data.errorProvider,
            pending: data.pending,
            today: data.today,
          };
        });
        if (hasLoadedStats.current) setLoading(false);
      } catch (err) {
        console.error("[SSE CLIENT] parse error:", err);
      }
    };

    es.onerror = () => setLoading(false);

    return () => es.close();
  }, []);

  if (!stats && !loading) return <div className="py-12 text-center text-sm text-muted-foreground">Failed to load usage statistics.</div>;

  const spinner = (
    <div className="flex items-center justify-center py-12 text-muted-foreground">
      <span className="material-symbols-outlined text-[24px] animate-spin motion-reduce:animate-none" aria-label="Loading">progress_activity</span>
    </div>
  );

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {/* Period selector (hidden when controlled by parent) */}
      {!hidePeriodSelector && (
        <div className="flex w-full items-center gap-2 sm:w-auto sm:self-end">
          <SegmentedControl className="flex-1 sm:flex-none" value={period} onChange={setPeriod} options={PERIODS} disabled={fetching} />
          {fetching && (
            <span className="material-symbols-outlined text-[16px] text-muted-foreground animate-spin">progress_activity</span>
          )}
        </div>
      )}

      {/* Overview cards */}
      {loading ? spinner : <OverviewCards stats={stats} />}

      {/* Unified Agent & Workflow KPI strip */}
      {!loading && <AgentsOverviewStrip period={period} />}

      {/* Live queue: in-flight lanes + depth over the last 96s */}
      {!loading && (
        <LiveQueue
          activeRequests={stats.activeRequests || []}
          recentRequests={stats.recentRequests || []}
          last10Minutes={stats.last10Minutes || []}
          today={stats.today || {}}
          errorProvider={stats.errorProvider || ""}
        />
      )}

      {/* Provider topology + Recent Requests */}
      {loading ? spinner : (
        <div className="grid min-w-0 grid-cols-1 items-stretch gap-2 lg:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)]">
          <ProviderTopology
            providers={providers}
            activeRequests={stats.activeRequests || []}
            lastProvider={stats.recentRequests?.[0]?.provider || ""}
            errorProvider={stats.errorProvider || ""}
          />
          <RecentRequests requests={stats.recentRequests || []} />
        </div>
      )}

      {/* Activity: daily token calendar, always full history */}
      {loading ? spinner : <UsageCalendar />}

      {/* Provider and model breakdown charts */}
      {!loading && (stats.byProvider || stats.byModel) && (
        <div className="grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-2">
          <ProviderBarChart byProvider={stats.byProvider} />
          <TopModelsChart byModel={stats.byModel} />
        </div>
      )}

      {/* Usage breakdown line chart with dropdown selector */}
      <div className="flex flex-col gap-3">
        <select
          value={tableView}
          aria-label="Group usage by"
          onChange={(e) => setTableView(e.target.value)}
          className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 sm:w-auto sm:self-start"
          style={{ colorScheme: 'auto' }}
        >
          {TABLE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
        {!loading && (
          <UsageLinesChart
            key={tableView}
            period={period}
            dim={tableView}
            title={TABLE_OPTIONS.find((o) => o.value === tableView).label}
          />
        )}
      </div>
    </div>
  );
}
