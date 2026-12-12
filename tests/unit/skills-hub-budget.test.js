import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const prevSkillsDir = process.env.SKILLS_HUB_DIR;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "9router-sh-budget-"));
const dataDir = path.join(tmpRoot, "data");
const storeDir = path.join(dataDir, "skills");
process.env.DATA_DIR = dataDir;
process.env.SKILLS_HUB_DIR = storeDir;

const { writeSkillContent } = await import("../../src/lib/skillsHub/store.js");
const { createSkillProfile, ensureDefaultSkillProfile } = await import(
  "../../src/lib/db/repos/skillProfilesRepo.js"
);
const { profileBudgets, deadSkills, estimateTokens } = await import("../../src/lib/skillsHub/budget.js");

const md = (name, desc) => `---\nname: ${name}\ndescription: ${desc}\n---\n# ${name}\n${"Body line. ".repeat(20)}\n`;

describe("Skills Hub context budget", () => {
  let heavy;
  let light;

  beforeAll(async () => {
    fs.mkdirSync(storeDir, { recursive: true });
    await ensureDefaultSkillProfile();
    heavy = await writeSkillContent("budget-heavy", md("budget-heavy", "Heavy skill"), { sourceType: "local" });
    light = await writeSkillContent("budget-light", md("budget-light", "Light skill"), { sourceType: "local" });
    await createSkillProfile({
      slug: "budget-test",
      name: "Budget Test",
      skillRules: [
        { skillId: heavy.id, enabled: true },
        { skillId: light.id, enabled: true },
      ],
    });
  });

  afterAll(() => {
    delete global._dbAdapter;
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevSkillsDir === undefined) delete process.env.SKILLS_HUB_DIR;
    else process.env.SKILLS_HUB_DIR = prevSkillsDir;
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  });

  it("computes per-profile totals and flags the threshold", async () => {
    const small = await profileBudgets({ slug: "budget-test", threshold: 1_000_000 });
    const p = small.profiles[0];
    expect(p.skillCount).toBe(2);
    expect(p.totalChars).toBe((heavy.charCount || 0) + (light.charCount || 0));
    expect(p.estTokens).toBe(estimateTokens(p.totalChars));
    expect(p.overThreshold).toBe(false);
    expect(p.topSkills[0].slug).toBe("budget-heavy");

    const tight = await profileBudgets({ slug: "budget-test", threshold: 10 });
    expect(tight.profiles[0].overThreshold).toBe(true);
    expect(tight.threshold).toBe(10);
  });

  it("reports enabled skills with no picks as dead", async () => {
    const res = await deadSkills({ days: 30 });
    const slugs = res.dead.map((d) => d.slug);
    expect(slugs).toContain("budget-heavy");
    expect(slugs).toContain("budget-light");
    expect(res.days).toBe(30);
    expect(res.enabledCount).toBeGreaterThanOrEqual(2);
  });
});
