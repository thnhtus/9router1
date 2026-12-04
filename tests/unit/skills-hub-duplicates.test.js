import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const prevSkillsDir = process.env.SKILLS_HUB_DIR;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-skills-duplicates-"));
process.env.DATA_DIR = tmpDir;
process.env.SKILLS_HUB_DIR = path.join(tmpDir, "skills");

const { writeSkillContent, getSkillsStoreDir } = await import("../../src/lib/skillsHub/store.js");
const { getHubSkillBySlug } = await import("../../src/lib/db/repos/skillsHubRepo.js");
const {
  buildDuplicateReport,
  markDuplicateSkills,
  clearDuplicateMarks,
  duplicatePairKey,
  DUPLICATE_TAG,
} = await import("../../src/lib/skillsHub/duplicates.js");

const skill = (name, description) => `---
name: ${name}
description: ${description}
---
# ${name}

## Steps
1. Do the thing.
`;

describe("Skills Hub duplicate marking", () => {
  beforeAll(async () => {
    fs.mkdirSync(getSkillsStoreDir(), { recursive: true });
    await writeSkillContent(
      "quant-a",
      skill("quant-a", "Build quant trading systems for the Vietnam stock market with backtests and signals.")
    );
    await writeSkillContent(
      "quant-b",
      skill("quant-b", "Build quant trading systems for the Vietnam stock market with backtests and data feeds.")
    );
    await writeSkillContent("unrelated", skill("unrelated", "Render pixel art sprites with NES era palettes and dithering."));
  });

  afterAll(() => {
    delete global._dbAdapter;
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevSkillsDir === undefined) delete process.env.SKILLS_HUB_DIR;
    else process.env.SKILLS_HUB_DIR = prevSkillsDir;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it("reports only the overlapping pair, with path and on-disk facts", async () => {
    const report = await buildDuplicateReport({ threshold: 0.5 });
    expect(report.pairs).toHaveLength(1);
    const [pair] = report.pairs;
    expect(pair.key).toBe(duplicatePairKey("quant-a", "quant-b"));
    expect(pair.a.slug).toBe("quant-a");
    expect(pair.b.slug).toBe("quant-b");
    expect(pair.ratio).toBeGreaterThanOrEqual(0.5);
    expect(pair.a.exists).toBe(true);
    expect(pair.a.path).toBe(path.join(getSkillsStoreDir(), "quant-a"));
    expect(pair.a.files).toBeGreaterThanOrEqual(1);
    expect(pair.a.bytes).toBeGreaterThan(0);
    expect(pair.verdict).toBe("review");
    expect(pair.a.marked).toBe(false);
  });

  it("marks both sides via tags without touching SKILL.md or enabled state", async () => {
    const before = await getHubSkillBySlug("quant-a");
    const mdPath = path.join(getSkillsStoreDir(), "quant-a", "SKILL.md");
    const mdBefore = fs.readFileSync(mdPath, "utf-8");

    const result = await markDuplicateSkills({ apply: true });
    expect(result.updated.map((u) => u.slug).sort()).toEqual(["quant-a", "quant-b"]);

    const a = await getHubSkillBySlug("quant-a");
    const b = await getHubSkillBySlug("quant-b");
    expect(a.tags).toContain(DUPLICATE_TAG);
    expect(a.tags).toContain("dup-with:quant-b");
    expect(b.tags).toContain("dup-with:quant-a");
    expect(a.enabled).toBe(before.enabled);
    expect(fs.readFileSync(mdPath, "utf-8")).toBe(mdBefore);

    const unrelated = await getHubSkillBySlug("unrelated");
    expect(unrelated.tags).not.toContain(DUPLICATE_TAG);

    const report = await buildDuplicateReport({ threshold: 0.5 });
    expect(report.pairs[0].a.marked).toBe(true);
    expect(report.pairs[0].b.marked).toBe(true);
  });

  it("is idempotent and clears marks while keeping user tags", async () => {
    await markDuplicateSkills({ apply: true });
    const a = await getHubSkillBySlug("quant-a");
    expect(a.tags.filter((t) => t === DUPLICATE_TAG)).toHaveLength(1);

    const { updateHubSkill } = await import("../../src/lib/db/repos/skillsHubRepo.js");
    await updateHubSkill(a.id, { tags: [...a.tags, "keep-me"] });

    await clearDuplicateMarks();
    const cleared = await getHubSkillBySlug("quant-a");
    expect(cleared.tags).toContain("keep-me");
    expect(cleared.tags).not.toContain(DUPLICATE_TAG);
    expect(cleared.tags.some((t) => t.startsWith("dup-with:"))).toBe(false);

    const report = await buildDuplicateReport({ threshold: 0.5 });
    expect(report.pairs[0].a.marked).toBe(false);
  });
});
