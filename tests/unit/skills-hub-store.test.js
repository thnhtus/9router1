import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const prevSkillsDir = process.env.SKILLS_HUB_DIR;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-skills-hub-store-"));
process.env.DATA_DIR = tmpDir;
process.env.SKILLS_HUB_DIR = path.join(tmpDir, "skills");

const {
  getSkillsStoreDir,
  resolveSkillDir,
  parseSkillFrontmatter,
  inspectSkillDir,
  writeSkillContent,
  readSkillContent,
  readSkillResourceFile,
  copyDirDereferenced,
  deleteSkillDir,
  reconcileStoreWithDb,
  trustLevel,
  executableFiles,
} = await import("../../src/lib/skillsHub/store.js");

const { getHubSkillBySlug } = await import("../../src/lib/db/repos/skillsHubRepo.js");

const SAMPLE_SKILL = `---
name: sample-skill
description: Use when building and testing Skills Hub store workflows end to end.
license: MIT
allowed-tools: Read, Write
tags: [testing, hub]
---
# Sample Skill

## Overview
${"Detailed operational instructions for sample skill. ".repeat(35)}

## Usage
\`\`\`bash
echo "hello"
\`\`\`

## Notes
${"Remember to verify resource directories. ".repeat(30)}
`;

describe("Skills Hub canonical store", () => {
  beforeAll(() => {
    fs.mkdirSync(getSkillsStoreDir(), { recursive: true });
  });

  afterAll(() => {
    delete global._dbAdapter;
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevSkillsDir === undefined) delete process.env.SKILLS_HUB_DIR;
    else process.env.SKILLS_HUB_DIR = prevSkillsDir;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it("rejects path traversal in resolveSkillDir and readSkillResourceFile", async () => {
    expect(() => resolveSkillDir("../escape")).toThrow();
    expect(() => resolveSkillDir("foo/bar")).toThrow();

    await writeSkillContent("safe-skill", SAMPLE_SKILL);
    await expect(readSkillResourceFile("safe-skill", "../../etc/passwd")).rejects.toThrow();
    await expect(readSkillResourceFile("safe-skill", "/etc/passwd")).rejects.toThrow();
  });

  it("scores bundled top-level resource folders identically to scoreSkill()", async () => {
    const dir = resolveSkillDir("scored-skill");
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), SAMPLE_SKILL.replace("name: sample-skill", "name: scored-skill"));
    fs.writeFileSync(path.join(dir, "scripts", "run.sh"), "#!/bin/sh\necho ok\n");

    const inspected = await inspectSkillDir(dir, "scored-skill");
    expect(inspected.autoGrade).toBe("A");
    expect(inspected.autoScore).toBeGreaterThanOrEqual(80);
    expect(inspected.resources).toEqual(["scripts/run.sh"]);
    expect(inspected.signals).not.toContain("no bundled resources");

    const resFile = await readSkillResourceFile("scored-skill", "scripts/run.sh");
    expect(resFile.content).toContain("echo ok");
  });

  it("rejects symlinks escaping source or skill directory", async () => {
    const outsideFile = path.join(tmpDir, "secret.txt");
    fs.writeFileSync(outsideFile, "TOP_SECRET");

    const srcDir = path.join(tmpDir, "bad-import");
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, "SKILL.md"), SAMPLE_SKILL);
    fs.symlinkSync(outsideFile, path.join(srcDir, "leak.txt"));

    await expect(copyDirDereferenced(srcDir, path.join(getSkillsStoreDir(), "bad-import"))).rejects.toThrow(/escap/i);

    // Also test readSkillResourceFile against symlink escape directly
    const safeDir = resolveSkillDir("safe-skill");
    fs.symlinkSync(outsideFile, path.join(safeDir, "escape.txt"));
    await expect(readSkillResourceFile("safe-skill", "escape.txt")).rejects.toThrow(/escap/i);
  });

  it("reconciles manually added and deleted disk folders with SQLite", async () => {
    const manualDir = path.join(getSkillsStoreDir(), "manual-disk-skill");
    fs.mkdirSync(manualDir, { recursive: true });
    fs.writeFileSync(path.join(manualDir, "SKILL.md"), SAMPLE_SKILL.replace("name: sample-skill", "name: manual-disk-skill"));

    const afterAdd = await reconcileStoreWithDb();
    expect(afterAdd.some((s) => s.slug === "manual-disk-skill")).toBe(true);
    const dbRow = await getHubSkillBySlug("manual-disk-skill");
    expect(dbRow).toBeTruthy();

    const read = await readSkillContent("manual-disk-skill");
    expect(read.raw).toContain("Detailed operational instructions");

    await deleteSkillDir("manual-disk-skill");
    const afterDel = await reconcileStoreWithDb();
    expect(afterDel.some((s) => s.slug === "manual-disk-skill")).toBe(false);
    expect(await getHubSkillBySlug("manual-disk-skill")).toBeNull();
  });

  it("derives trust from origin and flags executable resources", () => {
    expect(trustLevel({ sourceType: "builtin", resources: [] }).level).toBe("high");
    expect(trustLevel({ sourceType: "local", resources: [] }).level).toBe("medium");
    expect(trustLevel({ sourceType: "github", resources: [] }).level).toBe("medium");
    expect(trustLevel({ sourceType: "url", resources: [] }).level).toBe("low");
    expect(trustLevel({ sourceType: "ai", resources: [] }).level).toBe("low");

    // Executable files downgrade one level and add a warning flag.
    const withScript = trustLevel({ sourceType: "builtin", resources: ["scripts/run.sh"] });
    expect(withScript.level).toBe("medium");
    expect(withScript.flags.join(" ")).toMatch(/executable files/);

    const localScript = trustLevel({ sourceType: "local", resources: ["scripts/a.py"] });
    expect(localScript.level).toBe("low");

    expect(executableFiles(["references/a.md", "scripts/run.sh", "assets/logo.png"])).toEqual(["scripts/run.sh"]);
    expect(trustLevel({ sourceType: "ai", resources: [] }).flags.join(" ")).toMatch(/AI-drafted/);
  });

  it("parses frontmatter tags and descriptions reliably", () => {
    const fm = parseSkillFrontmatter(SAMPLE_SKILL);
    expect(fm.name).toBe("sample-skill");
    expect(fm.tags).toEqual(["testing", "hub"]);
    expect(fm.license).toBe("MIT");
  });
});
