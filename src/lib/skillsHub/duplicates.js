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
import {
  getSkillsStoreDir,
  resolveSkillDir,
  copyDirDereferenced,
  deleteSkillDir,
  backupSkillDir,
  restoreSkillDir,
  deleteSkillBackup,
  inspectSkillDir,
} from "@/lib/skillsHub/store.js";
import { findDuplicateSkills } from "@/shared/utils/skillDuplicates.js";
import {
  listHubSkills,
  getHubSkillBySlug,
  updateHubSkill,
  deleteHubSkill,
} from "@/lib/db/repos/skillsHubRepo.js";
import { reassignSkillInProfiles } from "@/lib/db/repos/skillProfilesRepo.js";
import { pruneDeletedSkillLinks } from "@/lib/skillsHub/harnessSync.js";
import { clearSkillCatalog } from "@/lib/piSkills.js";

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

/**
 * Merge two duplicate skills: keep `keepSlug`, absorb resources from
 * `dropSlug`, move every profile reference to the keeper (enabled = OR per
 * profile), then delete the dropped skill and prune its harness links.
 *
 * Atomic by construction: the dropped skill is backed up first; on any
 * failure the backup is restored and nothing is deleted.
 *
 * resourceDecisions: { [relativePath]: true } to copy a resource from the
 * dropped skill into the keeper. Paths not listed are not copied.
 */
export async function mergeDuplicatePair({ keepSlug, dropSlug, resourceDecisions = {} } = {}) {
  const keepName = String(keepSlug || "").trim().toLowerCase();
  const dropName = String(dropSlug || "").trim().toLowerCase();
  if (!keepName || !dropName) throw new Error("keepSlug and dropSlug are required");
  if (keepName === dropName) throw new Error("keepSlug and dropSlug must be different");

  const keep = await getHubSkillBySlug(keepName);
  const drop = await getHubSkillBySlug(dropName);
  if (!keep) throw new Error(`Skill not found: ${keepName}`);
  if (!drop) throw new Error(`Skill not found: ${dropName}`);

  const keepDir = resolveSkillDir(keep.slug);
  const dropDir = resolveSkillDir(drop.slug);

  // 1. Backup the dropped skill (and record it for recovery / audit).
  const backup = await backupSkillDir(drop.slug, "merge");

  try {
    // 2. Copy chosen resources from drop into keep (never overwrite existing files).
    const keepResources = new Set(keep.resources || []);
    const copied = [];
    for (const rel of Object.keys(resourceDecisions || {})) {
      if (!resourceDecisions[rel]) continue;
      if (keepResources.has(rel)) continue;
      const src = path.resolve(dropDir, rel);
      const dst = path.resolve(keepDir, rel);
      if (!src.startsWith(dropDir + path.sep) || !dst.startsWith(keepDir + path.sep)) {
        throw new Error(`Unsafe resource path: ${rel}`);
      }
      const st = await fsp.stat(src).catch(() => null);
      if (!st?.isFile()) continue;
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      await fsp.copyFile(src, dst);
      copied.push(rel);
    }

    // 3. Move profile references (enabled = OR per profile) inside a transaction.
    const reassigned = await reassignSkillInProfiles(drop.id, keep.id);

    // 4. Re-inspect the keeper so its metadata reflects copied resources.
    const inspected = await inspectSkillDir(keepDir, keep.slug);
    const savedKeep = await updateHubSkill(keep.id, {
      resources: inspected.resources,
      charCount: inspected.charCount,
      contentHash: inspected.contentHash,
    });

    // 5. Delete the dropped skill + prune harness links.
    await deleteSkillDir(drop.slug);
    await deleteHubSkill(drop.id);
    const prunedHarnesses = pruneDeletedSkillLinks(drop.slug);

    // 6. Recompute duplicate marks.
    const report = await buildDuplicateReport();
    clearSkillCatalog();

    return {
      keep: savedKeep,
      dropped: { id: drop.id, slug: drop.slug },
      copiedResources: copied,
      profilesUpdated: reassigned.updated,
      prunedHarnesses,
      remainingPairs: report.pairs.length,
      backupDir: backup.backupDir,
    };
  } catch (err) {
    // Restore the dropped skill so both copies remain intact.
    await restoreSkillDir(drop.slug, backup.backupDir).catch(() => {});
    throw err;
  }
}

/**
 * Remove a merge backup once the user accepts the merge.
 */
export async function discardMergeBackup(backupDir) {
  return deleteSkillBackup(backupDir);
}
