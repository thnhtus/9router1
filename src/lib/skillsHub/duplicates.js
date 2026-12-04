// Duplicate detection + marking for Skills Hub.
//
// Two layers:
//   1. Exact duplicates: same SKILL.md content hash in more than one place.
//      After the canonical-store migration this should always be empty.
//   2. Near duplicates: descriptions that are token-wise close (Jaccard).
//      These are *not* copies; they are candidates for merging or disabling,
//      so they get an explicit verdict instead of an automatic action.
//
// Marking is persisted in the skill's `tags` (not in SKILL.md, which the store
// owns and rewrites). Reconcile keeps tags because upsertHubSkill only touches
// metadata it receives, so a mark survives content edits.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { getSkillsStoreDir } from "@/lib/skillsHub/store.js";
import { findDuplicateSkills } from "@/shared/utils/skillDuplicates.js";
import { listHubSkills, updateHubSkill } from "@/lib/db/repos/skillsHubRepo.js";

export const DUPLICATE_TAG = "duplicate";
export const DUPLICATE_PAIR_PREFIX = "dup-with:";
export const DEFAULT_THRESHOLD = 0.5;

// Curated verdicts for the pairs that actually exist in the store. A pair with
// no entry here is reported as "review" — the UI must not imply an auto-merge.
export const DUPLICATE_NOTES = {
  "claude-code~codex": {
    verdict: "distinct",
    note: "Two different CLI agents (Claude Code vs Codex CLI). Their descriptions share generic \"delegate coding to a CLI\" wording only; the tools are not interchangeable.",
  },
  "knowledge-base~personal-knowledge-base": {
    verdict: "overlap",
    note: "Both build an Obsidian-backed knowledge base. knowledge-base ships references/templates, personal-knowledge-base ships scripts plus a git-backed workflow. Merge only if you settle on one workflow.",
  },
  "sandbox-next~sandbox-stable": {
    verdict: "parallel",
    note: "Intentional pair: sandbox-next targets @cloudflare/sandbox@next (SDK 1.0 preview), sandbox-stable targets the stable package. Keep both, they must not be merged.",
  },
  "structured-document-editors~wysiwyg-document-export": {
    verdict: "review",
    note: "Overlapping goal (document editor whose PDF export matches the preview) with different reference files. Check whether one supersedes the other before merging.",
  },
  "vietnam-quant-trading~vn-quant-trading": {
    verdict: "merge-candidate",
    note: "Strongest overlap in the store. vn-quant-trading carries more resources (dnse-lightspeed-api, scripts). Pick one: keep the richer copy and disable the other.",
  },
};

export function duplicatePairKey(a, b) {
  return [String(a), String(b)].sort().join("~");
}

export function duplicateTagsFor(slug, others) {
  return [DUPLICATE_TAG, ...others.map((o) => `${DUPLICATE_PAIR_PREFIX}${o}`)];
}

function isDuplicateTag(tag) {
  return tag === DUPLICATE_TAG || tag.startsWith(DUPLICATE_PAIR_PREFIX);
}

