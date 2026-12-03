import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  inspectAllSkillHarnesses,
  syncSkillHarnesses,
  pruneDeletedSkillLinks,
} from "../../src/lib/skillsHub/harnessSync.js";

describe("Skills Hub harness symlink sync engine", () => {
  let tmpRoot;
  let tmpHome;
  let storeDir;

  function seedCanonicalSkill(slug) {
    const dir = path.join(storeDir, slug);
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${slug}\ndescription: Use when testing ${slug}.\n---\n# ${slug}\n`);
    fs.writeFileSync(path.join(dir, "scripts", "run.sh"), "echo ok\n");
    return dir;
  }

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "9router-sh-sync-"));
    tmpHome = path.join(tmpRoot, "home");
    storeDir = path.join(tmpRoot, "store");
    fs.mkdirSync(tmpHome, { recursive: true });
    fs.mkdirSync(storeDir, { recursive: true });

    // Seed installed harnesses: claude-code, codex, agy, pi, and agents-shared (cursor/hermes/commandcode absent)
    fs.mkdirSync(path.join(tmpHome, ".claude", "skills"), { recursive: true });
    fs.mkdirSync(path.join(tmpHome, ".codex", "skills"), { recursive: true });
    fs.mkdirSync(path.join(tmpHome, ".gemini", "config", "skills"), { recursive: true });
    fs.mkdirSync(path.join(tmpHome, ".pi", "agent", "skills"), { recursive: true });
    fs.mkdirSync(path.join(tmpHome, ".agents", "skills"), { recursive: true });

    // Add an unmanaged user skill in Claude and a conflicting skill in Pi
    fs.mkdirSync(path.join(tmpHome, ".claude", "skills", "user-custom"), { recursive: true });
    fs.writeFileSync(path.join(tmpHome, ".claude", "skills", "user-custom", "SKILL.md"), "# User custom");

    fs.mkdirSync(path.join(tmpHome, ".pi", "agent", "skills", "alpha"), { recursive: true });
    fs.writeFileSync(path.join(tmpHome, ".pi", "agent", "skills", "alpha", "SKILL.md"), "# Local conflict");
  });

  afterEach(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  });

  it("detects installed harnesses, excludes agents-shared from Sync All, and preserves unmanaged skills", () => {
    seedCanonicalSkill("alpha");
    seedCanonicalSkill("beta");

    const before = inspectAllSkillHarnesses({ homeDir: tmpHome, storeDir });
    const installedIds = before.filter((h) => h.installed).map((h) => h.id);
    expect(installedIds).toEqual(["claude-code", "codex", "agy", "pi", "agents-shared"]);

    // Sync All (harnessIds omitted) -> must skip agents-shared
    const res1 = syncSkillHarnesses({
      homeDir: tmpHome,
      storeDir,
      profileSlug: "default",
      skills: [{ slug: "alpha" }, { slug: "beta" }],
    });

    expect(res1.results.map((r) => r.id)).toEqual(["claude-code", "codex", "agy", "pi"]);
    expect(res1.results.every((r) => r.ok)).toBe(true);

    // Claude got both symlinks and kept user-custom
    expect(fs.lstatSync(path.join(tmpHome, ".claude", "skills", "alpha")).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(tmpHome, ".claude", "skills", "alpha", "scripts", "run.sh"))).toBe(true);
    expect(fs.existsSync(path.join(tmpHome, ".claude", "skills", "user-custom", "SKILL.md"))).toBe(true);

    // Pi kept conflicting unmanaged alpha and reported conflict
    const piRes = res1.results.find((r) => r.id === "pi");
    expect(piRes.conflicts).toEqual([{ slug: "alpha", reason: "unmanaged_exists" }]);
    expect(fs.lstatSync(path.join(tmpHome, ".pi", "agent", "skills", "alpha")).isSymbolicLink()).toBe(false);

    // agents-shared is the canonical store itself: never a sync target, always "synced"
    const sharedStatus = res1.harnesses.find((h) => h.id === "agents-shared");
    expect(sharedStatus.synced).toBe(true);
    expect(sharedStatus.isCanonicalStore).toBe(true);

    // Re-running sync is idempotent
    const res2 = syncSkillHarnesses({
      harnessIds: ["claude-code"],
      homeDir: tmpHome,
      storeDir,
      profileSlug: "default",
      skills: [{ slug: "alpha" }, { slug: "beta" }],
    });
    expect(res2.results[0].unchanged).toBe(2);
    expect(res2.results[0].linked).toBe(0);
  });

  it("handles profile switching, broken symlinks without EEXIST, conflict backup, pruning, and unsync", () => {
    seedCanonicalSkill("alpha");
    seedCanonicalSkill("beta");

    // Seed a broken Hub-pointing symlink in claude-code for "alpha"
    fs.symlinkSync(path.join(storeDir, "deleted-target"), path.join(tmpHome, ".claude", "skills", "alpha"));
    const pre = inspectAllSkillHarnesses({ homeDir: tmpHome, storeDir }).find((h) => h.id === "claude-code");
    expect(pre.brokenLinks).toContain("alpha");

    // Sync claude-code with [alpha, beta] -> broken symlink replaced cleanly without EEXIST
    const s1 = syncSkillHarnesses({
      harnessIds: ["claude-code"],
      homeDir: tmpHome,
      storeDir,
      profileSlug: "default",
      skills: [{ slug: "alpha" }, { slug: "beta" }],
    });
    expect(s1.results[0].ok).toBe(true);
    expect(s1.results[0].linked).toBe(2);

    // Switch profile to [alpha] only -> removes beta symlink, keeps user-custom
    const s2 = syncSkillHarnesses({
      harnessIds: ["claude-code"],
      homeDir: tmpHome,
      storeDir,
      profileSlug: "minimal",
      skills: [{ slug: "alpha" }],
    });
    expect(s2.results[0].removed).toBe(1);
    expect(fs.existsSync(path.join(tmpHome, ".claude", "skills", "beta"))).toBe(false);
    expect(fs.existsSync(path.join(tmpHome, ".claude", "skills", "user-custom"))).toBe(true);

    // Explicit replaceConflicts=true on Pi backs up local alpha then symlinks
    const s3 = syncSkillHarnesses({
      harnessIds: ["pi"],
      homeDir: tmpHome,
      storeDir,
      profileSlug: "default",
      skills: [{ slug: "alpha" }],
      replaceConflicts: true,
    });
    expect(s3.results[0].replaced).toBe(1);
    expect(fs.lstatSync(path.join(tmpHome, ".pi", "agent", "skills", "alpha")).isSymbolicLink()).toBe(true);
    const bakEntries = fs.readdirSync(path.join(tmpHome, ".pi", "agent", "skills", ".bak-skills-hub"));
    expect(bakEntries.some((n) => n.startsWith("alpha-"))).toBe(true);

    // pruneDeletedSkillLinks removes alpha from both claude-code and pi and updates manifest
    const pruned = pruneDeletedSkillLinks("alpha", { homeDir: tmpHome, storeDir });
    expect(pruned).toEqual(["claude-code", "pi"]);
    expect(() => fs.lstatSync(path.join(tmpHome, ".claude", "skills", "alpha"))).toThrow();

    // Unsync removes manifest and Hub symlinks cleanly
    syncSkillHarnesses({
      harnessIds: ["claude-code"],
      action: "unsync",
      homeDir: tmpHome,
      storeDir,
    });
    expect(fs.existsSync(path.join(tmpHome, ".claude", "skills", ".9router-skills-manifest.json"))).toBe(false);
    expect(fs.existsSync(path.join(tmpHome, ".claude", "skills", "user-custom"))).toBe(true);
  });
});
