// Unified skill ingestion engine for Skills Hub:
// 1. Local Harness Scan & Dedupe Import
// 2. GitHub Repo / Raw URL Installer (SSRF + redirect guarded via fetchPublic)
// 3. 9Router Built-in Skills Installer

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fetchPublic } from "@/shared/utils/ssrfGuard.js";
import { findDuplicateSkills } from "@/shared/utils/skillDuplicates.js";
import { SKILLS, FEYNMAN_RESEARCH_SKILLS, SKILL_PACKS, getSkillRawUrl } from "@/shared/constants/skills.js";
import { clearSkillCatalog } from "@/lib/piSkills.js";
import {
  listHubSkills,
  getHubSkillBySlug,
  upsertHubSkill,
  normalizeSkillSlug,
  validateSkillSlug,
} from "@/lib/db/repos/skillsHubRepo.js";
import {
  getSkillsStoreDir,
  resolveSkillDir,
  inspectSkillDir,
  copyDirDereferenced,
  parseSkillFrontmatter,
} from "./store.js";
import { getSkillHarnessDefinitions, safeLstat } from "./harnessSync.js";

const MAX_DEPTH = 3;
const MAX_FILES = 40;
const MAX_TOTAL_BYTES = 5 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;

function isInsideDir(baseDir, targetPath) {
  if (!baseDir || !targetPath) return false;
  const base = path.resolve(baseDir);
  const target = path.resolve(targetPath);
  return target === base || target.startsWith(base + path.sep);
}

// ─── 1. Local Harness Scan & Dedupe Import ───────────────────────────────────

async function collectHarnessEntries(def, resolvedStore) {
  // The canonical store is not a harness: scanning it would report every stored
  // skill as "unimported/unmanaged", so skip it entirely.
  if (path.resolve(def.skillsDir) === path.resolve(resolvedStore)) return [];

  let entries = [];
  try {
    entries = await fsp.readdir(def.skillsDir);
  } catch {
    return [];
  }

  const out = [];
  for (const name of entries.sort()) {
    if (name.startsWith(".")) continue;
    const entryPath = path.join(def.skillsDir, name);
    const lst = safeLstat(entryPath);
    if (!lst) continue;

    if (lst.isSymbolicLink()) {
      const real = await fsp.realpath(entryPath).catch(() => null);
      // Ignore broken links or symlinks already pointing into Skills Hub canonical store
      if (!real || isInsideDir(resolvedStore, real)) continue;
    }

    const st = await fsp.stat(entryPath).catch(() => null);
    if (!st?.isDirectory()) continue;

    const slug = normalizeSkillSlug(name);
    if (!slug) continue;
    out.push({ name, slug, entryPath, mtimeMs: st.mtimeMs || 0 });
  }
  return out;
}

/**
 * Lightweight count of local harness skills not yet imported into Skills Hub
 * (avoids reading SKILL.md or running scoreSkill so /status stays fast).
 */
export async function summarizeUnimportedLocalSkills({ homeDir, storeDir } = {}) {
  const resolvedStore = path.resolve(/*turbopackIgnore: true*/ storeDir || getSkillsStoreDir());
  const defs = getSkillHarnessDefinitions(homeDir);
  const hubSkills = await listHubSkills();
  const hubSlugSet = new Set(hubSkills.map((s) => s.slug));

  const byHarness = [];
  const uniqueSlugSet = new Set();
  let totalItems = 0;

  for (const def of defs) {
    const entries = await collectHarnessEntries(def, resolvedStore);
    const unimported = entries.filter((e) => !hubSlugSet.has(e.slug));
    if (unimported.length > 0) {
      byHarness.push({ id: def.id, name: def.name, count: unimported.length });
      totalItems += unimported.length;
      for (const u of unimported) uniqueSlugSet.add(u.slug);
    }
  }

  return {
    totalItems,
    uniqueSlugs: uniqueSlugSet.size,
    byHarness,
    sampleSlugs: [...uniqueSlugSet].sort().slice(0, 8),
  };
}

