// Context-budget accounting for skill profiles.
//
// A profile's budget is the sum of charCount for every skill it resolves to.
// The warning threshold is configurable (`SKILL_BUDGET_WARN_CHARS`) and never
// blocks: it only flags a profile in the UI and API.
//
// Dead skills: enabled skills that were never picked in the last N days,
// derived from the hourly pick stats table.

import {
  listSkillProfiles,
  resolveProfileSkills,
} from "@/lib/db/repos/skillProfilesRepo.js";
import { listHubSkills } from "@/lib/db/repos/skillsHubRepo.js";
import { skillPickStats } from "@/lib/skillPickStats.js";
import { SKILL_BUDGET_WARN_CHARS, SKILL_DEAD_DAYS_DEFAULT } from "@/shared/constants/skills.js";

export function estimateTokens(chars) {
  return Math.round((Number(chars) || 0) / 4);
}

/**
 * Budget for every profile (or one profile by slug).
 * Returns { threshold, profiles: [{ slug, name, isDefault, skillCount,
 * totalChars, estTokens, overThreshold, topSkills }] }.
 */
export async function profileBudgets({ slug = null, threshold = SKILL_BUDGET_WARN_CHARS } = {}) {
  const [profiles, allSkills] = await Promise.all([listSkillProfiles(), listHubSkills()]);
  const limit = Math.max(1, Number(threshold) || SKILL_BUDGET_WARN_CHARS);

  const out = profiles
    .filter((p) => !slug || p.slug === slug)
    .map((p) => {
      const resolved = resolveProfileSkills(p, allSkills);
      const totalChars = resolved.reduce((acc, s) => acc + (s.charCount || 0), 0);
      const topSkills = [...resolved]
        .sort((a, b) => (b.charCount || 0) - (a.charCount || 0))
        .slice(0, 5)
        .map((s) => ({ slug: s.slug, name: s.name, chars: s.charCount || 0, tokens: estimateTokens(s.charCount) }));
      return {
        slug: p.slug,
        name: p.name,
        isDefault: Boolean(p.isDefault),
        skillCount: resolved.length,
        totalChars,
        estTokens: estimateTokens(totalChars),
        overThreshold: totalChars > limit,
        topSkills,
      };
    });

  return { threshold: limit, profiles: out };
}

/**
 * Enabled skills with zero picks in the last `days` days.
 * Source of truth: skillPickHourly aggregates from skillPickStats.
 */
export async function deadSkills({ days = SKILL_DEAD_DAYS_DEFAULT } = {}) {
  const span = Math.min(Math.max(Number(days) || SKILL_DEAD_DAYS_DEFAULT, 1), 24 * 90);
  const [skills, stats] = await Promise.all([
    listHubSkills({ enabledOnly: true }),
    skillPickStats(span * 24).catch(() => ({ topSkills: [] })),
  ]);
  const picked = new Set((stats.topSkills || []).map((t) => t.skill));
  const dead = skills
    .filter((s) => !picked.has(s.slug))
    .map((s) => ({ slug: s.slug, name: s.name, chars: s.charCount || 0, tokens: estimateTokens(s.charCount) }))
    .sort((a, b) => b.chars - a.chars);
  return { days: span, enabledCount: skills.length, pickedCount: picked.size, dead };
}
