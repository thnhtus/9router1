import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-skills-hub-repos-"));
process.env.DATA_DIR = tmpDir;

const {
  normalizeSkillSlug,
  validateSkillSlug,
  listHubSkills,
  getHubSkillById,
  getHubSkillBySlug,
  upsertHubSkill,
  updateHubSkill,
  deleteHubSkill,
  insertSkillVersion,
  listSkillVersions,
  latestSkillVersion,
  pruneSkillVersions,
} = await import("../../src/lib/db/repos/skillsHubRepo.js");

const {
  ensureDefaultSkillProfile,
  listSkillProfiles,
  getSkillProfileBySlug,
  createSkillProfile,
  updateSkillProfile,
  deleteSkillProfile,
  removeSkillFromAllProfiles,
  reassignSkillInProfiles,
  resolveProfileSkills,
} = await import("../../src/lib/db/repos/skillProfilesRepo.js");

describe("Skills Hub SQLite repositories", () => {
  beforeAll(async () => {
    await ensureDefaultSkillProfile();
  });

  afterAll(() => {
    delete global._dbAdapter;
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it("normalizes and validates skill slugs strictly", () => {
    expect(normalizeSkillSlug("  My Skill / v2! ")).toBe("my-skill-v2");
    expect(() => validateSkillSlug("valid-skill_01")).not.toThrow();
    expect(() => validateSkillSlug("..")).toThrow();
    expect(() => validateSkillSlug("foo/bar")).toThrow();
    expect(() => validateSkillSlug("-bad")).toThrow();
    expect(() => validateSkillSlug("")).toThrow();
  });

  it("upserts skills while preserving enabled state and userRating on re-sync", async () => {
    const created = await upsertHubSkill({
      slug: "web-perf",
      name: "Web Perf",
      description: "Audit Core Web Vitals",
      category: "QA & Perf",
      sourceType: "local",
      autoScore: 84,
      autoGrade: "A",
      tags: ["perf", "lighthouse"],
      signals: [],
      resources: ["scripts/audit.sh"],
      contentHash: "abc123",
      charCount: 1200,
    });
    expect(created.enabled).toBe(true);
    expect(created.userRating).toBeNull();

    const updated = await updateHubSkill(created.id, { enabled: false, userRating: 95 });
    expect(updated.enabled).toBe(false);
    expect(updated.userRating).toBe(95);

    const resynced = await upsertHubSkill({
      slug: "web-perf",
      name: "Web Perf v2",
      description: "Updated description",
      autoScore: 90,
      autoGrade: "A",
      contentHash: "def456",
      charCount: 1500,
    });
    expect(resynced.id).toBe(created.id);
    expect(resynced.name).toBe("Web Perf v2");
    expect(resynced.enabled).toBe(false);
    expect(resynced.userRating).toBe(95);

    const fetched = await getHubSkillBySlug("web-perf");
    expect(fetched.contentHash).toBe("def456");
  });

  it("manages profiles, protects default profile, and resolves skill rules", async () => {
    const s1 = await getHubSkillBySlug("web-perf");
    await updateHubSkill(s1.id, { enabled: true });

    const s2 = await upsertHubSkill({
      slug: "shadcn",
      name: "shadcn",
      description: "UI components",
      category: "Design & UI",
      autoScore: 88,
      autoGrade: "A",
      charCount: 900,
    });
    const s3 = await upsertHubSkill({
      slug: "disabled-skill",
      name: "Disabled",
      enabled: false,
    });

    const profiles = await listSkillProfiles();
    const def = profiles.find((p) => p.isDefault);
    expect(def).toBeTruthy();
    expect(def.slug).toBe("default");
    await expect(deleteSkillProfile(def.id)).rejects.toThrow(/Cannot delete default/);

    const allSkills = await listHubSkills();
    expect(resolveProfileSkills(def, allSkills).map((s) => s.slug)).toEqual(["shadcn", "web-perf"]);

    // Default profile with explicit opt-out
    const defUpdated = await updateSkillProfile(def.id, {
      skillRules: [{ skillId: s1.id, enabled: false }],
    });
    expect(resolveProfileSkills(defUpdated, allSkills).map((s) => s.slug)).toEqual(["shadcn"]);

    // Custom allowlist profile
    const frontend = await createSkillProfile({
      slug: "frontend",
      name: "Frontend",
      description: "UI only",
      skillRules: [
        { skillId: s2.id, enabled: true },
        { skillId: s3.id, enabled: true }, // globally disabled, must still be excluded
      ],
    });
    expect(resolveProfileSkills(frontend, allSkills).map((s) => s.slug)).toEqual(["shadcn"]);

    // Deleting a skill cleans profile references
    await removeSkillFromAllProfiles(s2.id);
    await deleteHubSkill(s2.id);
    expect(await getHubSkillById(s2.id)).toBeNull();
    const frontendAfter = await getSkillProfileBySlug("frontend");
    expect(frontendAfter.skillRules.some((r) => r.skillId === s2.id)).toBe(false);
    expect(await deleteSkillProfile(frontend.id)).toBe(true);
  });

  it("tracks skill versions with retention pruning", async () => {
    const skill = await upsertHubSkill({ slug: "versioned-skill", name: "Versioned" });

    for (let i = 0; i < 7; i++) {
      await insertSkillVersion(
        { skillId: skill.id, slug: skill.slug, reason: "update", contentHash: `hash-${i}`, files: [] },
        { retention: 5 }
      );
    }

    const versions = await listSkillVersions(skill.id);
    expect(versions).toHaveLength(5);
    expect(versions[0].contentHash).toBe("hash-6"); // newest first
    expect(versions.map((v) => v.contentHash)).not.toContain("hash-1"); // pruned

    const latest = await latestSkillVersion(skill.id);
    expect(latest.contentHash).toBe("hash-6");
    const previous = await latestSkillVersion(skill.id, { excludeId: latest.id });
    expect(previous.contentHash).toBe("hash-5");

    const pruned = await pruneSkillVersions(skill.id, 2);
    expect(pruned).toHaveLength(3);
    expect(await listSkillVersions(skill.id)).toHaveLength(2);
  });

  it("reassigns profile references on merge keeping enabled as OR", async () => {
    const keep = await upsertHubSkill({ slug: "merge-keep", name: "Keep" });
    const drop = await upsertHubSkill({ slug: "merge-drop", name: "Drop" });

    const keepProfile = await createSkillProfile({
      slug: "merge-keep-only",
      name: "Keep only",
      skillRules: [{ skillId: keep.id, enabled: false }],
    });
    const dropProfile = await createSkillProfile({
      slug: "merge-drop-only",
      name: "Drop only",
      skillRules: [{ skillId: drop.id, enabled: true }],
    });
    const bothProfile = await createSkillProfile({
      slug: "merge-both",
      name: "Both",
      skillRules: [
        { skillId: keep.id, enabled: false },
        { skillId: drop.id, enabled: true },
      ],
    });

    const res = await reassignSkillInProfiles(drop.id, keep.id);
    expect(res.updated).toBe(2);

    const p1 = await getSkillProfileBySlug("merge-keep-only");
    expect(p1.skillRules).toEqual([{ skillId: keep.id, enabled: false }]);

    const p2 = await getSkillProfileBySlug("merge-drop-only");
    expect(p2.skillRules).toEqual([{ skillId: keep.id, enabled: true }]);

    const p3 = await getSkillProfileBySlug("merge-both");
    expect(p3.skillRules).toEqual([{ skillId: keep.id, enabled: true }]);
    expect(new Set(p3.skillRules.map((r) => r.skillId)).size).toBe(1);

    for (const id of [keepProfile.id, dropProfile.id, bothProfile.id]) {
      await deleteSkillProfile(id);
    }
  });
});
