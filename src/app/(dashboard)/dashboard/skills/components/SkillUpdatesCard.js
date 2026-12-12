"use client";

import { useState, useEffect, useCallback } from "react";
import { Button, Badge, Card } from "@/shared/components";

const STATUS_STYLE = {
  current: { variant: "success", label: "Up to date" },
  outdated: { variant: "warning", label: "Update available" },
  modified: { variant: "info", label: "Edited locally" },
  unreachable: { variant: "error", label: "Unreachable" },
  unknown: { variant: "default", label: "Not checked" },
};

export default function SkillUpdatesCard({ onChanged }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async ({ force = false } = {}) => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/skills-hub/updates${force ? "?force=1" : ""}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Update check failed");
      setData(json);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(); // eslint-disable-line react-hooks/set-state-in-effect -- async loader, state settles after await
  }, [load]);

  const act = async (action, slug, { force = false } = {}) => {
    setBusy(`${action}:${slug}`);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/skills-hub/updates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, slugs: [slug], force }),
      });
      const json = await res.json();
      if (!res.ok && !json.results) throw new Error(json.error || `${action} failed`);
      const result = json.results?.[0];
      if (result && !result.ok) throw new Error(result.error || `${action} failed`);
      setNotice(`${action === "apply" ? "Updated" : "Rolled back"} ${slug}.`);
      await load({ force: true });
      onChanged?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const items = data?.items || [];
  const outdated = items.filter((i) => i.status === "outdated").length;
  const modified = items.filter((i) => i.status === "modified").length;

  return (
    <Card padding="md">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">Skill updates</h3>
            {outdated > 0 && (
              <Badge variant="warning" size="sm">
                {outdated} update{outdated === 1 ? "" : "s"} available
              </Badge>
            )}
            {modified > 0 && (
              <Badge variant="info" size="sm">
                {modified} edited locally
              </Badge>
            )}
            {!loading && items.length > 0 && outdated === 0 && modified === 0 && (
              <Badge variant="success" size="sm">
                all up to date
              </Badge>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Only skills installed from GitHub, URL or 9Router built-ins have an upstream. Results are cached for
            10 minutes; a check never modifies a skill.
          </p>
        </div>
        <Button size="sm" variant="outline" icon="refresh" loading={loading} onClick={() => load({ force: true })}>
          Check now
        </Button>
      </div>

      {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      {notice && <p className="mt-2 text-xs text-emerald-600 dark:text-emerald-400">{notice}</p>}

      <div className="mt-3 divide-y divide-border rounded-xl border border-border">
        {loading && !data ? (
          <div className="px-4 py-6 text-center text-xs text-muted-foreground">Checking sources…</div>
        ) : items.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-muted-foreground">
            No skill has an external source yet. Install one from GitHub or a URL to track updates.
          </div>
        ) : (
          items.map((item) => {
            const style = STATUS_STYLE[item.status] || STATUS_STYLE.unknown;
            return (
              <div key={item.slug} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground">{item.slug}</code>
                    <Badge variant={style.variant} size="sm">
                      {style.label}
                    </Badge>
                    {item.diff?.filesChanged > 0 && (
                      <span className="text-[11px] tabular-nums text-muted-foreground">
                        {item.diff.filesChanged} file(s) differ
                      </span>
                    )}
                  </div>
                  {item.error && <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{item.error}</p>}
                  {item.diff && item.diff.filesChanged > 0 && (
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {[...item.diff.changed.map((f) => `~${f}`), ...item.diff.added.map((f) => `+${f}`), ...item.diff.removed.map((f) => `-${f}`)].join(" · ")}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {(item.status === "outdated" || item.status === "modified") && (
                    <Button
                      size="sm"
                      variant={item.status === "modified" ? "outline" : "primary"}
                      loading={busy === `apply:${item.slug}`}
                      onClick={() => act("apply", item.slug, { force: item.status === "modified" })}
                    >
                      {item.status === "modified" ? "Overwrite" : "Update"}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="undo"
                    loading={busy === `rollback:${item.slug}`}
                    onClick={() => act("rollback", item.slug)}
                    title="Restore the previous version"
                  >
                    Rollback
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </Card>
  );
}
