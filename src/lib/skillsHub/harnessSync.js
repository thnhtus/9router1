// Local harness discovery & manifest-tracked symlink sync engine for Skills Hub.
// The canonical store is the shared ~/.agents/skills root (agentskills.io
// convention), so every harness either reads it natively or links to it.
// Operates strictly on fixed, known user-home skill directories.
// Never uses fs.existsSync() to test symlink presence (broken symlinks return false and cause EEXIST).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getSkillsStoreDir } from "./store.js";

const MANIFEST_NAME = ".9router-skills-manifest.json";
const BACKUP_DIR_NAME = ".bak-skills-hub";
const MANAGED_BY = "9router-skills-hub";

function getHomeDir(overrideHome) {
  return overrideHome || process.env.SKILLS_HUB_TEST_HOME || os.homedir();
}

function getStoreDir(overrideStore) {
  return path.resolve(overrideStore || getSkillsStoreDir());
}

/** True when this harness directory IS the canonical store (no linking needed). */
function isCanonicalStoreDir(def, storeDir) {
  return path.resolve(def.skillsDir) === path.resolve(storeDir);
}

export function getSkillHarnessDefinitions(overrideHome) {
  const home = getHomeDir(overrideHome);
  return [
    {
      id: "claude-code",
      name: "Claude Code",
      detectPaths: [path.join(home, ".claude"), path.join(home, ".claude.json")],
      skillsDir: path.join(home, ".claude", "skills"),
      displayPath: "~/.claude/skills",
      isSharedRoot: false,
    },
    {
      id: "codex",
      name: "Codex CLI",
      detectPaths: [path.join(home, ".codex")],
      skillsDir: path.join(home, ".codex", "skills"),
      displayPath: "~/.codex/skills",
      isSharedRoot: false,
    },
    {
      id: "hermes",
      name: "Hermes",
      detectPaths: [path.join(home, ".hermes")],
      skillsDir: path.join(home, ".hermes", "skills"),
      displayPath: "~/.hermes/skills",
      isSharedRoot: false,
    },
    {
      id: "agy",
      name: "Antigravity (AGY)",
      detectPaths: [path.join(home, ".gemini", "antigravity-cli"), path.join(home, ".gemini", "config")],
      skillsDir: path.join(home, ".gemini", "config", "skills"),
      displayPath: "~/.gemini/config/skills",
      isSharedRoot: false,
    },
    {
      id: "commandcode",
      name: "CommandCode",
      detectPaths: [path.join(home, ".commandcode")],
      skillsDir: path.join(home, ".commandcode", "skills"),
      displayPath: "~/.commandcode/skills",
      isSharedRoot: false,
    },
    {
      id: "cursor",
      name: "Cursor",
      detectPaths: [path.join(home, ".cursor")],
      skillsDir: path.join(home, ".cursor", "skills"),
      displayPath: "~/.cursor/skills",
      isSharedRoot: false,
    },
    {
      id: "pi",
      name: "Pi",
      detectPaths: [path.join(home, ".pi", "agent")],
      skillsDir: path.join(home, ".pi", "agent", "skills"),
      displayPath: "~/.pi/agent/skills",
      isSharedRoot: false,
    },
    {
      id: "agents-shared",
      name: "Shared (~/.agents)",
      detectPaths: [path.join(home, ".agents")],
      skillsDir: path.join(home, ".agents", "skills"),
      displayPath: "~/.agents/skills",
      isSharedRoot: true,
      isCanonicalStore: true,
    },
  ];
}

export function safeLstat(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
    throw err;
  }
}

function resolveLinkTarget(entryPath) {
  try {
    const raw = fs.readlinkSync(entryPath);
    return path.resolve(path.dirname(entryPath), raw);
  } catch {
    return null;
  }
}

function isInsideDir(baseDir, targetPath) {
  if (!baseDir || !targetPath) return false;
  const base = path.resolve(baseDir);
  const target = path.resolve(targetPath);
  return target === base || target.startsWith(base + path.sep);
}

