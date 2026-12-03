#!/usr/bin/env node
/**
 * Migrate every 9router skills-hub skill into the shared, agentskills.io-conformant
 * store at ~/.agents/skills.
 *
 * Rules:
 *  - every skill lands at <store>/<slug>/SKILL.md (depth 1, slug === dirname, per spec)
 *  - slug = frontmatter `name` when it is a valid slug, else the source dirname
 *  - duplicates are resolved by frontmatter version, then SKILL.md mtime, then file size
 *  - the losing copy is backed up, never silently dropped
 *  - the legacy store is left untouched (nothing is deleted from it)
 *
 * Usage:
 *   node scripts/migrate-skills-to-agents-store.mjs            # dry run
 *   node scripts/migrate-skills-to-agents-store.mjs --apply    # write changes
 *   node scripts/migrate-skills-to-agents-store.mjs --legacy ~/.9router/skills
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const SLUG_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
// Same dirname, genuinely different skill -> keep both under distinct slugs.
const RENAMES = {
  "mcp/browseros-neo": "browseros-neo-mcp",
};
const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const legacyArg = args.indexOf("--legacy");
const home = os.homedir();
const CANONICAL = path.resolve(process.env.SKILLS_HUB_DIR || path.join(home, ".agents", "skills"));
const LEGACY = path.resolve(
  legacyArg >= 0 && args[legacyArg + 1]
    ? args[legacyArg + 1]
    : [path.join(home, ".9router-dev", "skills"), path.join(home, ".9router", "skills")].find((p) =>
        fs.existsSync(p),
      ) || path.join(home, ".9router", "skills"),
);
const STAMP = new Date().toISOString().replace(/[:.]/g, "-");
const BACKUP = path.join(home, ".agents", `skills-migration-backup-${STAMP}`);

function parseFrontmatter(dir) {
  const file = path.join(dir, "SKILL.md");
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return {};
  }
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out = {};
  let lastKey = null;
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) {
      lastKey = kv[1];
      out[lastKey] = kv[2].trim().replace(/^["']|["']$/g, "");
    } else if (/^\s+-\s+/.test(line) && lastKey) {
      out[lastKey] = `${out[lastKey] || ""} ${line.trim().slice(2)}`.trim();
    }
  }
  return out;
}

function walkSkillDirs(root) {
  const found = [];
  const walk = (dir, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const abs = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (fs.existsSync(path.join(abs, "SKILL.md"))) found.push({ dir: abs, rel: relPath });
      walk(abs, relPath);
    }
  };
  if (fs.existsSync(root)) walk(root, "");
  return found;
}

function treeStats(dir) {
  let files = 0;
  let bytes = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, entry.name);
      if (entry.isDirectory()) walk(abs);
      else {
        files += 1;
        try {
          bytes += fs.statSync(abs).size;
        } catch {
          /* ignore */
        }
      }
    }
  };
  walk(dir);
  return { files, bytes };
}

