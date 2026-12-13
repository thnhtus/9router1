"use client";

import { useState, useEffect, useCallback } from "react";
import { Button, Badge, Card } from "@/shared/components";

function BudgetBar({ totalChars, threshold }) {
  const pct = threshold > 0 ? Math.min(100, Math.round((totalChars / threshold) * 100)) : 0;
  const over = totalChars > threshold;
  return (
    <div className="mt-2">
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={`h-full rounded-full transition-all ${over ? "bg-amber-500" : "bg-primary"}`}
          style={{ width: `${Math.max(pct, 1)}%` }}
        />
      </div>
      <div className="mt-1 text-[11px] tabular-nums text-muted-foreground">
        {totalChars.toLocaleString()} / {threshold.toLocaleString()} chars ({pct}%)
      </div>
    </div>
  );
}

export default function ProfileBudgetCard({ onChanged }) {
  const [budgets, setBudgets] = useState(null);
  const [dead, setDead] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [bRes, sRes] = await Promise.all([
        fetch("/api/skills-hub/profiles", { cache: "no-store" }),
        fetch("/api/skills-hub/status", { cache: "no-store" }),
      ]);
      const bData = await bRes.json();
      const sData = await sRes.json();
      if (!bRes.ok) throw new Error(bData.error || "Failed to load profile budgets");
      if (!sRes.ok) throw new Error(sData.error || "Failed to load status");
      setBudgets({ threshold: bData.threshold ?? 32000, profiles: bData.profiles || [] });
      setDead(sData.deadSkills || null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(); // eslint-disable-line react-hooks/set-state-in-effect -- async loader, state settles after await
  }, [load]);

  const toggleDeadSkill = async (slug) => {
    try {
      const res = await fetch(`/api/skills-hub/skills/${encodeURIComponent(slug)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || "Failed to disable skill");
      }
      await load();
      onChanged?.();
    } catch (err) {
      setError(err.message);
    }
  };

  const profiles = budgets?.profiles || [];
  const overCount = profiles.filter((p) => p.overThreshold).length;
  const deadList = dead?.dead || [];

  return (
    <Card padding="md">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">Context budget</h3>
            {overCount > 0 ? (
              <Badge variant="warning" size="sm">
                {overCount} profile{overCount === 1 ? "" : "s"} over threshold
              </Badge>
            ) : (
              <Badge variant="success" size="sm">
                within threshold
              </Badge>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Budget is the sum of enabled skills per profile. The warning never blocks saving.
          </p>
        </div>
        <Button size="sm" variant="outline" icon="refresh" loading={loading} onClick={load}>
          Refresh
        </Button>
      </div>

      {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {(budgets?.profiles || []).map((p) => (
          <div key={p.slug} className="rounded-xl border border-border px-3 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-foreground">{p.name}</span>
              <code className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">{p.slug}</code>
              {p.isDefault && <Badge size="sm">default</Badge>}
            </div>
            <div className="mt-1 flex items-center gap-3 text-[11px] text-muted-foreground tabular-nums">
              <span>{p.skillCount} skills</span>
              <span>~{p.estTokens.toLocaleString()} tok</span>
            </div>
            <BudgetBar totalChars={p.totalChars} threshold={budgets?.threshold || 32000} />
            {p.topSkills?.length > 0 && (
              <div className="mt-2 space-y-0.5">
                {p.topSkills.slice(0, 3).map((s) => (
                  <div key={s.slug} className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span className="truncate">{s.slug}</span>
                    <span className="tabular-nums">{(s.chars / 1000).toFixed(1)}k</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="mt-4 border-t border-border pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-foreground">Never picked</span>
          {dead && (
            <span className="text-[11px] text-muted-foreground">
              in the last {dead.days} days · {deadList.length} of {dead.enabledCount} enabled skills
            </span>
          )}
        </div>
        {deadList.length === 0 ? (
          <p className="mt-1 text-[11px] text-muted-foreground">Every enabled skill was picked at least once.</p>
        ) : (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {deadList.slice(0, 12).map((s) => (
              <button
                key={s.slug}
                type="button"
                onClick={() => toggleDeadSkill(s.slug)}
                title={`~${s.tokens} tokens · click to disable`}
                className="rounded-lg border border-border px-2 py-1 text-[11px] text-muted-foreground hover:border-red-400/60 hover:text-red-600 dark:hover:text-red-400"
              >
                {s.slug} · {(s.chars / 1000).toFixed(1)}k
              </button>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}
