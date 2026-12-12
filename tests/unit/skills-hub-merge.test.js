import { describe, it, expect, beforeEach, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const prevSkillsDir = process.env.SKILLS_HUB_DIR;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "9router-sh-merge-"));
const dataDir = path.join(tmpRoot, "data");
const storeDir = path.join(dataDir, "skills");
process.env.DATA_DIR = dataDir;
process.env.SKILLS_HUB_DIR = storeDir;

const { writeSkillContent, resolveSkillDir } = await import("../../src/lib/skillsHub/store.js");
const { getHubSkillBySlug, listHubSkills } = await import("../../src/lib/db/repos/skillsHubRepo.js");
const { createSkillProfile, getSkillProfileBySlug } = await import(
  "../../src/lib/db/repos/skillProfilesRepo.js"
);
const { mergeDuplicatePair } = await import("../../src/lib/skillsHub/duplicates.js");

// Two skills with overlapping descriptions so they are reported as a near pair.
const SKILL_A = "---\nname: merge-a\ndescription: Use when building cloudflare workers with wrangler deploy pipelines.\n---\n# A\n";
const SKILL_B = "---\nname: merge-b\ndescription: Use when building cloudflare workers with wrangler deploy workflows.\n---\n# B\n";

describe("Skills Hub duplicate merge", () => {
  beforeEach(async () => {
    fs.mkdirSync(storeDir, { recursive: true });
  });

  afterAll(() => {
    delete global._dbAdapter;
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevSkillsDir === undefined) delete process.env.SKILLS_HUB_DIR;
    else process.env.SKILLS_HUB_DIR = prevSkillsDir;
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  });

  it("merges a pair, reassigns profiles keeping enabled, and deletes the dropped skill", async () => {
    const keep = await writeSkillContent("merge-a", SKILL_A, { sourceType: "local" });
    const drop = await writeSkillContent("merge-b", SKILL_B, { sourceType: "local" });

    // Resource only present in the dropped skill.
    const dropDir = resolveSkillDir("merge-b");
    fs.mkdirSync(path.join(dropDir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(dropDir, "scripts", "run.sh"), "echo hi\n");
    await writeSkillContent("merge-b", SKILL_B, { sourceType: "local" });

    // Profile that lists the dropped skill as enabled.
    const profile = await createSkillProfile({
      slug: "merge-test",
      name: "Merge Test",
      skillRules: [{ skillId: drop.id, enabled: true }],
    });

    const result = await mergeDuplicatePair({
      keepSlug: "merge-a",
      dropSlug: "merge-b",
      resourceDecisions: { "scripts/run.sh": true },
    });

    expect(result.dropped.slug).toBe("merge-b");
    expect(result.profilesUpdated).toBe(1);
    expect(fs.existsSync(path.join(resolveSkillDir("merge-a"), "scripts", "run.sh"))).toBe(true);

    const after = await getSkillProfileBySlug("merge-test");
    expect(after.id).toBe(profile.id);
    expect(after.skillRules).toEqual([{ skillId: keep.id, enabled: true }]);

    expect(await getHubSkillBySlug("merge-b")).toBeNull();
    expect((await listHubSkills()).map((s) => s.slug)).not.toContain("merge-b");
  });

  it("rejects the same slug twice or unknown slugs", async () => {
    await writeSkillContent("merge-a", SKILL_A, { sourceType: "local" });
    await expect(mergeDuplicatePair({ keepSlug: "merge-a", dropSlug: "merge-a" })).rejects.toThrow(/different/i);
    await expect(mergeDuplicatePair({ keepSlug: "merge-a", dropSlug: "nope" })).rejects.toThrow(/not found/i);
  });
});
