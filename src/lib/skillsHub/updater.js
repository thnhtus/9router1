// Skill update lifecycle: remote snapshot check, apply with version backup,
// and rollback. The remote fetch reuses the importer's staging pipeline so the
// same SSRF guard, depth/file/size limits and GitHub headers apply here.
//
// Status model (skillsHub.updateStatus):
//   unknown      never checked
//   current      remote hash equals local hash
//   outdated     remote differs and local still matches the last recorded version
//   modified     local was edited by hand since the last recorded version
//   unreachable  the source could not be fetched (network, 404, rate limit)

import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  getHubSkillBySlug,
  upsertHubSkill,
  updateHubSkill,
  insertSkillVersion,
  latestSkillVersion,
  listSkillVersions,
} from "@/lib/db/repos/skillsHubRepo.js";
import { fetchSkillSourceToStage } from "./importer.js";
import {
  getSkillsStoreDir,
  resolveSkillDir,
  inspectSkillDir as inspectDir,
  copyDirDereferenced,
  backupSkillDir,
  restoreSkillDir,
  deleteSkillBackup,
  readSkillContent,
  listSkillResources,
  parseSkillFrontmatter,
} from "./store.js";
import { clearSkillCatalog } from "@/lib/piSkills.js";
import { SKILL_UPDATE_CHECK_TTL_MIN, SKILL_VERSION_RETENTION } from "@/shared/constants/skills.js";

const UPDATABLE_SOURCE_TYPES = new Set(["github", "url", "builtin"]);

function hashText(raw) {
  return crypto.createHash("sha256").update(raw, "utf-8").digest("hex");
}

async function hashDir(dir) {
  // Directory-independent content hash: sorted relative path + file sha.
  const entries = [];
  async function walk(cur, rel) {
    const list = await fsp.readdir(cur, { withFileTypes: true }).catch(() => []);
    for (const ent of list.sort((a, b) => a.name.localeCompare(b.name))) {
      if (ent.name === ".git" || ent.name === "node_modules" || ent.name === ".DS_Store") continue;
      const relPath = rel ? `${rel}/${ent.name}` : ent.name;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) await walk(full, relPath);
      else if (ent.isFile()) {
        const buf = await fsp.readFile(full);
        entries.push(`${relPath}:${crypto.createHash("sha256").update(buf).digest("hex")}`);
      }
    }
  }
  await walk(dir, "");
  return hashText(entries.join("\n"));
}

function summarizeDiff(localFiles, remoteFiles) {
  const local = new Map(localFiles.map((f) => [f.path, f.sha]));
  const remote = new Map(remoteFiles.map((f) => [f.path, f.sha]));
  const added = [...remote.keys()].filter((p) => !local.has(p));
  const removed = [...local.keys()].filter((p) => !remote.has(p));
  const changed = [...remote.keys()].filter((p) => local.has(p) && local.get(p) !== remote.get(p));
  return {
    added,
    removed,
    changed,
    filesChanged: added.length + removed.length + changed.length,
  };
}

function isUpdatable(skill) {
  return Boolean(skill && skill.sourceRef && UPDATABLE_SOURCE_TYPES.has(skill.sourceType));
}

/**
 * Check remote sources for new versions. Only external-source skills with a
 * recorded sourceRef are checked. Results are cached for
 * SKILL_UPDATE_CHECK_TTL_MIN minutes unless `force` is set.
 */