function readManifest(skillsDir) {
  const mfPath = path.join(skillsDir, MANIFEST_NAME);
  try {
    const raw = fs.readFileSync(mfPath, "utf-8");
    const parsed = JSON.parse(raw);
    if (parsed && parsed.managedBy === MANAGED_BY && parsed.links && typeof parsed.links === "object") {
      return {
        managedBy: MANAGED_BY,
        version: Number(parsed.version) || 1,
        profileSlug: typeof parsed.profileSlug === "string" ? parsed.profileSlug : null,
        syncedAt: typeof parsed.syncedAt === "string" ? parsed.syncedAt : null,
        links: { ...parsed.links },
      };
    }
  } catch {
    /* missing or malformed manifest */
  }
  return null;
}

function writeManifest(skillsDir, { profileSlug, links }) {
  const mfPath = path.join(skillsDir, MANIFEST_NAME);
  const tmpPath = `${mfPath}.tmp-${process.pid}-${Date.now()}`;
  const payload = {
    managedBy: MANAGED_BY,
    version: 1,
    profileSlug: profileSlug || "default",
    syncedAt: new Date().toISOString(),
    links,
  };
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + "\n", "utf-8");
  fs.renameSync(tmpPath, mfPath);
}

function isHubManagedEntry(slug, entryPath, lstat, manifest, storeDir) {
  if (!lstat || !lstat.isSymbolicLink()) return false;
  if (manifest?.links && Object.prototype.hasOwnProperty.call(manifest.links, slug)) {
    return true;
  }
  const target = resolveLinkTarget(entryPath);
  return Boolean(target && isInsideDir(storeDir, target));
}

function symlinkType() {
  return process.platform === "win32" ? "junction" : "dir";
}

function createDirSymlink(targetDir, linkPath) {
  fs.symlinkSync(targetDir, linkPath, symlinkType());
}

export function inspectSkillHarness(def, storeDir) {
  const installed = def.detectPaths.some((p) => fs.existsSync(p));
  const manifest = readManifest(def.skillsDir);
  const managedSlugs = [];
  const unmanagedSlugs = [];
  const brokenLinks = [];
  const isCanonical = isCanonicalStoreDir(def, storeDir) || Boolean(def.isCanonicalStore);

  let entries = [];
  try {
    entries = fs.readdirSync(def.skillsDir);
  } catch {
    entries = [];
  }

  for (const name of entries.sort()) {
    if (name.startsWith(".") || name === MANIFEST_NAME || name === BACKUP_DIR_NAME) continue;
    const entryPath = path.join(def.skillsDir, name);
    const lst = safeLstat(entryPath);
    if (!lst) continue;

    if (isCanonical) {
      // Every skill dir in the canonical store is, by definition, a Hub skill.
      if (lst.isSymbolicLink()) {
        if (!fs.existsSync(entryPath)) brokenLinks.push(name);
        managedSlugs.push(name);
      } else if (lst.isDirectory()) {
        managedSlugs.push(name);
      }
      continue;
    }

    if (lst.isSymbolicLink()) {
      const broken = !fs.existsSync(entryPath);
      if (broken) brokenLinks.push(name);
      if (isHubManagedEntry(name, entryPath, lst, manifest, storeDir)) {
        managedSlugs.push(name);
      } else {
        unmanagedSlugs.push(name);
      }
    } else if (lst.isDirectory()) {
      unmanagedSlugs.push(name);
    }
  }

  return {
    id: def.id,
    name: def.name,
    isSharedRoot: Boolean(def.isSharedRoot),
    isCanonicalStore: isCanonical,
    installed,
    skillsDir: def.skillsDir,
    displayPath: def.displayPath,
    synced: isCanonical || Boolean(manifest) || managedSlugs.length > 0,
    profileSlug: manifest?.profileSlug || null,
    syncedAt: manifest?.syncedAt || null,
    managedCount: managedSlugs.length,
    unmanagedCount: unmanagedSlugs.length,
    brokenLinks,
    managedSlugs,
    unmanagedSlugs,
  };
}

