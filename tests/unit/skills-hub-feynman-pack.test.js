import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const prevSkillsDir = process.env.SKILLS_HUB_DIR;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "9router-feynman-pack-"));
const dataDir = path.join(tmpRoot, "data");
const storeDir = path.join(dataDir, "skills");
process.env.DATA_DIR = dataDir;
process.env.SKILLS_HUB_DIR = storeDir;

const { FEYNMAN_RESEARCH_SKILLS, SKILLS, SKILL_PACKS } = await import(
  "../../src/shared/constants/skills.js"
);
const { parseSkillFrontmatter, listSkillResources } = await import(
  "../../src/lib/skillsHub/store.js"
);
const { installBuiltin9RouterSkills } = await import(
  "../../src/lib/skillsHub/importer.js"
);

const repoRoot = path.resolve(import.meta.dirname, "..", "..");

describe("Feynman self-contained research skills pack (US2)", () => {
  afterAll(() => {
    delete global._dbAdapter;
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevSkillsDir === undefined) delete process.env.SKILLS_HUB_DIR;
    else process.env.SKILLS_HUB_DIR = prevSkillsDir;
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  });

  it("includes all 16 Feynman skills with valid frontmatter, <= 5500 chars SKILL.md, and zero slash-command stubs", async () => {
    expect(FEYNMAN_RESEARCH_SKILLS).toHaveLength(16);
    expect(SKILL_PACKS["feynman-research"].skills).toHaveLength(16);
    expect(fs.existsSync(path.join(repoRoot, "skills", "feynman", "LICENSE.upstream"))).toBe(true);

    for (const item of FEYNMAN_RESEARCH_SKILLS) {
      const dir = path.join(repoRoot, item.sourceDir);
      const skillMdPath = path.join(dir, "SKILL.md");
      expect(fs.existsSync(skillMdPath)).toBe(true);

      const raw = fs.readFileSync(skillMdPath, "utf8");
      expect(raw.length).toBeLessThanOrEqual(5500);
      expect(raw).not.toMatch(/do not try to read a relative prompt-template path/i);
      expect(raw).not.toMatch(/Run the \/[a-z]+ workflow/i);

      const fm = parseSkillFrontmatter(raw);
      expect(fm.name).toBe(item.id);
      expect(fm.description.length).toBeGreaterThan(20);
      expect(fm.description.length).toBeLessThanOrEqual(200);
      expect(fm.license).toBe("MIT");

      const resources = await listSkillResources(dir);
      expect(resources.length).toBeLessThanOrEqual(40);
    }
  });

  it("installs the feynman-research pack into Skills Hub without touching core 8 skills default", async () => {
    fs.mkdirSync(storeDir, { recursive: true });
    const res = await installBuiltin9RouterSkills({
      pack: "feynman-research",
      projectRoot: repoRoot,
      storeDir,
    });
    expect(res.errors).toEqual([]);
    expect(res.installed).toHaveLength(16);
    for (const s of res.installed) {
      expect(s.category).toBe("Research & Docs");
      expect(s.sourceType).toBe("builtin");
      expect(s.sourceRef).toBe(`feynman-research:${s.slug}`);
      expect(fs.existsSync(path.join(storeDir, s.slug, "SKILL.md"))).toBe(true);
    }

    // Core 8 skills were NOT installed when pack="feynman-research" was requested
    for (const core of SKILLS) {
      expect(fs.existsSync(path.join(storeDir, core.id, "SKILL.md"))).toBe(false);
    }
  });

  it("keeps omitted pack behavior scoped to core 8 skills when ids is omitted", async () => {
    const emptyFetcher = async () => new Response("# Core\n", { status: 200 });
    const res = await installBuiltin9RouterSkills({
      projectRoot: repoRoot,
      storeDir,
      fetcher: emptyFetcher,
    });
    expect(res.installed.map((s) => s.slug)).toEqual(SKILLS.map((s) => s.id));
  });
});
