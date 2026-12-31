// Canonical filesystem store for Skills Hub (~/.agents/skills/<slug>/).
// Uses the agentskills.io cross-client convention so Claude Code, Codex, Pi,
// AGY, Cursor and Hermes all discover the same folder natively.
// Strictly enforces path and symlink confinement, computes structural scores,
// and reconciles disk state with SQLite metadata.

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { parseYAML } from "confbox";
import { getDataDir } from "@/lib/dataDir.js";
import { scoreSkill } from "@/shared/utils/skillScore.js";
import { skillCategory, clearSkillCatalog } from "@/lib/piSkills.js";
import {
  listHubSkills,
  getHubSkillBySlug,
  upsertHubSkill,
  deleteHubSkill,
  validateSkillSlug,
} from "@/lib/db/repos/skillsHubRepo.js";
import { removeSkillFromAllProfiles } from "@/lib/db/repos/skillProfilesRepo.js";

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---/;
const SKIP_ENTRIES = new Set([".git", "node_modules", ".DS_Store"]);

/**
 * Shared cross-client skills root (~/.agents/skills). This is the single store
 * every supported harness reads natively, per the agentskills.io convention.
 */
export function getSharedSkillsDir(homeDir) {
  return path.join(homeDir || os.homedir(), ".agents", "skills");
}

/**
 * Legacy per-data-dir store (<DATA_DIR>/skills) kept only for migration of
 * existing installs. Never used as the active store anymore.
 */
export function getLegacySkillsStoreDir() {
  return path.resolve(path.join(getDataDir(), "skills"));
}