export async function scanLocalHarnessSkills({ homeDir, storeDir } = {}) {
  const resolvedStore = path.resolve(/*turbopackIgnore: true*/ storeDir || getSkillsStoreDir());
  const defs = getSkillHarnessDefinitions(homeDir);
  const hubSkills = await listHubSkills();
  const hubBySlug = new Map(hubSkills.map((s) => [s.slug, s]));

  const scannedRoots = [];
  const items = [];

  for (const def of defs) {
    const entries = await collectHarnessEntries(def, resolvedStore);
    for (const { name, slug, entryPath, mtimeMs } of entries) {
      const inspected = await inspectSkillDir(entryPath, slug);
      items.push({
        key: `${def.id}:${name}`,
        harnessId: def.id,
        harnessName: def.name,
        root: def.skillsDir,
        name,
        slug,
        sourcePath: entryPath,
        inHub: hubBySlug.has(slug),
        mtimeMs,
        ...inspected,
      });
    }

    scannedRoots.push({
      harnessId: def.id,
      harnessName: def.name,
      skillsDir: def.skillsDir,
      count: entries.length,
    });
  }

  const dup = findDuplicateSkills(
    items.map((i) => ({ key: i.key, name: i.slug, root: i.harnessId, description: i.description }))
  );

  return {
    scannedRoots,
    items,
    duplicates: {
      sameName: dup.sameName,
      closePairs: dup.closePairs,
    },
  };
}

function compareCandidates(a, b) {
  if ((b.autoScore || 0) !== (a.autoScore || 0)) {
    return (b.autoScore || 0) - (a.autoScore || 0);
  }
  if ((b.mtimeMs || 0) !== (a.mtimeMs || 0)) {
    return (b.mtimeMs || 0) - (a.mtimeMs || 0);
  }
  return (b.resources?.length || 0) - (a.resources?.length || 0);
}

export async function importLocalSkills({
  items = null,
  conflictPolicy = "keep-best",
  homeDir,
  storeDir,
} = {}) {
  const resolvedStore = path.resolve(/*turbopackIgnore: true*/ storeDir || getSkillsStoreDir());
  const scan = await scanLocalHarnessSkills({ homeDir, storeDir: resolvedStore });

  let selected = scan.items;
  if (Array.isArray(items) && items.length > 0) {
    const wantedKeys = new Set(
      items.map((it) => (typeof it === "string" ? it : it.key || `${it.harnessId}:${it.name}`))
    );
    selected = scan.items.filter((i) => wantedKeys.has(i.key) || wantedKeys.has(i.sourcePath));
  }

  const bySlug = new Map();
  for (const item of selected) {
    const arr = bySlug.get(item.slug) || [];
    arr.push(item);
    bySlug.set(item.slug, arr);
  }

  const imported = [];
  const skipped = [];
  const errors = [];

  for (const [slug, candidates] of bySlug.entries()) {
    try {
      validateSkillSlug(slug);
      const existing = await getHubSkillBySlug(slug);
      if (existing && conflictPolicy === "skip") {
        skipped.push({ slug, reason: "already_in_hub" });
        continue;
      }

      const sorted = [...candidates].sort(compareCandidates);
      const winner = sorted[0];
      if (existing && conflictPolicy === "keep-best" && (existing.autoScore || 0) > (winner.autoScore || 0)) {
        skipped.push({ slug, reason: "existing_hub_higher_score", existingScore: existing.autoScore, candidateScore: winner.autoScore });
        continue;
      }

      const destDir = path.join(/*turbopackIgnore: true*/ resolvedStore, slug);
      await copyDirDereferenced(winner.sourcePath, destDir);
      const inspected = await inspectSkillDir(destDir, slug);
      const saved = await upsertHubSkill({
        ...inspected,
        slug,
        sourceType: "local",
        sourceRef: winner.harnessId,
      });
      imported.push({
        slug,
        id: saved.id,
        fromHarness: winner.harnessId,
        autoScore: saved.autoScore,
        dedupedCount: candidates.length - 1,
      });
    } catch (err) {
      errors.push({ slug, error: err.message });
    }
  }

  if (imported.length > 0) clearSkillCatalog();
  return { imported, skipped, errors };
}

