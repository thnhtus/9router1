"use client";

import { useState, useEffect, useCallback } from "react";
import { Button, Badge, Card } from "@/shared/components";
import MergeDuplicateModal from "./MergeDuplicateModal";

const VERDICT_STYLE = {
  "merge-candidate": { variant: "error", label: "Merge candidate" },
  overlap: { variant: "warning", label: "Overlap" },
  review: { variant: "info", label: "Review" },
  parallel: { variant: "success", label: "Intentional pair" },
  distinct: { variant: "default", label: "Distinct" },
};

const formatBytes = (n) => {
  if (!n) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
};

function SourceLine({ item }) {
  const source = item.origin?.source
    ? `github:${item.origin.source}${item.origin.skillPath ? ` · ${item.origin.skillPath}` : ""}`
    : item.sourceRef
      ? `${item.sourceType}:${item.sourceRef}`
      : item.sourceType || "local";
  return (
    <div className="space-y-0.5 text-[11px] text-muted-foreground">
      <div className="truncate" title={source}>
        <span className="text-muted-foreground/70">source</span>{" "}
        <code className="rounded bg-muted px-1 py-0.5 text-[10px] text-foreground">{source}</code>
      </div>
      <div className="truncate font-mono text-[10px]" title={item.path}>
        {item.path}
      </div>
      <div className="tabular-nums">
        {formatBytes(item.bytes)} · {item.files} file{item.files === 1 ? "" : "s"} ·{" "}
        {item.enabled ? "enabled" : "disabled"}
      </div>
    </div>
  );
}

export default function SkillsDuplicatesCard({ onChanged }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [mergeTarget, setMergeTarget] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/skills-hub/duplicates", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to scan duplicates");
      setReport(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(); // eslint-disable-line react-hooks/set-state-in-effect -- async loader, state settles after await
  }, [load]);

  const applyMarks = async (action) => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/skills-hub/duplicates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update marks");
      await load();
      onChanged?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const pairs = report?.pairs || [];
  const markedCount = pairs.filter((p) => p.a.marked && p.b.marked).length;

  return (
    <Card padding="md">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">Duplicate check</h3>
            {pairs.length > 0 ? (
              <Badge variant="warning" size="sm">
                {pairs.length} near-duplicate pair{pairs.length === 1 ? "" : "s"}
              </Badge>
            ) : (
              <Badge variant="success" size="sm">
                no duplicates
              </Badge>
            )}
            {markedCount > 0 && (
              <Badge variant="info" size="sm">
                {markedCount} marked
              </Badge>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Exact copies (same SKILL.md hash, same folder name across roots) are removed by the canonical store.
            What remains are <strong className="text-foreground">near-duplicates</strong>: different skills whose
            descriptions overlap, so the auto-injector may pick the wrong one. Marking only tags metadata — nothing is
            merged or disabled.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="sm" variant="outline" icon="refresh" loading={loading} onClick={load}>
            Rescan
          </Button>
          <Button size="sm" variant="outline" icon="sell" loading={saving} onClick={() => applyMarks("mark")} disabled={pairs.length === 0}>
            Mark all
          </Button>
          <Button size="sm" variant="ghost" icon="close" loading={saving} onClick={() => applyMarks("clear")} disabled={markedCount === 0}>
            Clear marks
          </Button>
        </div>
      </div>

      {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}

      <div className="mt-3 divide-y divide-border rounded-xl border border-border">
          {loading && !report ? (
            <div className="px-4 py-6 text-center text-xs text-muted-foreground">Scanning store…</div>
          ) : pairs.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-foreground">
              No near-duplicate descriptions at similarity ≥ {(report?.threshold ?? 0.5).toFixed(2)}.
            </div>
          ) : (
            pairs.map((pair) => {
              const style = VERDICT_STYLE[pair.verdict] || VERDICT_STYLE.review;
              return (
                <div key={pair.key} className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground">{pair.a.slug}</code>
                    <span className="text-xs text-muted-foreground">↔</span>
                    <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground">{pair.b.slug}</code>
                    <Badge variant={style.variant} size="sm">
                      {style.label}
                    </Badge>
                    <span className="text-[11px] tabular-nums text-muted-foreground">similarity {pair.ratio.toFixed(2)}</span>
                    {pair.a.marked && pair.b.marked && (
                      <Badge variant="info" size="sm" icon="sell">
                        marked
                      </Badge>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      icon="merge"
                      disabled={!pair.a.exists || !pair.b.exists}
                      onClick={() => setMergeTarget(pair)}
                      className="ml-auto"
                    >
                      Merge…
                    </Button>
                  </div>
                  <p className="mt-1.5 text-xs text-muted-foreground">{pair.note}</p>
                  <div className="mt-2 grid gap-3 sm:grid-cols-2">
                    {[pair.a, pair.b].map((item) => (
                      <div key={`${pair.key}-${item.slug}`} className="rounded-lg border border-border/60 bg-muted/20 px-2.5 py-2">
                        <div className="mb-1 flex items-center gap-1.5">
                          <span className="text-xs font-medium text-foreground">{item.slug}</span>
                          <Badge size="sm">{item.category}</Badge>
                          {!item.exists && (
                            <Badge variant="error" size="sm">
                              missing on disk
                            </Badge>
                          )}
                        </div>
                        <p className="mb-1.5 line-clamp-2 text-[11px] text-muted-foreground">{item.description || "(no description)"}</p>
                        <SourceLine item={item} />
                      </div>
                    ))}
                  </div>
                </div>
              );
            })
          )}
      </div>

      <MergeDuplicateModal
        pair={mergeTarget}
        onClose={() => setMergeTarget(null)}
        onMerged={() => {
          load();
          onChanged?.();
        }}
      />
    </Card>
  );
}