async function dirFacts(dir) {
  let files = 0;
  let bytes = 0;
  const walk = async (cur) => {
    let entries = [];
    try {
      entries = await fsp.readdir(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      files += 1;
      const st = await fsp.stat(full).catch(() => null);
      if (st) bytes += st.size;
    }
  };
  await walk(dir);
  return { files, bytes };
}

// ~/.agents/.skill-lock.json records where an `agentskills add` skill came from.
export async function readSkillLock() {
  const file = path.join(os.homedir(), ".agents", ".skill-lock.json");
  try {
    const raw = await fsp.readFile(file, "utf-8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.skills === "object" ? parsed.skills : {};
  } catch {
    return {};
  }
}

/**
 * Build the duplicate report: every near-duplicate pair with the evidence the
 * user asked for — source (DB sourceType/sourceRef, skill-lock origin), the
 * canonical path, and the on-disk size.
 */
export async function buildDuplicateReport({ threshold = DEFAULT_THRESHOLD } = {}) {
  const skills = await listHubSkills();
  const lock = await readSkillLock();
  const storeDir = getSkillsStoreDir();

  const dup = findDuplicateSkills(
    skills.map((s) => ({ key: s.slug, name: s.slug, root: "hub", description: s.description })),
    threshold
  );

  const bySlug = new Map(skills.map((s) => [s.slug, s]));
  const factsCache = new Map();

  const facts = async (slug) => {
    if (!factsCache.has(slug)) {
      const dir = path.join(storeDir, slug);
      const { files, bytes } = await dirFacts(dir);
      const skill = bySlug.get(slug);
      const locked = lock[slug];
      factsCache.set(slug, {
        slug,
        name: skill?.name || slug,
        description: skill?.description || "",
        enabled: Boolean(skill?.enabled),
        category: skill?.category || "Other",
        tags: skill?.tags || [],
        sourceType: skill?.sourceType || "local",
        sourceRef: skill?.sourceRef || null,
        origin: locked ? { source: locked.source || null, sourceType: locked.sourceType || null, skillPath: locked.skillPath || null } : null,
        path: dir,
        exists: fs.existsSync(path.join(dir, "SKILL.md")),
        files,
        bytes,
        marked: (skill?.tags || []).includes(DUPLICATE_TAG),
      });
    }
    return factsCache.get(slug);
  };

  const pairs = [];
  for (const pair of dup.closePairs) {
    const [a, b] = await Promise.all([facts(pair.aName), facts(pair.bName)]);
    const key = duplicatePairKey(pair.aName, pair.bName);
    const curated = DUPLICATE_NOTES[key] || {
      verdict: "review",
      note: "Descriptions overlap by token similarity. No curated verdict yet — inspect both before merging or disabling.",
    };
    pairs.push({ key, ratio: pair.ratio, verdict: curated.verdict, note: curated.note, a, b });
  }
  pairs.sort((x, y) => y.ratio - x.ratio);

  return {
    threshold,
    storeDir,
    counts: { pairs: pairs.length, markedSkills: pairs.length * 2 },
    pairs,
  };
}

/**
 * Apply (or clear) duplicate marks in skill metadata.
 * Never writes SKILL.md and never disables a skill — marking is non-destructive.
 */
export async function markDuplicateSkills({ pairs, apply = true } = {}) {
  const report = pairs ? { pairs } : await buildDuplicateReport();
  const skills = await listHubSkills();
  const bySlug = new Map(skills.map((s) => [s.slug, s]));

  // slug -> set of partner slugs
  const partners = new Map();
  for (const pair of report.pairs) {
    for (const [self, other] of [[pair.a.slug, pair.b.slug], [pair.b.slug, pair.a.slug]]) {
      if (!partners.has(self)) partners.set(self, new Set());
      partners.get(self).add(other);
    }
  }

  // Clearing must also reach skills that were marked in an earlier run but are
  // no longer part of any reported pair (stale marks).
  if (!apply) {
    for (const skill of skills) {
      if ((skill.tags || []).some(isDuplicateTag) && !partners.has(skill.slug)) {
        partners.set(skill.slug, new Set());
      }
    }
  }

  const updated = [];
  const skipped = [];
  for (const [slug, others] of partners) {
    const skill = bySlug.get(slug);
    if (!skill) {
      skipped.push({ slug, reason: "not in hub" });
      continue;
    }
    const existing = Array.isArray(skill.tags) ? skill.tags : [];
    const cleaned = existing.filter((t) => !isDuplicateTag(t));
    const nextTags = apply ? [...cleaned, ...duplicateTagsFor(slug, [...others].sort())] : cleaned;
    const changed = JSON.stringify(nextTags) !== JSON.stringify(existing);
    if (apply || changed) {
      await updateHubSkill(skill.id, { tags: nextTags });
      updated.push({ slug, tags: nextTags });
    }
  }

  return { applied: apply, updated, skipped };
}

export async function clearDuplicateMarks() {
  return markDuplicateSkills({ pairs: [], apply: false });
}
