"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Card, Button, Input, Toggle, Badge, CardSkeleton, ErrorState } from "@/shared/components";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

const FALLBACK_STRATEGIES = [
  { value: "same-group-then-similar", label: "Same group, then most similar" },
  { value: "any-available", label: "Any available model" },
];
const WEIGHT_KEYS = [
  { key: "vision", label: "Vision" },
  { key: "reasoning", label: "Reasoning" },
  { key: "tools", label: "Tools" },
  { key: "search", label: "Search" },
];
const DEFAULT_WEIGHTS = { vision: 20, reasoning: 15, tools: 15, search: 5 };

function parseBuckets(text) {
  const tokens = String(text || "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!tokens.length) return { ok: false, error: "At least one context bucket is required" };
  const values = tokens.map(Number);
  if (!values.every((v) => Number.isInteger(v) && v > 0)) {
    return { ok: false, error: "Context buckets must be positive integers (e.g. 128000, 200000, 800000)" };
  }
  return { ok: true, values };
}

function capTone(tier) {
  if (tier === "high") return "success";
  if (tier === "mid") return "warning";
  if (tier === "low") return "info";
  return "default";
}

export default function ModelGroupingClient() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [groups, setGroups] = useState([]);
  const [totalModels, setTotalModels] = useState(0);
  const [query, setQuery] = useState("");

  const [enabled, setEnabled] = useState(true);
  const [fallbackStrategy, setFallbackStrategy] = useState("same-group-then-similar");
  const [contextBucketsText, setContextBucketsText] = useState("128000, 200000, 800000");
  const [capabilityWeights, setCapabilityWeights] = useState(DEFAULT_WEIGHTS);
  const [maxGroupsPerCombo, setMaxGroupsPerCombo] = useState("10");

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [savedMessage, setSavedMessage] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const res = await fetch("/api/model-groups", { headers: { "Cache-Control": "no-store" } });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to load model groups");
      setGroups(Array.isArray(data.groups) ? data.groups : []);
      setTotalModels(data.totalModels || 0);
      const s = data.settings || {};
      setEnabled(s.enabled !== false);
      setFallbackStrategy(s.fallbackStrategy || "same-group-then-similar");
      setContextBucketsText(
        Array.isArray(s.contextBuckets) && s.contextBuckets.length
          ? s.contextBuckets.join(", ")
          : "128000, 200000, 800000"
      );
      setCapabilityWeights({
        vision: s.capabilityWeights?.vision ?? DEFAULT_WEIGHTS.vision,
        reasoning: s.capabilityWeights?.reasoning ?? DEFAULT_WEIGHTS.reasoning,
        tools: s.capabilityWeights?.tools ?? DEFAULT_WEIGHTS.tools,
        search: s.capabilityWeights?.search ?? DEFAULT_WEIGHTS.search,
      });
      setMaxGroupsPerCombo(String(s.maxGroupsPerCombo ?? 10));
    } catch (error) {
      setLoadError(error.message || "Failed to load model groups");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const handleSave = async () => {
    setSaveError("");
    setSavedMessage("");
    const buckets = parseBuckets(contextBucketsText);
    if (!buckets.ok) {
      setSaveError(buckets.error);
      return;
    }
    const weights = {};
    for (const { key } of WEIGHT_KEYS) {
      const n = Number(capabilityWeights[key]);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        setSaveError(`Weight "${key}" must be a number between 0 and 100`);
        return;
      }
      weights[key] = n;
    }
    const maxGroups = Number(maxGroupsPerCombo);
    if (!Number.isInteger(maxGroups) || maxGroups < 1 || maxGroups > 50) {
      setSaveError("Max groups per combo must be an integer between 1 and 50");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          modelGrouping: {
            enabled,
            fallbackStrategy,
            contextBuckets: buckets.values,
            capabilityWeights: weights,
            maxGroupsPerCombo: maxGroups,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to save settings");
      setContextBucketsText(buckets.values.join(", "));
      setSavedMessage("Settings saved");
    } catch (error) {
      setSaveError(error.message || "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.groupKey.toLowerCase().includes(q) ||
        (g.members || []).some((m) => m.fullId.toLowerCase().includes(q))
    );
  }, [groups, query]);

  if (loading) {
    return (
      <div className="flex min-w-0 flex-col gap-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">Model Grouping</h1>
          <p className="text-sm text-muted-foreground">
            Equivalent-model groups used to pick compatible fallbacks during combo and smart routing failover.
          </p>
        </div>
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-foreground">Model Grouping</h1>
        <p className="text-sm text-muted-foreground">
          Equivalent-model groups used to pick compatible fallbacks during combo and smart routing failover.
        </p>
      </div>

      {loadError && (
        <ErrorState message={loadError} onRetry={load} />
      )}

      <Card title="Grouping Settings" subtitle="Applied to fallback peer selection and role filtering" icon="settings">
        <div className="flex flex-col gap-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="font-medium text-foreground">Enable model grouping</p>
              <p className="text-sm text-muted-foreground">
                When off, failover falls back to the original combo member order.
              </p>
            </div>
            <Toggle checked={enabled} onChange={setEnabled} aria-label="Enable model grouping" />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="mg-fallback-strategy" className="mb-1 block text-sm font-medium text-foreground">
                Fallback strategy
              </label>
              <NativeSelect
                id="mg-fallback-strategy"
                value={fallbackStrategy}
                onChange={(e) => setFallbackStrategy(e.target.value)}
                className="w-full [&_select]:h-9 [&_select]:text-[16px] sm:[&_select]:text-sm"
              >
                {FALLBACK_STRATEGIES.map((o) => (
                  <NativeSelectOption key={o.value} value={o.value}>
                    {o.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>

            <Input
              id="mg-context-buckets"
              label="Context buckets"
              hint="Comma-separated thresholds in tokens"
              value={contextBucketsText}
              onChange={(e) => setContextBucketsText(e.target.value)}
              placeholder="128000, 200000, 800000"
            />
          </div>

          <div>
            <p className="mb-1 text-sm font-medium text-foreground">Capability weights</p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {WEIGHT_KEYS.map(({ key, label }) => (
                <Input
                  key={key}
                  id={`mg-weight-${key}`}
                  label={label}
                  type="number"
                  min={0}
                  max={100}
                  value={capabilityWeights[key]}
                  onChange={(e) =>
                    setCapabilityWeights((prev) => ({ ...prev, [key]: e.target.value }))
                  }
                />
              ))}
            </div>
          </div>

          <Input
            id="mg-max-groups"
            label="Max groups per combo"
            type="number"
            min={1}
            max={50}
            value={maxGroupsPerCombo}
            onChange={(e) => setMaxGroupsPerCombo(e.target.value)}
            className="max-w-xs"
          />

          {saveError && <p className="text-sm text-destructive">{saveError}</p>}
          {savedMessage && <p className="text-sm text-success">{savedMessage}</p>}

          <div className="flex items-center gap-2">
            <Button onClick={handleSave} loading={saving} disabled={loading}>
              Save settings
            </Button>
            <Button variant="outline" onClick={load} disabled={loading || saving}>
              Reload
            </Button>
          </div>
        </div>
      </Card>

      <Card
        title="Model Groups"
        subtitle={loading ? "Loading…" : `${groups.length} groups across ${totalModels} models`}
        icon="group"
        action={
          <Input
            id="mg-group-search"
            aria-label="Search groups or models"
            placeholder="Search group or model…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full sm:w-56"
          />
        }
      >
        {!loadError && filteredGroups.length === 0 && (
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <span className="material-symbols-outlined text-[32px] text-muted-foreground">group_off</span>
            <p className="text-sm font-medium text-foreground">
              {groups.length === 0 ? "No groups found" : "No groups match your search"}
            </p>
            <p className="text-xs text-muted-foreground">
              {groups.length === 0
                ? "No served models were found to group."
                : "Try a different search term."}
            </p>
          </div>
        )}
        {!loadError && filteredGroups.length > 0 && (
          <ul className="flex flex-col gap-3">
            {filteredGroups.map((g) => (
              <li key={g.groupKey} className="rounded-lg border border-border/60 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-secondary px-1.5 py-0.5 text-xs text-foreground">{g.groupKey}</code>
                  <Badge variant={capTone(g.sample?.accTier)} size="sm">
                    {g.sample?.accTier || "unknown"}
                  </Badge>
                  <Badge variant="default" size="sm">
                    {g.memberCount} {g.memberCount === 1 ? "model" : "models"}
                  </Badge>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {(g.members || []).map((m) => (
                    <span
                      key={m.fullId}
                      title={[
                        `capSig: ${m.capSig}`,
                        `tier: ${m.accTier}`,
                        `context: ${m.ctxBucket}`,
                        `capabilities: ${Object.entries(m.caps || {})
                          .filter(([, v]) => v)
                          .map(([k]) => k)
                          .join(", ") || "none"}`,
                      ].join("\n")}
                      className="rounded border border-border/60 bg-background px-1.5 py-0.5 text-xs text-muted-foreground"
                    >
                      {m.fullId}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
