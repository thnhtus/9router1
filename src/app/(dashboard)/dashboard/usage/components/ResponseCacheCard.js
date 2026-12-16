"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import PropTypes from "prop-types";
import { Card, Toggle, Input, Button, SegmentedControl } from "@/shared/components";
import ResponseCacheInspector from "./ResponseCacheInspector";
import { formatNumber } from "@/i18n/format";

const fmtNum = (n) => formatNumber(n || 0);
const fmtCost = (n) => `$${(n || 0).toFixed((n || 0) >= 1 ? 2 : 4)}`;

function fmtBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

export default function ResponseCacheCard({ showUsageLink = false, period = "all" }) {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [showInspector, setShowInspector] = useState(false);
  const [error, setError] = useState("");

  const [ttlSec, setTtlSec] = useState("300");
  const [maxEntries, setMaxEntries] = useState("200");
  const [maxBodyKb, setMaxBodyKb] = useState("2048");
  const [maxDiskMb, setMaxDiskMb] = useState("50");
  const [ignoreFieldsText, setIgnoreFieldsText] = useState("user, metadata, prompt_cache_key");
  const [maskPatternsText, setMaskPatternsText] = useState("");
  const [semanticThreshold, setSemanticThreshold] = useState("0.92");
  const [redisUrlInput, setRedisUrlInput] = useState("");
  const [routeRulesText, setRouteRulesText] = useState("[]");
  const [promptCacheOverridesText, setPromptCacheOverridesText] = useState("{}");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const scopeWarning = (() => {
    switch (stats?.cacheScope) {
      case "per-model":
        return { tone: "text-warning", text: "Entries are shared across accounts for the same model." };
      case "cross-provider":
        return { tone: "text-warning", text: "Entries are shared across accounts and providers. Only use when the same model answers through multiple providers." };
      case "global":
        return { tone: "text-destructive", text: "Entries are shared across accounts, providers AND models. A request can be answered by a different model's cached response." };
      default:
        return null;
    }
  })();

  const syncForm = useCallback((data) => {
    setTtlSec(String(Math.max(1, Math.round((data.ttlMs || 300000) / 1000))));
    setMaxEntries(String(data.maxEntries || 200));
    setMaxBodyKb(String(Math.max(1, Math.round((data.maxBodyBytes || 2097152) / 1024))));
    setMaxDiskMb(String(Math.max(1, Math.round((data.maxDiskBytes || 52428800) / (1024 * 1024)))));
    setIgnoreFieldsText(Array.isArray(data.ignoreFields) ? data.ignoreFields.join(", ") : "user, metadata, prompt_cache_key");
    setMaskPatternsText(Array.isArray(data.maskPatterns) ? data.maskPatterns.join(", ") : "");
    setSemanticThreshold(String(data.semanticThreshold ?? 0.92));
    setRouteRulesText(JSON.stringify(Array.isArray(data.routeRules) ? data.routeRules : [], null, 2));
    setPromptCacheOverridesText(JSON.stringify(data.promptCacheProviderOverrides || {}, null, 2));
  }, []);

  const fetchStats = useCallback(async () => {
    setError("");
    try {
      const res = await fetch(`/api/response-cache?period=${encodeURIComponent(period || "all")}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setStats(data);
      syncForm(data);
    } catch (err) {
      setError(err.message || "Failed to load response cache stats");
    } finally {
      setLoading(false);
    }
  }, [syncForm, period]);

  useEffect(() => {
    let active = true;
    fetch(`/api/response-cache?period=${encodeURIComponent(period || "all")}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        if (!active) return;
        setStats(data);
        syncForm(data);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err.message || "Failed to load response cache stats");
        setLoading(false);
      });
    return () => { active = false; };
  }, [syncForm, period]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      fetchStats();
    }, 5000);
    return () => clearInterval(id);
  }, [autoRefresh, fetchStats]);

  const patchPolicy = async (payload) => {
    setSaving(true);
    setError("");
    setSavedNotice(false);
    try {
      const res = await fetch(`/api/response-cache?period=${encodeURIComponent(period || "all")}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setStats(data);
      syncForm(data);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err.message || "Failed to update response cache");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveConfig = () => {
    const nextTtlMs = Math.min(86400, Math.max(1, Number(ttlSec) || 300)) * 1000;
    const nextMaxEntries = Math.min(10000, Math.max(1, Math.trunc(Number(maxEntries) || 200)));
    const nextMaxBodyBytes = Math.min(51200, Math.max(1, Number(maxBodyKb) || 2048)) * 1024;
    const nextMaxDiskBytes = Math.min(512, Math.max(1, Number(maxDiskMb) || 50)) * 1024 * 1024;
    const nextIgnoreFields = ignoreFieldsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const nextMaskPatterns = maskPatternsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const nextSemanticThreshold = Math.min(0.99, Math.max(0.5, Number(semanticThreshold) || 0.92));
    let nextRouteRules;
    try {
      const parsed = JSON.parse(routeRulesText || "[]");
      if (!Array.isArray(parsed)) throw new Error("Route rules must be a JSON array");
      nextRouteRules = parsed;
    } catch (err) {
      setError(err.message || "Invalid Route Rules JSON");
      return;
    }
    let nextPromptCacheOverrides;
    try {
      const parsed = JSON.parse(promptCacheOverridesText || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Prompt Cache Overrides must be a JSON object");
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v !== "boolean") throw new Error(`Prompt Cache Overrides: "${k}" must be true or false`);
      }
      nextPromptCacheOverrides = parsed;
    } catch (err) {
      setError(err.message || "Invalid Prompt Cache Overrides JSON");
      return;
    }
    const payload = {
      ttlMs: nextTtlMs,
      maxEntries: nextMaxEntries,
      maxBodyBytes: nextMaxBodyBytes,
      maxDiskBytes: nextMaxDiskBytes,
      ignoreFields: nextIgnoreFields,
      maskPatterns: nextMaskPatterns,
      semanticThreshold: nextSemanticThreshold,
      routeRules: nextRouteRules,
      promptCacheProviderOverrides: nextPromptCacheOverrides,
    };
    if (redisUrlInput.trim()) payload.redisUrl = redisUrlInput.trim();
    patchPolicy(payload);
  };

  const handleClear = async () => {
    setClearing(true);
    setError("");
    try {
      const res = await fetch(`/api/response-cache?period=${encodeURIComponent(period || "all")}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setStats(data);
    } catch (err) {
      setError(err.message || "Failed to clear cache");
    } finally {
      setClearing(false);
    }
  };

  const enabled = Boolean(stats?.enabled);
  const currentTtlSec = stats ? Math.max(1, Math.round((stats.ttlMs || 300000) / 1000)) : 300;
  const currentMaxEntries = stats?.maxEntries || 200;
  const currentMaxBodyKb = stats ? Math.max(1, Math.round((stats.maxBodyBytes || 2097152) / 1024)) : 2048;
  const currentMaxDiskMb = stats ? Math.max(1, Math.round((stats.maxDiskBytes || 52428800) / (1024 * 1024))) : 50;
  const currentIgnoreStr = Array.isArray(stats?.ignoreFields) ? stats.ignoreFields.join(", ") : "user, metadata, prompt_cache_key";
  const currentMaskStr = Array.isArray(stats?.maskPatterns) ? stats.maskPatterns.join(", ") : "";
  const currentThreshold = Number(stats?.semanticThreshold ?? 0.92);
  const currentRulesStr = JSON.stringify(Array.isArray(stats?.routeRules) ? stats.routeRules : [], null, 2);
  const dirty =
    stats !== null &&
    (Number(ttlSec) !== currentTtlSec ||
      Number(maxEntries) !== currentMaxEntries ||
      Number(maxBodyKb) !== currentMaxBodyKb ||
      Number(maxDiskMb) !== currentMaxDiskMb ||
      ignoreFieldsText.trim() !== currentIgnoreStr ||
      maskPatternsText.trim() !== currentMaskStr ||
      Number(semanticThreshold) !== currentThreshold ||
      routeRulesText.trim() !== currentRulesStr.trim() ||
      Boolean(redisUrlInput.trim()));

  const savedTokensTotal = (stats?.savedPromptTokens || 0) + (stats?.savedCompletionTokens || 0);
  const metrics = [
    { label: "Hits (L1 / L2)", value: `${fmtNum(stats?.hits)}`, sub: `${fmtNum(stats?.l1Hits)} / ${fmtNum(stats?.l2Hits)}`, tone: "text-success" },
    { label: "Misses", value: fmtNum(stats?.misses) },
    { label: "Hit Rate", value: `${((stats?.hitRate || 0) * 100).toFixed(1)}%`, tone: "text-info" },
    { label: "Singleflight", value: fmtNum(stats?.singleflightJoined), sub: "joined" },
    { label: "Entries (L1 / L2)", value: `${fmtNum(stats?.size)} / ${fmtNum(stats?.l2Size)}`, sub: `cap ${fmtNum(stats?.maxEntries || 200)}` },
    { label: "RAM / Disk", value: fmtBytes(stats?.totalBytes), sub: stats?.l2RawBytes > stats?.l2Bytes ? `L2 ${fmtBytes(stats?.l2Bytes)} (${Math.round((1 - stats.l2Bytes / stats.l2RawBytes) * 100)}% saved)` : `L2 ${fmtBytes(stats?.l2Bytes)}` },
    { label: "Tokens Saved", value: fmtNum(savedTokensTotal), sub: `${fmtNum(stats?.savedPromptTokens)} in · ${fmtNum(stats?.savedCompletionTokens)} out`, tone: "text-primary" },
    { label: "Est. $ Saved", value: fmtCost(stats?.savedCost), tone: "text-warning" },
  ];

  return (
    <Card
      title="Response Cache v3 (L1 RAM + L2 SQLite)"
      subtitle="Opt-in fail-open cache with SSE replay, Singleflight coalescing, L2 gzip persistence, and selective invalidation"
      icon="bolt"
      padding="sm"
      action={
        <div className="flex items-center gap-3">
          {showUsageLink && (
            <Link href="/dashboard/usage?tab=cache" className="text-xs text-primary underline hover:opacity-80">
              Cache Analytics
            </Link>
          )}
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
              enabled ? "bg-success/15 text-success" : "bg-muted text-muted-foreground"
            }`}
          >
            {enabled ? "Enabled" : "Disabled"}
          </span>
          <Toggle
            checked={enabled}
            disabled={loading || saving}
            onChange={(v) => patchPolicy({ enabled: v })}
            aria-label="Toggle response cache"
          />
        </div>
      }
    >
      {error && (
        <div className="mb-3 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
          {error}
        </div>
      )}

      {loading ? (
        <div className="py-8 text-center text-sm text-muted-foreground">Loading response cache stats...</div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
            {metrics.map((m) => (
              <div key={m.label} className="rounded-lg border border-border bg-muted/40 px-3 py-2">
                <div className="text-[11px] text-muted-foreground">{m.label}</div>
                <div className={`mt-0.5 text-base font-semibold tabular-nums ${m.tone || "text-foreground"}`}>
                  {m.value}
                </div>
                {m.sub && <div className="truncate text-[10px] text-muted-foreground tabular-nums">{m.sub}</div>}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-6 border-t border-border pt-3">
            <Toggle
              size="sm"
              checked={Boolean(stats?.streamEnabled)}
              disabled={saving}
              onChange={(v) => patchPolicy({ streamEnabled: v })}
              label="Streaming Replay"
              description="Cache & replay non-tool SSE streams"
            />
            <Toggle
              size="sm"
              checked={Boolean(stats?.singleflightEnabled)}
              disabled={saving}
              onChange={(v) => patchPolicy({ singleflightEnabled: v })}
              label="Singleflight"
              description="Coalesce concurrent identical misses"
            />
            <Toggle
              size="sm"
              checked={Boolean(stats?.l2Enabled)}
              disabled={saving}
              onChange={(v) => patchPolicy({ l2Enabled: v })}
              label="SQLite L2"
              description="Persist cache across restarts"
            />
            <Toggle
              size="sm"
              checked={stats?.compressL2 !== false}
              disabled={saving}
              onChange={(v) => patchPolicy({ compressL2: v })}
              label="L2 Compression"
              description="Gzip L2 bodies on disk"
            />
            <Toggle
              size="sm"
              checked={Boolean(stats?.allowToolRequests)}
              disabled={saving}
              onChange={(v) => patchPolicy({ allowToolRequests: v })}
              label="Cache Tool Requests"
              description="Cache text replies on static tool schemas"
            />
            <Toggle
              size="sm"
              checked={stats?.autoPromptCache !== false}
              disabled={saving}
              onChange={(v) => patchPolicy({ autoPromptCache: v })}
              label="Auto Prompt Cache"
              description="Auto-anchor cache_control & prompt_cache_key"
            />
            <Input
              label="Prompt Cache Overrides (JSON)"
              type="text"
              value={promptCacheOverridesText}
              onChange={(e) => setPromptCacheOverridesText(e.target.value)}
              hint='Per-provider on/off, wins over the global toggle, e.g. {"anthropic": false}'
              className="min-w-[220px] flex-1"
            />
            <Toggle
              size="sm"
              checked={Boolean(stats?.semanticEnabled)}
              disabled={saving}
              onChange={(v) => patchPolicy({ semanticEnabled: v })}
              label="Semantic Cache"
              description="Cosine similarity match on exact miss"
            />
            <Toggle
              size="sm"
              checked={autoRefresh}
              onChange={setAutoRefresh}
              label="Auto-refresh"
              description="Poll telemetry every 5s"
            />
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-foreground">L2 Backend</span>
              <SegmentedControl
                size="sm"
                value={stats?.l2Backend || "sqlite"}
                onChange={(v) => patchPolicy({ l2Backend: v })}
                options={[
                  { value: "sqlite", label: "SQLite" },
                  { value: "redis", label: "Redis" },
                ]}
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-foreground">Cache Scope</span>
              <SegmentedControl
                size="sm"
                value={stats?.cacheScope || "per-identity"}
                onChange={(v) => patchPolicy({ cacheScope: v })}
                options={[
                  { value: "per-identity", label: "Per Identity" },
                  { value: "per-model", label: "Per Model" },
                  { value: "cross-provider", label: "Cross Provider" },
                  { value: "global", label: "Global" },
                ]}
              />
              {scopeWarning && (
                <p className={`text-[11px] ${scopeWarning.tone}`}>{scopeWarning.text}</p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3 border-t border-border pt-3">
            <Input
              label="TTL (seconds)"
              type="number"
              min="1"
              max="86400"
              value={ttlSec}
              onChange={(e) => setTtlSec(e.target.value)}
              className="w-28"
            />
            <Input
              label="Max Entries (L1)"
              type="number"
              min="1"
              max="10000"
              value={maxEntries}
              onChange={(e) => setMaxEntries(e.target.value)}
              className="w-28"
            />
            <Input
              label="Max Body (KB)"
              type="number"
              min="1"
              max="51200"
              value={maxBodyKb}
              onChange={(e) => setMaxBodyKb(e.target.value)}
              className="w-28"
            />
            <Input
              label="Max Disk (MB)"
              type="number"
              min="1"
              max="512"
              value={maxDiskMb}
              onChange={(e) => setMaxDiskMb(e.target.value)}
              className="w-28"
            />
            <Input
              label="Ignore Fields (key norm.)"
              type="text"
              value={ignoreFieldsText}
              onChange={(e) => setIgnoreFieldsText(e.target.value)}
              className="min-w-[200px] flex-1"
            />
            <div className="flex items-center gap-2 sm:ml-auto">
              <Button size="sm" variant="outline" onClick={() => setShowAdvanced((v) => !v)}>
                {showAdvanced ? "Hide Rules & Masks" : "Rules & Masks"}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setShowInspector((v) => !v)}>
                {showInspector ? "Hide Inspector" : "Inspect Entries"}
              </Button>
              <Button size="sm" variant="outline" onClick={fetchStats} disabled={saving || clearing}>
                Refresh
              </Button>
              <Button size="sm" variant="primary" onClick={handleSaveConfig} disabled={!dirty || saving} loading={saving}>
                {savedNotice ? "Saved" : "Save"}
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={handleClear}
                disabled={clearing || (!stats?.size && !stats?.l2Size && !stats?.hits && !stats?.misses)}
                loading={clearing}
              >
                Clear Cache
              </Button>
            </div>
          </div>

          <p className="text-xs text-muted-foreground">
            Supports <code className="font-mono">Cache-Control: no-cache</code> / <code className="font-mono">x-9router-cache-bypass: 1</code> and emits{" "}
            <code className="font-mono">x-9router-cache</code>, <code className="font-mono">x-9router-cache-layer</code>, <code className="font-mono">x-9router-cache-age</code>.
          </p>

          {showAdvanced && (
            <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex flex-wrap items-end gap-3">
                <Input
                  label="Mask Patterns (comma-sep: iso_timestamp, uuid, hex_id, or regex)"
                  type="text"
                  placeholder="iso_timestamp, uuid"
                  value={maskPatternsText}
                  onChange={(e) => setMaskPatternsText(e.target.value)}
                  className="min-w-[260px] flex-1"
                />
                <Input
                  label="Semantic Threshold (0.5–0.99)"
                  type="number"
                  step="0.01"
                  min="0.5"
                  max="0.99"
                  value={semanticThreshold}
                  onChange={(e) => setSemanticThreshold(e.target.value)}
                  className="w-40"
                />
                {stats?.l2Backend === "redis" && (
                  <Input
                    label={stats?.redisUrl ? "Redis URL (configured)" : "Redis URL (redis://...)"}
                    type="password"
                    placeholder="redis://127.0.0.1:6379"
                    value={redisUrlInput}
                    onChange={(e) => setRedisUrlInput(e.target.value)}
                    className="min-w-[220px] flex-1"
                  />
                )}
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-foreground">
                  Per-Route Cache Rules (JSON array: {`[{"match":{"model":"o3*"},"action":"bypass"}]`})
                </label>
                <textarea
                  rows={3}
                  value={routeRulesText}
                  onChange={(e) => setRouteRulesText(e.target.value)}
                  className="w-full rounded-md border border-border bg-card px-2.5 py-1.5 font-mono text-xs text-foreground"
                />
              </div>
            </div>
          )}

          {showInspector && (
            <ResponseCacheInspector onInvalidated={() => fetchStats()} />
          )}
        </div>
      )}
    </Card>
  );
}

ResponseCacheCard.propTypes = {
  showUsageLink: PropTypes.bool,
  period: PropTypes.string,
};
