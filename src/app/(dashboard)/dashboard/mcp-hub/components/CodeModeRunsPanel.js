"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Modal } from "@/shared/components";

const STATUS_TONE = {
  ok: "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  error: "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400",
  timeout: "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400",
  limit: "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400",
  oom: "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400",
};

function formatWhen(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

async function fetchRuns(slug) {
  const qs = new URLSearchParams({ limit: "50" });
  if (slug && slug !== "all") qs.set("profile", slug);
  const res = await fetch(`/api/mcp-hub/code-mode/runs?${qs.toString()}`, { cache: "no-store" });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Couldn't load Code Mode runs");
  return {
    runs: Array.isArray(data.runs) ? data.runs : [],
    total24h: Number(data.total24h) || 0,
    byStatus: data.byStatus && typeof data.byStatus === "object" ? data.byStatus : {},
  };
}

export default function CodeModeRunsPanel({ profiles = [] }) {
  const [runs, setRuns] = useState([]);
  const [total24h, setTotal24h] = useState(0);
  const [byStatus, setByStatus] = useState({});
  const [profile, setProfile] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchRuns(profile)
      .then((data) => {
        if (cancelled) return;
        setRuns(data.runs);
        setTotal24h(data.total24h);
        setByStatus(data.byStatus);
        setError("");
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err.message);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [profile]);

  const refresh = useCallback(async () => {
    try {
      const data = await fetchRuns(profile);
      setRuns(data.runs);
      setTotal24h(data.total24h);
      setByStatus(data.byStatus);
      setError("");
    } catch (err) {
      setError(err.message);
    }
  }, [profile]);

  const openDetail = useCallback(async (run) => {
    setDetail(run);
    if (!run?.id) return;
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/mcp-hub/code-mode/runs?id=${encodeURIComponent(run.id)}`, { cache: "no-store" });
      const data = await res.json();
      if (res.ok && data.run) setDetail(data.run);
    } catch {
      // keep the row data already shown
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const statusKeys = Object.entries(byStatus).filter(([, n]) => Number(n) > 0);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="tabular-nums">{total24h} runs · 24h</span>
          {statusKeys.map(([key, n]) => (
            <span
              key={key}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium ${STATUS_TONE[key] || "border-border bg-muted/40 text-muted-foreground"}`}
            >
              {key}
              <span className="tabular-nums">{n}</span>
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <select
            value={profile}
            onChange={(e) => setProfile(e.target.value)}
            className="h-8 rounded-lg border border-border bg-card px-2.5 text-xs text-foreground focus:border-primary focus:outline-none"
            aria-label="Filter runs by profile"
          >
            <option value="all">All profiles</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.slug}>{p.slug}</option>
            ))}
          </select>
          <Button size="sm" variant="outline" onClick={refresh}>
            Refresh
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        {loading ? (
          <div className="px-6 py-10 text-center text-xs text-muted-foreground">Loading runs…</div>
        ) : error ? (
          <div className="px-6 py-10 text-center text-xs text-red-600 dark:text-red-400">{error}</div>
        ) : runs.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-foreground">No Code Mode runs recorded</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Turn Code Mode on for a profile, then call <code className="font-mono">9router__run_code</code> from a harness.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-border text-xs font-normal text-muted-foreground">
                  <th className="py-2.5 pl-5 pr-3 font-normal">Time</th>
                  <th className="px-3 py-2.5 font-normal">Profile</th>
                  <th className="px-3 py-2.5 font-normal">Status</th>
                  <th className="px-3 py-2.5 text-right font-normal">Calls</th>
                  <th className="px-3 py-2.5 text-right font-normal">Duration</th>
                  <th className="hidden px-3 py-2.5 text-right font-normal lg:table-cell">Output</th>
                  <th className="py-2.5 pl-3 pr-5 font-normal">Code</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {runs.map((run) => (
                  <tr
                    key={run.id}
                    onClick={() => openDetail(run)}
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openDetail(run);
                      }
                    }}
                    className="cursor-pointer transition-colors hover:bg-muted/35 focus:outline-none focus-visible:bg-muted/50"
                  >
                    <td className="whitespace-nowrap py-3 pl-5 pr-3 align-top font-mono text-[11px] text-muted-foreground tabular-nums">
                      {formatWhen(run.createdAt)}
                    </td>
                    <td className="px-3 py-3 align-top">
                      <div className="text-xs font-medium text-foreground">{run.profileSlug}</div>
                      {run.clientName && (
                        <div className="truncate text-[11px] text-muted-foreground">{run.clientName}</div>
                      )}
                    </td>
                    <td className="px-3 py-3 align-top">
                      <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${STATUS_TONE[run.status] || "border-border bg-muted/40 text-muted-foreground"}`}>
                        {run.status}
                      </span>
                      {run.errorCode && (
                        <div className="mt-1 font-mono text-[11px] text-muted-foreground">{run.errorCode}</div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right align-top text-xs text-foreground tabular-nums">{run.calls}</td>
                    <td className="px-3 py-3 text-right align-top text-xs text-foreground tabular-nums">{run.durationMs}ms</td>
                    <td className="hidden px-3 py-3 text-right align-top text-xs text-muted-foreground tabular-nums lg:table-cell">
                      {run.outputChars}{run.truncated ? " ✂" : ""}
                    </td>
                    <td className="max-w-[420px] py-3 pl-3 pr-5 align-top">
                      <pre className="line-clamp-2 whitespace-pre-wrap break-all font-mono text-[11px] leading-5 text-muted-foreground">
                        {String(run.codePreview || "").trim() || "—"}
                      </pre>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        isOpen={Boolean(detail)}
        onClose={() => setDetail(null)}
        title={`Run ${detail?.status || ""}`.trim()}
        size="lg"
      >
        {detail && (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-3">
              <div>
                <dt className="text-muted-foreground">Profile</dt>
                <dd className="font-medium text-foreground">{detail.profileSlug}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Client</dt>
                <dd className="truncate font-medium text-foreground">{detail.clientName || "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">When</dt>
                <dd className="font-medium text-foreground tabular-nums">{formatWhen(detail.createdAt)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Calls</dt>
                <dd className="font-medium text-foreground tabular-nums">{detail.calls}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Duration</dt>
                <dd className="font-medium text-foreground tabular-nums">{detail.durationMs}ms</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Output</dt>
                <dd className="font-medium text-foreground tabular-nums">
                  {detail.outputChars} chars{detail.truncated ? " (truncated)" : ""}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Error code</dt>
                <dd className="font-mono text-[11px] text-foreground">{detail.errorCode || "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Code hash</dt>
                <dd className="font-mono text-[11px] text-foreground">{detail.codeHash || "—"}</dd>
              </div>
            </dl>

            {detail.error && (
              <div>
                <div className="mb-1 text-xs font-medium text-muted-foreground">Error</div>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-red-500/30 bg-red-500/5 p-3 font-mono text-[11px] text-red-600 dark:text-red-400">
                  {detail.error}
                </pre>
              </div>
            )}

            <div>
              <div className="mb-1 flex items-center justify-between text-xs font-medium text-muted-foreground">
                <span>Code {detailLoading ? "(loading…)" : ""}</span>
                {!detail.codeFull && (
                  <span className="text-[11px] font-normal">Preview only · enable Store code on the profile to keep the full source</span>
                )}
              </div>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-background p-3 font-mono text-[11px] text-foreground">
                {detail.codeFull || detail.codePreview || "—"}
              </pre>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}