export function inspectAllSkillHarnesses({ homeDir, storeDir } = {}) {
  const resolvedStore = getStoreDir(storeDir);
  return getSkillHarnessDefinitions(homeDir).map((def) => inspectSkillHarness(def, resolvedStore));
}

function backupUnmanagedEntry(skillsDir, slug, entryPath, lstat) {
  if (lstat.isSymbolicLink()) {
    fs.unlinkSync(entryPath);
    return;
  }
  const backupRoot = path.join(skillsDir, BACKUP_DIR_NAME);
  fs.mkdirSync(backupRoot, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(backupRoot, `${slug}-${stamp}`);
  fs.renameSync(entryPath, backupPath);
}

export function syncSkillHarnesses({
  harnessIds = null,
  profileSlug = "default",
  skills = [],
  action = "sync",
  replaceConflicts = false,
  homeDir,
  storeDir,
} = {}) {
  const resolvedStore = getStoreDir(storeDir);
  const defs = getSkillHarnessDefinitions(homeDir);
  const byId = new Map(defs.map((d) => [d.id, d]));

  let targetDefs;
  if (Array.isArray(harnessIds) && harnessIds.length > 0) {
    targetDefs = harnessIds.map((id) => byId.get(id)).filter(Boolean);
  } else {
    // Sync All targets every installed harness except the canonical store itself.
    // agents-shared (~/.agents/skills) is where the skills already live, so it is
    // never a link target even when storeDir is overridden for tests.
    targetDefs = defs.filter(
      (d) =>
        !d.isCanonicalStore &&
        !isCanonicalStoreDir(d, resolvedStore) &&
        d.detectPaths.some((p) => fs.existsSync(p)),
    );
  }
  // The canonical store always holds the skills; it must never be a sync target
  // (linking a dir onto itself would shadow or delete the real content).
  targetDefs = targetDefs.filter((d) => !isCanonicalStoreDir(d, resolvedStore));

  const desiredSkills = [];
  const desiredSlugSet = new Set();
  for (const s of skills || []) {
    const slug = String(s?.slug || "").trim().toLowerCase();
    if (!slug || desiredSlugSet.has(slug)) continue;
    const targetPath = path.join(/*turbopackIgnore: true*/ resolvedStore, slug);
    const st = safeLstat(targetPath);
    if (!st || !st.isDirectory()) continue;
    desiredSlugSet.add(slug);
    desiredSkills.push({ slug, targetPath });
  }

  const results = [];

  for (const def of targetDefs) {
    try {
      const manifest = readManifest(def.skillsDir);
      if (action === "unsync") {
        let removed = 0;
        let entries = [];
        try {
          entries = fs.readdirSync(def.skillsDir);
        } catch {
          entries = [];
        }
        for (const name of entries) {
          if (name.startsWith(".") || name === MANIFEST_NAME || name === BACKUP_DIR_NAME) continue;
          const entryPath = path.join(def.skillsDir, name);
          const lst = safeLstat(entryPath);
          if (isHubManagedEntry(name, entryPath, lst, manifest, resolvedStore)) {
            fs.unlinkSync(entryPath);
            removed++;
          }
        }
        const mfPath = path.join(def.skillsDir, MANIFEST_NAME);
        if (safeLstat(mfPath)) fs.unlinkSync(mfPath);

        results.push({
          id: def.id,
          name: def.name,
          ok: true,
          action: "unsynced",
          linked: 0,
          unchanged: 0,
          removed,
          replaced: 0,
          conflicts: [],
        });
        continue;
      }

      fs.mkdirSync(def.skillsDir, { recursive: true });
      let linked = 0;
      let unchanged = 0;
      let removed = 0;
      let replaced = 0;
      const conflicts = [];
      const nextLinks = {};

      // 1. Remove stale Hub-managed symlinks not present in desiredSkills
      const existingEntries = fs.readdirSync(def.skillsDir);
      for (const name of existingEntries) {
        if (name.startsWith(".") || name === MANIFEST_NAME || name === BACKUP_DIR_NAME) continue;
        if (desiredSlugSet.has(name)) continue;
        const entryPath = path.join(def.skillsDir, name);
        const lst = safeLstat(entryPath);
        if (isHubManagedEntry(name, entryPath, lst, manifest, resolvedStore)) {
          fs.unlinkSync(entryPath);
          removed++;
        }
      }

      // 2. Link / verify every desired skill
      for (const { slug, targetPath } of desiredSkills) {
        const entryPath = path.join(def.skillsDir, slug);
        const lst = safeLstat(entryPath);

        if (!lst) {
          createDirSymlink(targetPath, entryPath);
          nextLinks[slug] = targetPath;
          linked++;
          continue;
        }

        if (lst.isSymbolicLink()) {
          const curTarget = resolveLinkTarget(entryPath);
          const broken = !fs.existsSync(entryPath);
          if (!broken && curTarget && path.resolve(/*turbopackIgnore: true*/ curTarget) === path.resolve(targetPath)) {
            nextLinks[slug] = targetPath;
            unchanged++;
            continue;
          }
          if (isHubManagedEntry(slug, entryPath, lst, manifest, resolvedStore)) {
            fs.unlinkSync(entryPath);
            createDirSymlink(targetPath, entryPath);
            nextLinks[slug] = targetPath;
            linked++;
            continue;
          }
        }

        // Unmanaged directory, file, or external symlink
        if (!replaceConflicts) {
          conflicts.push({ slug, reason: "unmanaged_exists" });
          continue;
        }
        backupUnmanagedEntry(def.skillsDir, slug, entryPath, lst);
        createDirSymlink(targetPath, entryPath);
        nextLinks[slug] = targetPath;
        replaced++;
      }

      writeManifest(def.skillsDir, { profileSlug, links: nextLinks });

      results.push({
        id: def.id,
        name: def.name,
        ok: true,
        action: "synced",
        linked,
        unchanged,
        removed,
        replaced,
        conflicts,
      });
    } catch (err) {
      results.push({
        id: def.id,
        name: def.name,
        ok: false,
        error: err.message,
      });
    }
  }

  return {
    action,
    profileSlug,
    results,
    harnesses: inspectAllSkillHarnesses({ homeDir, storeDir: resolvedStore }),
  };
}

/**
 * Remove Hub-managed symlinks for a deleted skill slug across all harnesses
 * and update each harness's manifest cleanly.
 */
export function pruneDeletedSkillLinks(slug, { homeDir, storeDir } = {}) {
  const normalized = String(slug || "").trim().toLowerCase();
  if (!normalized) return [];
  const resolvedStore = getStoreDir(storeDir);
  const defs = getSkillHarnessDefinitions(homeDir);
  const pruned = [];

  for (const def of defs) {
    const manifest = readManifest(def.skillsDir);
    const entryPath = path.join(def.skillsDir, normalized);
    const lst = safeLstat(entryPath);
    let touched = false;

    if (lst && isHubManagedEntry(normalized, entryPath, lst, manifest, resolvedStore)) {
      fs.unlinkSync(entryPath);
      touched = true;
    }
    if (manifest && Object.prototype.hasOwnProperty.call(manifest.links, normalized)) {
      delete manifest.links[normalized];
      writeManifest(def.skillsDir, {
        profileSlug: manifest.profileSlug || "default",
        links: manifest.links,
      });
      touched = true;
    }
    if (touched) pruned.push(def.id);
  }
  return pruned;
}