export async function checkUpdates({ slugs = null, force = false, fetcher } = {}) {
  const all = [];
  // listHubSkills is imported lazily to keep this module's import graph small.
  const { listHubSkills } = await import("@/lib/db/repos/skillsHubRepo.js");
  for (const s of await listHubSkills()) all.push(s);

  const targets = (Array.isArray(slugs) && slugs.length
    ? all.filter((s) => slugs.includes(s.slug))
    : all.filter(isUpdatable)
  ).filter(isUpdatable);

  const ttlMs = SKILL_UPDATE_CHECK_TTL_MIN * 60 * 1000;
  const items = [];

  for (const skill of targets) {
    const checkedAt = skill.lastCheckedAt ? Date.parse(skill.lastCheckedAt) : 0;
    if (!force && checkedAt && Date.now() - checkedAt < ttlMs && skill.updateStatus !== "unknown") {
      items.push({ slug: skill.slug, status: skill.updateStatus, cached: true });
      continue;
    }

    const localDir = resolveSkillDir(skill.slug);
    const localHash = await hashDir(localDir).catch(() => null);
    const lastVersion = await latestSkillVersion(skill.id);
    const modified = Boolean(lastVersion && localHash && localHash !== lastVersion.contentHash);

    let stage = null;
    try {
      stage = await fetchSkillSourceToStage({ url: skill.sourceRef, fetcher });
      const remoteHash = await hashDir(stage.stageDir);
      const remoteFiles = await listFilesWithSha(stage.stageDir);
      const localFiles = await listFilesWithSha(localDir);
      const fm = parseSkillFrontmatter(stage.rawMd);
      if (!fm.description && !fm.name) {
        throw new Error("Remote SKILL.md has no valid frontmatter");
      }

      let status;
      if (modified) status = "modified";
      else if (remoteHash === localHash) status = "current";
      else status = "outdated";

      const updated = await updateHubSkill(skill.id, {
        updateStatus: status,
        lastCheckedAt: new Date().toISOString(),
      });
      items.push({
        slug: skill.slug,
        status,
        cached: false,
        remoteHash,
        diff: summarizeDiff(localFiles, remoteFiles),
        name: fm.name || updated?.name,
        description: fm.description,
      });
    } catch (err) {
      await updateHubSkill(skill.id, {
        updateStatus: "unreachable",
        lastCheckedAt: new Date().toISOString(),
      });
      items.push({ slug: skill.slug, status: "unreachable", cached: false, error: err.message });
    } finally {
      if (stage?.stageDir) {
        await fsp.rm(stage.stageDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  return { items, checked: items.filter((i) => !i.cached).length };
}

async function listFilesWithSha(dir) {
  const out = [];
  async function walk(cur, rel) {
    const list = await fsp.readdir(cur, { withFileTypes: true }).catch(() => []);
    for (const ent of list.sort((a, b) => a.name.localeCompare(b.name))) {
      if (ent.name === ".git" || ent.name === "node_modules" || ent.name === ".DS_Store") continue;
      const relPath = rel ? `${rel}/${ent.name}` : ent.name;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) await walk(full, relPath);
      else if (ent.isFile()) {
        const buf = await fsp.readFile(full);
        out.push({
          path: relPath,
          sha: crypto.createHash("sha256").update(buf).digest("hex"),
          bytes: buf.length,
        });
      }
    }
  }
  await walk(dir, "");
  return out;
}

/**
 * Apply a remote update. Refuses when the local copy was edited by hand unless
 * `force` is set. The current directory is backed up first so rollback always
 * has a target.
 */
export async function applyUpdate(slug, { force = false, fetcher } = {}) {
  const skill = await getHubSkillBySlug(slug);
  if (!skill) throw new Error(`Skill not found: ${slug}`);
  if (!isUpdatable(skill)) {
    throw new Error(`Skill "${slug}" has no external source to update from (sourceType=${skill.sourceType})`);
  }

  const localDir = resolveSkillDir(skill.slug);
  const localHash = await hashDir(localDir).catch(() => null);
  // A version only describes the copy it was taken from: a backup records the
  // pre-update state, a rollback records the restored state. "Edited by hand"
  // therefore means the current hash matches neither SKILL.md hash recorded in
  // the history, not merely "differs from the newest entry".
  const lastVersion = await latestSkillVersion(skill.id);
  const localSkillMdHash = await hashText(await fsp.readFile(path.join(localDir, "SKILL.md"), "utf-8").catch(() => ""));
  const knownSkillMd = new Set(
    (lastVersion?.files || []).map((f) => (f.path === "SKILL.md" ? f.sha : null)).filter(Boolean)
  );
  const edited = Boolean(
    lastVersion && localHash && localHash !== lastVersion.contentHash && !knownSkillMd.has(localSkillMdHash)
  );
  if (!force && edited) {
    throw new Error(
      `Skill "${slug}" was edited locally since the last version. Re-send with force to overwrite, or keep your edits.`
    );
  }

  let stage = null;
  try {
    stage = await fetchSkillSourceToStage({ url: skill.sourceRef, fetcher });
    const fm = parseSkillFrontmatter(stage.rawMd);
    if (!fm.name && !fm.description) {
      throw new Error("Remote SKILL.md has no valid frontmatter");
    }
    const remoteFiles = await listFilesWithSha(stage.stageDir);

    // Snapshot the current state before overwriting.
    const backup = await backupSkillDir(skill.slug, "update");
    const { pruned } = await insertSkillVersion(
      {
        skillId: skill.id,
        slug: skill.slug,
        reason: "update",
        sourceRef: skill.sourceRef,
        contentHash: localHash || backup.files.map((f) => f.sha).join(":"),
        files: backup.files,
        backupDir: backup.backupDir,
      },
      { retention: SKILL_VERSION_RETENTION }
    );
    for (const old of pruned) {
      await deleteSkillBackup(old.backupDir).catch(() => {});
    }

    await copyDirDereferenced(stage.stageDir, localDir);
    const inspected = await inspectDir(localDir, skill.slug);
    const saved = await upsertHubSkill({
      ...inspected,
      slug: skill.slug,
      sourceType: skill.sourceType,
      sourceRef: skill.sourceRef,
      updateStatus: "current",
      lastCheckedAt: new Date().toISOString(),
    });
    clearSkillCatalog();
    return { skill: saved, changedFiles: remoteFiles.length, prunedVersions: pruned.length };
  } finally {
    if (stage?.stageDir) {
      await fsp.rm(stage.stageDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/**
 * Roll back one step: restore the most recent backup, then record a
 * `rollback` version so repeated rollbacks keep moving backwards.
 */
export async function rollbackSkill(slug) {
  const skill = await getHubSkillBySlug(slug);
  if (!skill) throw new Error(`Skill not found: ${slug}`);

  const versions = await listSkillVersions(skill.id);
  const target = versions.find((v) => v.backupDir);
  if (!target) throw new Error(`No saved version to roll back to for "${slug}"`);

  await restoreSkillDir(skill.slug, target.backupDir);
  const inspected = await inspectDir(resolveSkillDir(skill.slug), skill.slug);
  const saved = await upsertHubSkill({
    ...inspected,
    slug: skill.slug,
    sourceType: skill.sourceType,
    sourceRef: skill.sourceRef,
    updateStatus: "unknown",
    lastCheckedAt: null,
  });

  const backup = await backupSkillDir(skill.slug, "rollback");
  const { pruned } = await insertSkillVersion(
    {
      skillId: skill.id,
      slug: skill.slug,
      reason: "rollback",
      sourceRef: target.sourceRef,
      contentHash: target.contentHash,
      files: backup.files,
      backupDir: backup.backupDir,
    },
    { retention: SKILL_VERSION_RETENTION }
  );
  for (const old of pruned) {
    await deleteSkillBackup(old.backupDir).catch(() => {});
  }

  clearSkillCatalog();
  return { skill: saved, restoredFrom: target.id };
}

/** Read a skill plus its version history for the detail drawer. */
export async function getSkillVersions(slug) {
  const skill = await getHubSkillBySlug(slug);
  if (!skill) throw new Error(`Skill not found: ${slug}`);
  const versions = await listSkillVersions(skill.id);
  return { slug: skill.slug, versions };
}

export { readSkillContent, getSkillsStoreDir, listSkillResources };
