"use client";

import { CAPACITY_META, promptCacheChip } from "@/shared/constants/models";
import Tooltip from "./Tooltip";

const CHIP_TONE = {
  ok: "border-green-500/30 bg-green-500/10 text-green-600",
  warn: "border-amber-500/30 bg-amber-500/10 text-amber-600",
  muted: "border-border bg-sidebar text-muted-foreground",
};

// Render small icon badges for a model's capabilities (only those set true).
// colorOverride: force a single color class for all badges (default: per-cap color).
// size: icon font-size in px (default 16).
export default function CapacityBadges({ caps, className = "", colorOverride, size = 16 }) {
  if (!caps) return null;
  const cacheChip = promptCacheChip(caps.promptCache);
  const active = Object.keys(CAPACITY_META).filter((k) => k !== "promptCache" && caps[k]);
  if (active.length === 0 && !cacheChip) return null;

  return (
    <span className={`inline-flex flex-wrap items-center gap-1 ${className}`}>
      {cacheChip && (
        <Tooltip text={`${CAPACITY_META.promptCache.label} — ${CAPACITY_META.promptCache.desc}`}>
          <span className={`rounded border px-1 py-px text-[9px] leading-tight ${CHIP_TONE[cacheChip.tone] || CHIP_TONE.muted}`}>
            {cacheChip.label}
          </span>
        </Tooltip>
      )}
      {active.map((k) => (
        <Tooltip key={k} text={`${CAPACITY_META[k].label} — ${CAPACITY_META[k].desc}`}>
          <span
            className={`material-symbols-outlined leading-none cursor-help ${colorOverride || CAPACITY_META[k].color}`}
            style={{ fontSize: `${size}px` }}
          >
            {CAPACITY_META[k].icon}
          </span>
        </Tooltip>
      ))}
    </span>
  );
}
