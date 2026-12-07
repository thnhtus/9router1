"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import PropTypes from "prop-types";
import { Card, Toggle, Input, Button } from "@/shared/components";

const fmtNum = (n) => new Intl.NumberFormat().format(n || 0);

function fmtBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

export default function ResponseCacheCard({ showUsageLink = false }) {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState("");

  const [ttlSec, setTtlSec] = useState("300");
  const [maxEntries, setMaxEntries] = useState("200");
  const [maxBodyKb, setMaxBodyKb] = useState("2048");

  const syncForm = useCallback((data) => {
    setTtlSec(String(Math.max(1, Math.round((data.ttlMs || 300000) / 1000))));
    setMaxEntries(String(data.maxEntries || 200));
    setMaxBodyKb(String(Math.max(1, Math.round((data.maxBodyBytes || 2097152) / 1024))));
  }, []);

  const fetchStats = useCallback(async () => {
    setError("");
    try {
      const res = await fetch("/api/response-cache", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setStats(data);
      syncForm(data);
    } catch (err) {
      setError(err.message || "Failed to load response cache stats");
    } finally {
      setLoading(false);
    }
  }, [syncForm]);

  useEffect(() => {
    fetchStats();
  }, [fetchStats]);

  const patchPolicy = async (payload) => {
    setSaving(true);
    setError("");
    setSavedNotice(false);
    try {
      const res = await fetch("/api/response-cache", {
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

  const handleToggle = (nextEnabled) => {
    patchPolicy({ enabled: nextEnabled });
  };

  const handleSaveConfig = () => {
    const nextTtlMs = Math.min(86400, Math.max(1, Number(ttlSec) || 300)) * 1000;
    const nextMaxEntries = Math.min(10000, Math.max(1, Math.trunc(Number(maxEntries) || 200)));
    const nextMaxBodyBytes = Math.min(51200, Math.max(1, Number(maxBodyKb) || 2048)) * 1024;
    patchPolicy({
      ttlMs: nextTtlMs,
      maxEntries: nextMaxEntries,
      maxBodyBytes: nextMaxBodyBytes,
    });
  };

  const handleClear = async () => {
    setClearing(true);
    setError("");
    try {
      const res = await fetch("/api/response-cache", { method: "DELETE" });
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
  const dirty =
    stats !== null &&
    (Number(ttlSec) !== currentTtlSec ||
      Number(maxEntries) !== currentMaxEntries ||
      Number(maxBodyKb) !== currentMaxBodyKb);

  const metrics = [
    { label: "Hits", value: fmtNum(stats?.hits), tone: "text-success" },
    { label: "Misses", value: fmtNum(stats?.misses) },
    { label: "Hit Rate", value: `${((stats?.hitRate || 0) * 100).toFixed(1)}%`, tone: "text-info" },
    { label: "Bypasses", value: fmtNum(stats?.bypasses) },
    { label: "Evictions", value: fmtNum(stats?.evictions) },
    { label: "Entries", value: `${fmtNum(stats?.size)} / ${fmtNum(stats?.maxEntries || 200)}` },
    { label: "Memory", value: fmtBytes(stats?.totalBytes) },
  ];

  return (
    <Card
      title="Response Cache (In-Memory)"
      subtitle="Opt-in fail-open cache for identical non-streaming, non-tool requests"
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
            onChange={handleToggle}
            aria-label="Toggle in-memory response cache"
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
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
            {metrics.map((m) => (
              <div key={m.label} className="rounded-lg border border-border bg-muted/40 px-3 py-2">
                <div className="text-[11px] text-muted-foreground">{m.label}</div>
                <div className={`mt-0.5 text-base font-semibold tabular-nums ${m.tone || "text-foreground"}`}>
                  {m.value}
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-end gap-3 border-t border-border pt-3">
            <Input
              label="TTL (seconds)"
              type="number"
              min="1"
              max="86400"
              value={ttlSec}
              onChange={(e) => setTtlSec(e.target.value)}
              className="w-32"
            />
            <Input
              label="Max Entries"
              type="number"
              min="1"
              max="10000"
              value={maxEntries}
              onChange={(e) => setMaxEntries(e.target.value)}
              className="w-32"
            />
            <Input
              label="Max Body (KB)"
              type="number"
              min="1"
              max="51200"
              value={maxBodyKb}
              onChange={(e) => setMaxBodyKb(e.target.value)}
              className="w-32"
            />
            <div className="flex items-center gap-2 sm:ml-auto">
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
                disabled={clearing || (!stats?.size && !stats?.hits && !stats?.misses)}
                loading={clearing}
              >
                Clear Cache
              </Button>
            </div>
          </div>

          <p className="text-xs text-muted-foreground">
            Caches only non-streaming, non-tool 2xx responses in process memory (<code className="font-mono">x-9router-cache: hit</code>).
            Provider prompt caching (<code className="font-mono">cached_tokens</code>) continues to operate independently.
          </p>
        </div>
      )}
    </Card>
  );
}

ResponseCacheCard.propTypes = {
  showUsageLink: PropTypes.bool,
};