// ─── 2. GitHub Repo / Raw URL Installer ──────────────────────────────────────

export function parseSkillSourceUrl(rawInput) {
  const input = String(rawInput || "").trim();
  if (!input) throw new Error("Skill URL or GitHub repo is required");

  // GitHub shorthand: owner/repo or owner/repo/path/to/skill
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(\/.*)?$/.test(input) && !input.includes("://")) {
    const [owner, repo, ...rest] = input.split("/").filter(Boolean);
    const subPath = rest.join("/");
    return {
      kind: "github-dir",
      sourceType: "github",
      owner,
      repo: repo.replace(/\.git$/i, ""),
      ref: null,
      path: subPath,
      suggestedSlug: normalizeSkillSlug(rest[rest.length - 1] || repo),
    };
  }

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error("Invalid URL or GitHub repo format");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are supported");
  }

  const host = parsed.hostname.toLowerCase();
  const parts = parsed.pathname.split("/").filter(Boolean);

  if (host === "github.com" && parts.length >= 2) {
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, "");
    if (parts[2] === "tree" && parts.length >= 4) {
      const ref = parts[3];
      const subPath = parts.slice(4).join("/");
      return {
        kind: "github-dir",
        sourceType: "github",
        owner,
        repo,
        ref,
        path: subPath,
        suggestedSlug: normalizeSkillSlug(parts[parts.length - 1] || repo),
      };
    }
    if (parts[2] === "blob" && parts.length >= 5) {
      const ref = parts[3];
      const filePath = parts.slice(4).join("/");
      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`;
      if (/\/SKILL\.md$/i.test(filePath)) {
        const dirPath = parts.slice(4, -1).join("/");
        if (dirPath) {
          return {
            kind: "github-dir",
            sourceType: "github",
            owner,
            repo,
            ref,
            path: dirPath,
            suggestedSlug: normalizeSkillSlug(parts[parts.length - 2] || repo),
          };
        }
      }
      return {
        kind: "raw-file",
        sourceType: "github",
        url: rawUrl,
        suggestedSlug: normalizeSkillSlug(parts[parts.length - 2] || repo),
      };
    }
    // Root https://github.com/owner/repo
    if (parts.length === 2) {
      return {
        kind: "github-dir",
        sourceType: "github",
        owner,
        repo,
        ref: null,
        path: "",
        suggestedSlug: normalizeSkillSlug(repo),
      };
    }
  }

  const tail = parts[parts.length - 1] || "";
  const prev = parts[parts.length - 2] || "";
  const slugHint = /^SKILL\.md$/i.test(tail) ? prev : tail.replace(/\.md$/i, "");
  return {
    kind: "raw-file",
    sourceType: host === "raw.githubusercontent.com" ? "github" : "url",
    url: parsed.toString(),
    suggestedSlug: normalizeSkillSlug(slugHint),
  };
}

function buildGithubHeaders() {
  const headers = {
    "User-Agent": "9router-skills-hub",
    Accept: "application/vnd.github+json",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
}

function assertSafeRelativeEntry(relPath) {
  if (!relPath || typeof relPath !== "string" || path.isAbsolute(relPath)) {
    throw new Error(`Unsafe relative path: ${relPath}`);
  }
  const segs = relPath.split(/[\\/]/);
  if (segs.some((s) => s === ".." || s === "." || s.includes("\0"))) {
    throw new Error(`Unsafe path traversal segment in ${relPath}`);
  }
}

async function fetchChecked(fetcher, url, init = {}) {
  const res = await fetcher(url, {
    ...init,
    signal: init.signal || AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (res.status === 403 || res.status === 429) {
    const remaining = res.headers?.get?.("x-ratelimit-remaining");
    if (remaining === "0" || res.status === 429) {
      throw new Error("GitHub API rate limit exceeded. Set GITHUB_TOKEN or paste a direct raw SKILL.md URL.");
    }
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url} (HTTP ${res.status})`);
  }
  return res;
}

/**
 * Download a skill source (GitHub dir / raw SKILL.md / URL) into a staging
 * directory, applying the same depth/file/size limits as install. Shared by
 * installSkillFromUrl and the updater so both enforce identical rules.
 * Returns { stageDir, spec, rawMd }.
 */
