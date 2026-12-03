import { describe, it, expect, beforeEach, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const prevSkillsDir = process.env.SKILLS_HUB_DIR;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "9router-sh-importer-"));
const dataDir = path.join(tmpRoot, "data");
const homeDir = path.join(tmpRoot, "home");
const storeDir = path.join(dataDir, "skills");
process.env.DATA_DIR = dataDir;
process.env.SKILLS_HUB_DIR = storeDir;

const {
  summarizeUnimportedLocalSkills,
  scanLocalHarnessSkills,
  importLocalSkills,
  parseSkillSourceUrl,
  installSkillFromUrl,
  installBuiltin9RouterSkills,
} = await import("../../src/lib/skillsHub/importer.js");

const { sanitizeAiSkillDraft, extractJsonObject } = await import("../../src/lib/skillsHub/aiDraftParser.js");

describe("Skills Hub importer & AI draft parser", () => {
  beforeEach(() => {
    fs.mkdirSync(storeDir, { recursive: true });
    fs.mkdirSync(path.join(homeDir, ".claude", "skills", "dup-skill", "scripts"), { recursive: true });
    fs.mkdirSync(path.join(homeDir, ".pi", "agent", "skills", "dup-skill"), { recursive: true });

    // Higher quality copy in Claude (has scripts + longer body + description)
    fs.writeFileSync(
      path.join(homeDir, ".claude", "skills", "dup-skill", "SKILL.md"),
      `---\nname: dup-skill\ndescription: Use when auditing performance metrics and traces.\nlicense: MIT\n---\n# Dup Skill\n## Guide\n${"Instructions ".repeat(50)}\n## Example\n\`\`\`sh\necho hi\n\`\`\`\n## Notes\nDone.\n`
    );
    fs.writeFileSync(path.join(homeDir, ".claude", "skills", "dup-skill", "scripts", "run.sh"), "echo 1\n");

    // Thin copy in Pi
    fs.writeFileSync(
      path.join(homeDir, ".pi", "agent", "skills", "dup-skill", "SKILL.md"),
      "---\nname: dup-skill\ndescription: Short\n---\n# Thin\n"
    );
  });

  afterAll(() => {
    delete global._dbAdapter;
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevSkillsDir === undefined) delete process.env.SKILLS_HUB_DIR;
    else process.env.SKILLS_HUB_DIR = prevSkillsDir;
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  });

  it("summarizes unimported local skills, detects duplicates, picks best copy on import, and clears count", async () => {
    const before = await summarizeUnimportedLocalSkills({ homeDir, storeDir });
    expect(before.uniqueSlugs).toBe(1);
    expect(before.totalItems).toBe(2);
    expect(before.byHarness.map((h) => h.id)).toEqual(["claude-code", "pi"]);

    const scan = await scanLocalHarnessSkills({ homeDir, storeDir });
    expect(scan.items).toHaveLength(2);
    expect(scan.duplicates.sameName).toHaveLength(1);
    expect(scan.duplicates.sameName[0].name).toBe("dup-skill");

    const imported = await importLocalSkills({ homeDir, storeDir, conflictPolicy: "keep-best" });
    expect(imported.imported).toHaveLength(1);
    expect(imported.imported[0].fromHarness).toBe("claude-code");
    expect(imported.imported[0].dedupedCount).toBe(1);
    expect(fs.existsSync(path.join(storeDir, "dup-skill", "scripts", "run.sh"))).toBe(true);

    const after = await summarizeUnimportedLocalSkills({ homeDir, storeDir });
    expect(after.uniqueSlugs).toBe(0);
    expect(after.totalItems).toBe(0);
  });

  it("blocks SSRF targets (loopback and cloud metadata) via real fetchPublic", async () => {
    await expect(installSkillFromUrl({ url: "http://127.0.0.1:20128/SKILL.md", storeDir })).rejects.toThrow(/Blocked URL/i);
    await expect(installSkillFromUrl({ url: "http://169.254.169.254/latest/meta-data", storeDir })).rejects.toThrow(/Blocked URL/i);
  });

  it("parses GitHub URLs and installs directory trees via mocked Contents API", async () => {
    const parsed = parseSkillSourceUrl("https://github.com/acme/tools/tree/main/skills/my-tool");
    expect(parsed).toMatchObject({ kind: "github-dir", owner: "acme", repo: "tools", ref: "main", path: "skills/my-tool" });

    const mockFetch = async (targetUrl) => {
      if (targetUrl.includes("/contents/skills/my-tool/scripts")) {
        return new Response(
          JSON.stringify([
            { name: "helper.js", type: "file", download_url: "https://raw.githubusercontent.com/acme/tools/main/skills/my-tool/scripts/helper.js" },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (targetUrl.includes("/contents/skills/my-tool")) {
        return new Response(
          JSON.stringify([
            { name: "SKILL.md", type: "file", download_url: "https://raw.githubusercontent.com/acme/tools/main/skills/my-tool/SKILL.md" },
            { name: "scripts", type: "dir", url: "https://api.github.com/repos/acme/tools/contents/skills/my-tool/scripts?ref=main" },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (targetUrl.endsWith("/SKILL.md")) {
        return new Response("---\nname: my-tool\ndescription: Use when testing remote install.\n---\n# My Tool\n", { status: 200 });
      }
      if (targetUrl.endsWith("/helper.js")) {
        return new Response("console.log('ok');\n", { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const saved = await installSkillFromUrl({
      url: "https://github.com/acme/tools/tree/main/skills/my-tool",
      storeDir,
      fetcher: mockFetch,
    });
    expect(saved.slug).toBe("my-tool");
    expect(saved.sourceType).toBe("github");
    expect(fs.existsSync(path.join(storeDir, "my-tool", "scripts", "helper.js"))).toBe(true);
  });

  it("installs 9Router built-in skills from local repo skills/ directory", async () => {
    const out = await installBuiltin9RouterSkills({
      ids: ["9router"],
      projectRoot: process.cwd(),
      storeDir,
    });
    expect(out.errors).toEqual([]);
    expect(out.installed).toHaveLength(1);
    expect(out.installed[0].slug).toBe("9router");
    expect(out.installed[0].sourceType).toBe("builtin");
    expect(fs.existsSync(path.join(storeDir, "9router", "SKILL.md"))).toBe(true);
  });

  it("sanitizes AI skill drafts and injects missing frontmatter", () => {
    const raw = "```json\n" + JSON.stringify({
      slug: "Quick Lint!",
      name: "Quick Lint",
      description: "Use when checking lint issues.",
      content: "# Quick Lint\n## Usage\nRun lint.",
    }) + "\n```";
    const obj = extractJsonObject(raw);
    const draft = sanitizeAiSkillDraft(obj);
    expect(draft.slug).toBe("quick-lint");
    expect(draft.content).toMatch(/^---\r?\nname: quick-lint/);
    expect(draft.autoScore).toBeGreaterThan(0);
  });
});
