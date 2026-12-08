"use client";

import { useState, useEffect, useCallback } from "react";
import PropTypes from "prop-types";
import { Input, Button, SegmentedControl } from "@/shared/components";
import { formatNumber } from "@/i18n/format";

function fmtBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtTtlLeft(expiresAt) {
  const sec = Math.max(0, Math.floor((Number(expiresAt) - Date.now()) / 1000));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${sec % 60}s`;
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
}

export default function ResponseCacheInspector({ onInvalidated }) {
  const [entries, setEntries] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [layer, setLayer] = useState("all");

  const loadEntries = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: "50", layer });
      if (search.trim()) params.set("q", search.trim());
      const res = await fetch(`/api/response-cache/entries?${params.toString()}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setEntries(Array.isArray(data.entries) ? data.entries : []);
      setTotal(Number(data.total) || 0);
    } catch (err) {
      setError(err.message || "Failed to load cache entries");
    } finally {
      setLoading(false);
    }
  }, [search, layer]);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ limit: "50", layer });
    if (search.trim()) params.set("q", search.trim());
    fetch(`/api/response-cache/entries?${params.toString()}`, { cache: "no-store" })
      .then((res) => res.json().then((data) => ({ ok: res.ok, status: res.status, data })))
      .then(({ ok, status, data }) => {
        if (!active) return;
        if (!ok) throw new Error(data?.error || `HTTP ${status}`);
        setEntries(Array.isArray(data.entries) ? data.entries : []);
        setTotal(Number(data.total) || 0);
        setError("");
      })
      .catch((err) => {
        if (!active) return;
        setError(err.message || "Failed to load cache entries");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [search, layer]);

  const handleInvalidate = async (filter, label) => {
    setBusyKey(label);
    setError("");
    try {
      const res = await fetch("/api/response-cache/entries", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(filter),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      await loadEntries();
      if (onInvalidated) onInvalidated(data);
    } catch (err) {
      setError(err.message || "Failed to invalidate cache entries");
    } finally {
      setBusyKey("");
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-foreground">Cache Inspector</span>
          <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground">
            {formatNumber(total)} active
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            size="sm"
            value={layer}
            onChange={setLayer}
            options={[
              { value: "all", label: "All" },
              { value: "l1", label: "L1" },
              { value: "l2", label: "L2" },
            ]}
          />
          <Input
            placeholder="Filter key, provider, model..."
            icon="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-56"
          />
          <Button size="sm" variant="outline" onClick={loadEntries} disabled={loading}>
            Reload
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded border border-danger/30 bg-danger/10 px-3 py-1.5 text-xs text-danger">
          {error}
        </div>
      )}

      <div className="max-h-[300px] overflow-auto rounded-md border border-border bg-card">
        <table className="w-full min-w-[680px] border-collapse text-xs">
          <thead className="sticky top-0 z-10 bg-card shadow-[0_1px_0_0_var(--border)]">
            <tr className="text-muted-foreground">
              <th className="px-2.5 py-1.5 text-left font-medium">Key</th>
              <th className="px-2.5 py-1.5 text-left font-medium">Provider / Model</th>
              <th className="px-2.5 py-1.5 text-left font-medium">Layer</th>
              <th className="px-2.5 py-1.5 text-right font-medium">Size</th>
              <th className="px-2.5 py-1.5 text-right font-medium">Hits</th>
              <th className="px-2.5 py-1.5 text-right font-medium">TTL Left</th>
              <th className="px-2.5 py-1.5 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {loading && entries.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                  Loading cached entries...
                </td>
              </tr>
            ) : entries.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                  No active cached entries match the current filter.
                </td>
              </tr>
            ) : (
              entries.map((entry) => (
                <tr key={`${entry.layer}-${entry.key}`} className="hover:bg-muted/40">
                  <td className="px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground" title={entry.key}>
                    {entry.key.slice(0, 12)}…
                  </td>
                  <td className="max-w-[240px] px-2.5 py-1.5">
                    <div className="truncate font-medium text-foreground" title={entry.model}>
                      {entry.model || "—"}
                    </div>
                    <div className="truncate text-[11px] text-muted-foreground">
                      {entry.provider || "unknown"}{entry.sourceFormat ? ` · ${entry.sourceFormat}` : ""}
                    </div>
                  </td>
                  <td className="px-2.5 py-1.5 uppercase">
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium">
                      {entry.layer}{entry.bodyEncoding === "gzip" ? " · gz" : ""}
                    </span>
                  </td>
                  <td className="px-2.5 py-1.5 text-right tabular-nums">
                    <div>{fmtBytes(entry.bytes)}</div>
                    {entry.rawBytes > entry.bytes && (
                      <div className="text-[10px] text-muted-foreground">raw {fmtBytes(entry.rawBytes)}</div>
                    )}
                  </td>
                  <td className="px-2.5 py-1.5 text-right tabular-nums">{formatNumber(entry.hitCount || 0)}</td>
                  <td className="px-2.5 py-1.5 text-right tabular-nums text-muted-foreground">
                    {fmtTtlLeft(entry.expiresAt)}
                  </td>
                  <td className="px-2.5 py-1.5 text-right">
                    <div className="inline-flex items-center gap-1">
                      {entry.model && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={Boolean(busyKey)}
                          onClick={() => handleInvalidate({ model: entry.model }, `model:${entry.model}`)}
                          title={`Invalidate all entries for ${entry.model}`}
                        >
                          Purge Model
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={Boolean(busyKey)}
                        loading={busyKey === `key:${entry.key}`}
                        onClick={() => handleInvalidate({ key: entry.key }, `key:${entry.key}`)}
                      >
                        Delete
                      </Button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

ResponseCacheInspector.propTypes = {
  onInvalidated: PropTypes.func,
};