function sha1File(file) {
  try {
    return crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

function versionScore(version) {
  if (!version) return [0, 0, 0];
  const nums = String(version)
    .match(/\d+/g)
    ?.map(Number) || [];
  return [nums[0] || 0, nums[1] || 0, nums[2] || 0];
}

function compareCandidates(a, b) {
  const va = versionScore(a.fm.version);
  const vb = versionScore(b.fm.version);
  for (let i = 0; i < 3; i += 1) if (va[i] !== vb[i]) return va[i] - vb[i];
  // A richer resource tree (library/, scripts/, references/) beats a bare copy.
  if (a.stats.bytes !== b.stats.bytes) return a.stats.bytes - b.stats.bytes;
  if (a.stats.files !== b.stats.files) return a.stats.files - b.stats.files;
  return a.mtimeMs - b.mtimeMs;
}

function describe(c) {
  return `${c.rel} (version=${c.fm.version || "-"}, mtime=${new Date(c.mtimeMs).toISOString()}, ${c.stats.files}f/${c.stats.bytes}B)`;
}

// ---------------------------------------------------------------- candidates
if (!fs.existsSync(LEGACY)) {
  console.error(`legacy store not found: ${LEGACY}`);
  process.exit(1);
}
fs.mkdirSync(CANONICAL, { recursive: true });

const actions = [];
const warnings = [];
const legacyDirs = walkSkillDirs(LEGACY);
const bySlug = new Map();

for (const item of legacyDirs) {
  const fm = parseFrontmatter(item.dir);
  const dirname = path.basename(item.dir);
  const name = typeof fm.name === "string" ? fm.name.trim() : "";
  const slug = RENAMES[item.rel] || (SLUG_RE.test(name) ? name : dirname);
  if (!SLUG_RE.test(slug)) {
    warnings.push(`skip invalid slug "${slug}" (${item.rel})`);
    continue;
  }
  const cand = {
    ...item,
    fm,
    slug,
    mtimeMs: fs.statSync(path.join(item.dir, "SKILL.md")).mtimeMs,
    stats: treeStats(item.dir),
  };
  if (!bySlug.has(slug)) bySlug.set(slug, []);
  bySlug.get(slug).push(cand);
}

for (const [slug, cands] of [...bySlug.entries()].sort()) {
  const winner = cands.reduce((best, c) => (compareCandidates(c, best) > 0 ? c : best));
  const target = path.join(CANONICAL, slug);
  const exists = fs.existsSync(target);

  if (exists) {
    const canonicalHash = sha1File(path.join(target, "SKILL.md"));
    const legacyHash = sha1File(path.join(winner.dir, "SKILL.md"));
    if (canonicalHash && canonicalHash === legacyHash) {
      actions.push({ type: "already-present", slug, winner, target });
      continue;
    }
    const canonicalCand = {
      rel: `~/.agents/skills/${slug}`,
      dir: target,
      fm: parseFrontmatter(target),
      mtimeMs: fs.statSync(path.join(target, "SKILL.md")).mtimeMs,
      stats: treeStats(target),
    };
    const keepCanonical = compareCandidates(canonicalCand, winner) >= 0;
    actions.push({
      type: keepCanonical ? "keep-canonical" : "replace-canonical",
      slug,
      winner,
      target,
      existing: canonicalCand,
      losers: cands.filter((c) => c !== winner),
    });
  } else {
    actions.push({ type: "create", slug, winner, target, losers: cands.filter((c) => c !== winner) });
  }
}

// ---------------------------------------------------------------- report
const counts = actions.reduce((acc, a) => ({ ...acc, [a.type]: (acc[a.type] || 0) + 1 }), {});
console.log(`canonical store : ${CANONICAL}`);
console.log(`legacy store    : ${LEGACY}`);
console.log(`legacy skills   : ${legacyDirs.length} dirs, ${bySlug.size} unique slugs`);
console.log(`planned actions :`, counts);
if (!APPLY) {
  console.log("\n(dry run — pass --apply to write)\n");
}
for (const a of actions) {
  if (a.type === "already-present") continue;
  if (a.type === "keep-canonical") {
    console.log(`KEEP   ${a.slug}: existing ${describe(a.existing)} beats ${describe(a.winner)}`);
    continue;
  }
  if (a.type === "replace-canonical") {
    console.log(`REPLACE ${a.slug}: ${describe(a.winner)} beats existing ${describe(a.existing)}`);
  } else {
    console.log(`CREATE ${a.slug}: ${describe(a.winner)}`);
  }
  for (const l of a.losers || []) console.log(`       loser (backed up): ${describe(l)}`);
}
if (warnings.length) console.log(`\nwarnings:\n  ${warnings.join("\n  ")}`);

if (!APPLY) process.exit(0);

// ---------------------------------------------------------------- apply
const manifest = { startedAt: new Date().toISOString(), canonical: CANONICAL, legacy: LEGACY, actions: [] };
const backupOf = (dir, slug, kind) => {
  const dest = path.join(BACKUP, kind, slug);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(dir, dest, { recursive: true, dereference: true });
  return dest;
};

for (const a of actions) {
  if (a.type === "already-present" || a.type === "keep-canonical") {
    manifest.actions.push({ slug: a.slug, action: a.type });
    continue;
  }
  const record = { slug: a.slug, action: a.type, source: a.winner.dir, target: a.target, backups: [] };
  if (a.type === "replace-canonical") {
    record.backups.push(backupOf(a.target, a.slug, "replaced"));
    fs.rmSync(a.target, { recursive: true, force: true });
  }
  for (const l of a.losers || []) {
    record.backups.push(backupOf(l.dir, `${a.slug}__${l.rel.replace(/\//g, "-")}`, "duplicates"));
  }
  fs.cpSync(a.winner.dir, a.target, { recursive: true, dereference: true });
  const written = parseFrontmatter(a.target);
  if (written.name !== a.slug) {
    // spec: frontmatter name must equal the parent dir name
    const file = path.join(a.target, "SKILL.md");
    const raw = fs.readFileSync(file, "utf8");
    const next = raw.replace(/^---\r?\n([\s\S]*?)\r?\n---/, (_block, body) =>
      `---\n${body.replace(/^name:.*$/m, `name: ${a.slug}`)}\n---`,
    );
    if (next !== raw) {
      fs.writeFileSync(file, next);
      record.note = `frontmatter name "${written.name ?? ""}" renamed to "${a.slug}"`;
    } else {
      record.note = `frontmatter name "${written.name ?? ""}" differs from dir "${a.slug}" (no name line to rewrite)`;
    }
  }
  manifest.actions.push(record);
}

fs.mkdirSync(BACKUP, { recursive: true });
fs.writeFileSync(path.join(BACKUP, "manifest.json"), `${JSON.stringify({ ...manifest, finishedAt: new Date().toISOString() }, null, 2)}\n`);
console.log(`\napplied. backup + manifest: ${BACKUP}`);