export function getSkillsStoreDir() {
  const dir = path.resolve(/*turbopackIgnore: true*/ process.env.SKILLS_HUB_DIR || getSharedSkillsDir());
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolveSkillDir(slug) {
  const normalized = String(slug || "").trim().toLowerCase();
  validateSkillSlug(normalized);
  const base = getSkillsStoreDir();
  const target = path.resolve(base, normalized);
  if (path.dirname(target) !== base || path.basename(target) !== normalized) {
    throw new Error(`Invalid skill path for slug "${slug}"`);
  }
  return target;
}

function parseTagsValue(val) {
  if (Array.isArray(val)) {
    return val.map((x) => String(x || "").trim()).filter(Boolean);
  }
  if (typeof val === "string") {
    return val
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((x) => x.replace(/^["']|["']$/g, "").trim())
      .filter(Boolean);
  }
  return [];
}

export function parseSkillFrontmatter(raw = "") {
  const m = String(raw || "").match(FRONTMATTER_RE);
  const fm = m ? m[1] : "";
  if (!fm) {
    return { name: "", description: "", license: "", allowedTools: "", tags: [] };
  }

  try {
    const parsed = parseYAML(fm);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return {
        name: typeof parsed.name === "string" ? parsed.name.trim() : "",
        description: typeof parsed.description === "string" ? parsed.description.trim() : "",
        license: typeof parsed.license === "string" ? parsed.license.trim() : "",
        allowedTools: typeof parsed["allowed-tools"] === "string" ? parsed["allowed-tools"].trim() : "",
        tags: parseTagsValue(parsed.tags),
      };
    }
  } catch {
    /* Fallback to line extraction when YAML has unquoted colons/special chars */
  }

  const pick = (key) => {
    const line = fm.match(new RegExp(`^${key}:\\s*(.*)$`, "m"))?.[1] || "";
    return line.replace(/^["']|["']$/g, "").trim();
  };

  return {
    name: pick("name"),
    description: pick("description"),
    license: pick("license"),
    allowedTools: pick("allowed-tools"),
    tags: parseTagsValue(pick("tags")),
  };
}

export async function listSkillResources(dirPath, { maxDepth = 3, maxEntries = 100 } = {}) {
  const out = [];
  async function walk(curDir, relPrefix, depth) {
    if (depth > maxDepth || out.length >= maxEntries) return;
    let entries;
    try {
      entries = await fsp.readdir(curDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (out.length >= maxEntries) break;
      if (SKIP_ENTRIES.has(ent.name)) continue;
      if (depth === 1 && ent.name === "SKILL.md") continue;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        await walk(path.join(curDir, ent.name), rel, depth + 1);
      } else if (ent.isFile() || ent.isSymbolicLink()) {
        out.push(rel);
      }
    }
  }
  await walk(dirPath, "", 1);
  return out;
}

export async function inspectSkillDir(dirPath, slug) {
  let raw = "";
  try {
    raw = await fsp.readFile(path.join(dirPath, "SKILL.md"), "utf-8");
  } catch {
    raw = "";
  }

  const fm = parseSkillFrontmatter(raw);
  const topLevelEntries = await fsp.readdir(dirPath).catch(() => []);
  // scoreSkill expects top-level folder names (references, scripts, assets, examples, templates)
  const { score, grade, signals } = scoreSkill({
    raw,
    dirName: slug,
    resources: topLevelEntries,
  });
  const resources = await listSkillResources(dirPath);
  const contentHash = crypto.createHash("sha256").update(raw, "utf-8").digest("hex");
  const category = skillCategory(slug, fm.description);

  return {
    slug,
    name: fm.name || slug,
    description: fm.description,
    category,
    tags: fm.tags,
    autoScore: score,
    autoGrade: grade,
    signals,
    resources,
    contentHash,
    charCount: raw.length,
  };
}

export async function readSkillContent(slug, { maxBytes = 200_000 } = {}) {
  const skillDir = resolveSkillDir(slug);
  const skillMd = path.join(skillDir, "SKILL.md");
  const raw = await fsp.readFile(skillMd, "utf-8");
  const resources = await listSkillResources(skillDir);
  const truncated = raw.length > maxBytes;
  return {
    path: skillMd,
    raw: truncated ? raw.slice(0, maxBytes) : raw,
    truncated,
    resources,
  };
}

function isInsideRoot(rootReal, targetReal) {
  return targetReal === rootReal || targetReal.startsWith(rootReal + path.sep);
}

export async function readSkillResourceFile(slug, relPath = "SKILL.md", { maxBytes = 32_768 } = {}) {
  if (typeof relPath !== "string" || !relPath.trim() || relPath.includes("\0")) {
    throw new Error("Invalid relative file path");
  }
  if (path.isAbsolute(relPath)) {
    throw new Error("Absolute paths are not allowed");
  }
  const skillDir = resolveSkillDir(slug);
  const target = path.resolve(skillDir, relPath);
  if (!isInsideRoot(skillDir, target)) {
    throw new Error("Path escapes skill directory");
  }

  const rootReal = await fsp.realpath(skillDir);
  const targetReal = await fsp.realpath(/*turbopackIgnore: true*/ target);
  if (!isInsideRoot(rootReal, targetReal)) {
    throw new Error("Symlink escapes skill directory");
  }

  const stat = await fsp.stat(targetReal);
  if (!stat.isFile()) {
    throw new Error("Target is not a readable file");
  }

  const raw = await fsp.readFile(targetReal, "utf-8");
  const truncated = raw.length > maxBytes;
  return {
    file: relPath,
    truncated,
    content: truncated ? `${raw.slice(0, maxBytes)}\n…[truncated]` : raw,
  };
}

export async function writeSkillContent(slug, rawMarkdown, meta = {}) {
  if (typeof rawMarkdown !== "string" || !rawMarkdown.trim()) {
    throw new Error("SKILL.md content is required");
  }
  const normalized = String(slug || "").trim().toLowerCase();
  const skillDir = resolveSkillDir(normalized);
  await fsp.mkdir(skillDir, { recursive: true });

  const targetMd = path.join(skillDir, "SKILL.md");
  const tmpMd = path.join(skillDir, `.SKILL.md.tmp-${crypto.randomUUID()}`);
  try {
    await fsp.writeFile(tmpMd, rawMarkdown, "utf-8");
    await fsp.rename(tmpMd, targetMd);
  } finally {
    await fsp.rm(tmpMd, { force: true }).catch(() => {});
  }

  const inspected = await inspectSkillDir(skillDir, normalized);
  const saved = await upsertHubSkill({
    ...inspected,
    slug: normalized,
    ...(meta.category !== undefined ? { category: meta.category } : {}),
    ...(meta.tags !== undefined ? { tags: meta.tags } : {}),
    ...(meta.enabled !== undefined ? { enabled: meta.enabled } : {}),
    ...(meta.sourceType !== undefined ? { sourceType: meta.sourceType } : {}),
    ...(meta.sourceRef !== undefined ? { sourceRef: meta.sourceRef } : {}),
    ...(meta.userRating !== undefined ? { userRating: meta.userRating } : {}),
  });
  clearSkillCatalog();
  return saved;
}

/**
 * Copy a local skill directory into destDir atomically via staging folder.
 * Dereferences internal symlinks while rejecting any symlink pointing outside srcDir.
 */
export async function copyDirDereferenced(srcDir, destDir) {
  const srcStat = await fsp.stat(srcDir).catch(() => null);
  if (!srcStat || !srcStat.isDirectory()) {
    throw new Error(`Source skill directory does not exist: ${srcDir}`);
  }
  const srcRootReal = await fsp.realpath(srcDir);
  const parentDir = path.dirname(destDir);
  await fsp.mkdir(parentDir, { recursive: true });

  const stageDir = path.join(parentDir, `.tmp-${path.basename(destDir)}-${crypto.randomUUID()}`);
  const backupDir = path.join(parentDir, `.tmp-old-${path.basename(destDir)}-${crypto.randomUUID()}`);

  async function copyWalk(curSrc, curDst) {
    await fsp.mkdir(curDst, { recursive: true });
    const entries = await fsp.readdir(curSrc);
    for (const name of entries) {
      if (SKIP_ENTRIES.has(name)) continue;
      const srcPath = path.join(curSrc, name);
      const dstPath = path.join(curDst, name);
      const lst = await fsp.lstat(srcPath);
      if (lst.isSymbolicLink()) {
        const real = await fsp.realpath(srcPath).catch(() => null);
        if (!real || !isInsideRoot(srcRootReal, real)) {
          throw new Error(`Blocked symlink escaping skill root: ${name}`);
        }
        const realStat = await fsp.stat(real);
        if (realStat.isDirectory()) {
          await copyWalk(real, dstPath);
        } else if (realStat.isFile()) {
          await fsp.copyFile(real, dstPath);
        }
      } else if (lst.isDirectory()) {
        await copyWalk(srcPath, dstPath);
      } else if (lst.isFile()) {
        await fsp.copyFile(srcPath, dstPath);
      }
    }
  }

  let movedOld = false;
  try {
    await copyWalk(srcRootReal, stageDir);
    if (fs.existsSync(destDir)) {
      await fsp.rename(destDir, backupDir);
      movedOld = true;
    }
    await fsp.rename(stageDir, destDir);
    if (movedOld) {
      await fsp.rm(backupDir, { recursive: true, force: true }).catch(() => {});
    }
  } catch (err) {
    if (movedOld && !fs.existsSync(destDir) && fs.existsSync(backupDir)) {
      await fsp.rename(backupDir, destDir).catch(() => {});
    }
    await fsp.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

export async function deleteSkillDir(slug) {
  const skillDir = resolveSkillDir(slug);
  await fsp.rm(skillDir, { recursive: true, force: true });
}

// ─── Skill backups (version snapshots on disk) ───────────────────────────
// Each backup lives under <DATA_DIR>/skill-backups/<slug>/<timestamp>-<rand>/.
// Only SKILL_VERSION_RETENTION backups are kept per skill; version rows in
// SQLite point at these directories for rollback.

export function getSkillBackupsRoot() {
  return path.resolve(path.join(getDataDir(), "skill-backups"));
}

async function listBackupFiles(dir) {
  const out = [];
  async function walk(cur, rel) {
    const entries = await fsp.readdir(cur, { withFileTypes: true }).catch(() => []);
    for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP_ENTRIES.has(ent.name)) continue;
      const relPath = rel ? `${rel}/${ent.name}` : ent.name;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        await walk(full, relPath);
      } else if (ent.isFile()) {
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
 * Copy a skill directory into the backup store. Returns
 * { backupDir, files: [{ path, sha, bytes }] }.
 */
export async function backupSkillDir(slug, reason = "update") {
  const normalized = String(slug || "").trim().toLowerCase();
  validateSkillSlug(normalized);
  const skillDir = resolveSkillDir(normalized);
  const st = await fsp.stat(skillDir).catch(() => null);
  if (!st?.isDirectory()) throw new Error(`Skill directory does not exist: ${normalized}`);

  const root = getSkillBackupsRoot();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = path.join(root, normalized, `${stamp}-${crypto.randomUUID().slice(0, 8)}`);
  await fsp.mkdir(path.dirname(dest), { recursive: true });

  // Copy without following symlinks out of the skill root.
  await copyDirDereferenced(skillDir, dest);
  const files = await listBackupFiles(dest);
  return { backupDir: dest, files, reason };
}

/**
 * Replace a skill's directory with a backup. `backupDir` must resolve inside
 * the backup store; the skill root is re-created atomically via staging.
 */
export async function restoreSkillDir(slug, backupDir) {
  const normalized = String(slug || "").trim().toLowerCase();
  validateSkillSlug(normalized);
  if (!backupDir) throw new Error("backupDir is required");

  const root = getSkillBackupsRoot();
  await fsp.mkdir(root, { recursive: true });
  const rootReal = await fsp.realpath(root);
  const backupReal = await fsp.realpath(backupDir).catch(() => null);
  if (!backupReal || !isInsideRoot(rootReal, backupReal)) {
    throw new Error("Backup path escapes the skill-backups store");
  }
  const st = await fsp.stat(backupReal);
  if (!st.isDirectory()) throw new Error("Backup is not a directory");

  await copyDirDereferenced(backupReal, resolveSkillDir(normalized));
}

/** Remove a backup directory (used when a version is pruned). */
export async function deleteSkillBackup(backupDir) {
  if (!backupDir) return false;
  const root = getSkillBackupsRoot();
  await fsp.mkdir(root, { recursive: true });
  const rootReal = await fsp.realpath(root);
  const targetReal = await fsp.realpath(backupDir).catch(() => null);
  if (!targetReal || !isInsideRoot(rootReal, targetReal)) return false;
  await fsp.rm(targetReal, { recursive: true, force: true });
  return true;
}

export async function reconcileStoreWithDb() {
  const storeDir = getSkillsStoreDir();
  const entries = await fsp.readdir(/*turbopackIgnore: true*/ storeDir).catch(() => []);
  const diskSlugs = new Set();
  let changed = false;

  const existingSkills = await listHubSkills();
  const existingBySlug = new Map(existingSkills.map((s) => [s.slug, s]));

  for (const name of entries.sort()) {
    if (name.startsWith(".")) continue;
    const full = path.join(storeDir, name);
    const st = await fsp.stat(full).catch(() => null);
    if (!st?.isDirectory()) continue;

    let slug;
    try {
      slug = name.trim().toLowerCase();
      validateSkillSlug(slug);
    } catch {
      continue;
    }
    diskSlugs.add(slug);

    const inspected = await inspectSkillDir(full, slug);
    const prev = existingBySlug.get(slug);
    const resMatch = prev && JSON.stringify(prev.resources) === JSON.stringify(inspected.resources);
    if (!prev || prev.contentHash !== inspected.contentHash || !resMatch || prev.name !== inspected.name) {
      await upsertHubSkill({
        ...inspected,
        slug,
        sourceType: prev?.sourceType || "local",
        sourceRef: prev?.sourceRef || null,
      });
      changed = true;
    }
  }

  for (const row of existingSkills) {
    if (!diskSlugs.has(row.slug)) {
      await removeSkillFromAllProfiles(row.id);
      await deleteHubSkill(row.id);
      changed = true;
    }
  }

  if (changed) clearSkillCatalog();
  return listHubSkills();
}

// ─── Trust & provenance (computed, never stored) ────────────────────────
// Trust ranks the origin and the static content of a skill. It is derived on
// every read so it can never drift from the actual files on disk.

const TRUST_RANKS = { high: 3, medium: 2, low: 1 };

const SOURCE_TRUST = {
  builtin: { level: "high", reason: "Shipped by 9Router" },
  local: { level: "medium", reason: "Imported from a local harness" },
  github: { level: "medium", reason: "Installed from GitHub" },
  url: { level: "low", reason: "Installed from an arbitrary URL" },
  ai: { level: "low", reason: "Drafted by an AI, not reviewed" },
};

const EXECUTABLE_RE = /\.(sh|bash|zsh|js|mjs|cjs|ts|py|rb|pl|ps1|exe|bin)$/i;

/** Executable-looking files among a skill's resources. */
export function executableFiles(resources = []) {
  return (Array.isArray(resources) ? resources : []).filter((r) => EXECUTABLE_RE.test(String(r || "")));
}

/**
 * Trust level for a skill: base from sourceType, downgraded when the skill
 * ships executable files. Returns { level, rank, reason, flags }.
 */
export function trustLevel(skill = {}) {
  const base = SOURCE_TRUST[skill.sourceType] || { level: "low", reason: "Unknown origin" };
  const exec = executableFiles(skill.resources);
  const flags = [];
  let level = base.level;
  let reason = base.reason;

  if (exec.length > 0) {
    flags.push(`executable files: ${exec.slice(0, 5).join(", ")}${exec.length > 5 ? "…" : ""}`);
    if (level === "high") level = "medium";
    else if (level === "medium") level = "low";
    reason = `${reason}; contains executable files`;
  }
  if (skill.sourceType === "ai") {
    flags.push("AI-drafted content");
  }

  return { level, rank: TRUST_RANKS[level] || 1, reason, flags };
}

export async function getSkillWithMeta(slugOrId) {
  const byId = await getHubSkillBySlug(slugOrId);
  return byId;
}