export async function fetchSkillSourceToStage({ url, storeDir, fetcher = fetchPublic } = {}) {
  const spec = parseSkillSourceUrl(url);
  const resolvedStore = path.resolve(/*turbopackIgnore: true*/ storeDir || getSkillsStoreDir());
  const stageDir = path.join(resolvedStore, `.tmp-fetch-${crypto.randomUUID()}`);

  try {
    await fsp.mkdir(stageDir, { recursive: true });

    if (spec.kind === "raw-file") {
      const res = await fetchChecked(fetcher, spec.url);
      const raw = await res.text();
      if (!raw.trim()) throw new Error("Downloaded SKILL.md is empty");
      if (Buffer.byteLength(raw, "utf-8") > MAX_TOTAL_BYTES) {
        throw new Error(`Downloaded skill exceeds ${MAX_TOTAL_BYTES} byte limit`);
      }
      await fsp.writeFile(path.join(stageDir, "SKILL.md"), raw, "utf-8");
    } else {
      const headers = buildGithubHeaders();
      const basePath = spec.path ? `/${spec.path.replace(/^\/+|\/+$/g, "")}` : "";
      const refQuery = spec.ref ? `?ref=${encodeURIComponent(spec.ref)}` : "";
      const rootApi = `https://api.github.com/repos/${encodeURIComponent(spec.owner)}/${encodeURIComponent(spec.repo)}/contents${basePath}${refQuery}`;

      let fileCount = 0;
      let totalBytes = 0;

      const downloadTree = async (apiUrl, relPrefix, depth) => {
        if (depth > MAX_DEPTH) return;
        const res = await fetchChecked(fetcher, apiUrl, { headers });
        const payload = await res.json();
        const items = Array.isArray(payload) ? payload : [payload];

        for (const item of items) {
          if (!item || !item.name) continue;
          if (item.name === ".git" || item.name === "node_modules" || item.name === ".DS_Store") continue;
          const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
          assertSafeRelativeEntry(rel);

          if (item.type === "dir") {
            if (depth < MAX_DEPTH && item.url) {
              await downloadTree(item.url, rel, depth + 1);
            }
            continue;
          }

          if (item.type === "file") {
            fileCount++;
            if (fileCount > MAX_FILES) {
              throw new Error(`Skill exceeds maximum file limit (${MAX_FILES} files)`);
            }
            let buf;
            if (item.download_url) {
              const fileRes = await fetchChecked(fetcher, item.download_url);
              const ab = await fileRes.arrayBuffer();
              buf = Buffer.from(ab);
            } else if (item.content && item.encoding === "base64") {
              buf = Buffer.from(item.content, "base64");
            } else {
              continue;
            }
            totalBytes += buf.length;
            if (totalBytes > MAX_TOTAL_BYTES) {
              throw new Error(`Skill exceeds maximum size limit (${MAX_TOTAL_BYTES} bytes)`);
            }
            const outPath = path.join(stageDir, rel);
            await fsp.mkdir(path.dirname(outPath), { recursive: true });
            await fsp.writeFile(outPath, buf);
          }
        }
      };

      await downloadTree(rootApi, "", 1);
    }

    const skillMdPath = path.join(stageDir, "SKILL.md");
    const rawMd = await fsp.readFile(skillMdPath, "utf-8").catch(() => null);
    if (!rawMd) {
      throw new Error("No SKILL.md found at the specified source");
    }
    return { stageDir, spec, rawMd };
  } catch (err) {
    await fsp.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

export async function installSkillFromUrl({
  url,
  slugOverride = "",
  overwrite = false,
  storeDir,
  fetcher = fetchPublic,
} = {}) {
  const resolvedStore = path.resolve(/*turbopackIgnore: true*/ storeDir || getSkillsStoreDir());
  const { stageDir, spec, rawMd } = await fetchSkillSourceToStage({ url, storeDir: resolvedStore, fetcher });

  try {
    const fm = parseSkillFrontmatter(rawMd);
    const slug = normalizeSkillSlug(slugOverride || fm.name || spec.suggestedSlug);
    validateSkillSlug(slug);

    const existing = await getHubSkillBySlug(slug);
    if (existing && !overwrite) {
      throw new Error(`Skill "${slug}" already exists in Skills Hub (enable overwrite to replace)`);
    }

    const destDir = path.resolve(resolvedStore, slug);
    if (path.dirname(destDir) !== resolvedStore) {
      throw new Error(`Invalid skill destination for slug "${slug}"`);
    }
    await copyDirDereferenced(stageDir, destDir);

    const inspected = await inspectSkillDir(destDir, slug);
    const saved = await upsertHubSkill({
      ...inspected,
      slug,
      sourceType: spec.sourceType,
      sourceRef: String(url).trim(),
    });
    clearSkillCatalog();
    return saved;
  } finally {
    await fsp.rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ─── 3. 9Router Built-in Skills Installer ────────────────────────────────────

export async function installBuiltin9RouterSkills({
  ids = null,
  pack = null,
  overwrite = false,
  projectRoot = process.cwd(),
  storeDir,
  fetcher = fetchPublic,
} = {}) {
  const normalizedPack = typeof pack === "string" && pack.trim() ? pack.trim().toLowerCase() : null;
  if (normalizedPack && normalizedPack !== "all" && !SKILL_PACKS[normalizedPack]) {
    throw new Error(`Invalid builtin skill pack "${pack}". Expected core, feynman-research, or all.`);
  }

  let pool;
  if (normalizedPack === "all") {
    pool = [...SKILLS, ...FEYNMAN_RESEARCH_SKILLS];
  } else if (normalizedPack) {
    pool = SKILL_PACKS[normalizedPack].skills;
  } else if (Array.isArray(ids) && ids.length > 0) {
    pool = [...SKILLS, ...FEYNMAN_RESEARCH_SKILLS];
  } else {
    pool = SKILLS;
  }

  const targetList =
    Array.isArray(ids) && ids.length > 0 ? pool.filter((s) => ids.includes(s.id)) : pool;

  const installed = [];
  const skipped = [];
  const errors = [];
  const resolvedStore = path.resolve(/*turbopackIgnore: true*/ storeDir || getSkillsStoreDir());

  for (const item of targetList) {
    const slug = item.id;
    try {
      const existing = await getHubSkillBySlug(slug);
      if (existing && !overwrite) {
        skipped.push({ slug, reason: "already_in_hub" });
        continue;
      }

      const localRepoDir = item.sourceDir
        ? path.join(/* turbopackIgnore: true */ projectRoot, item.sourceDir)
        : path.join(/* turbopackIgnore: true */ projectRoot, "skills", slug);
      const localSkillMd = path.join(/* turbopackIgnore: true */ localRepoDir, "SKILL.md");
      const destDir = path.join(/* turbopackIgnore: true */ resolvedStore, slug);

      if (fs.existsSync(localSkillMd)) {
        await copyDirDereferenced(localRepoDir, destDir);
      } else if (item.pack === "feynman-research") {
        throw new Error(`Missing local Feynman skill directory: ${localRepoDir}`);
      } else {
        const rawUrl = getSkillRawUrl(slug);
        const res = await fetchChecked(fetcher, rawUrl);
        const raw = await res.text();
        if (!raw.trim()) throw new Error(`Empty SKILL.md at ${rawUrl}`);
        await fsp.mkdir(destDir, { recursive: true });
        await fsp.writeFile(path.join(destDir, "SKILL.md"), raw, "utf-8");
      }

      const inspected = await inspectSkillDir(destDir, slug);
      const saved = await upsertHubSkill({
        ...inspected,
        slug,
        name: item.name || inspected.name,
        description: inspected.description || item.description,
        ...(item.pack === "feynman-research" ? { category: "Research & Docs" } : {}),
        sourceType: "builtin",
        sourceRef: item.pack === "feynman-research" ? `feynman-research:${slug}` : slug,
      });
      installed.push(saved);
    } catch (err) {
      errors.push({ slug, error: err.message });
    }
  }

  if (installed.length > 0) clearSkillCatalog();
  return { installed, skipped, errors };
}
