import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const prevSkillsDir = process.env.SKILLS_HUB_DIR;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "9router-sh-mcp-"));
const dataDir = path.join(tmpRoot, "data");
const storeDir = path.join(dataDir, "skills");
process.env.DATA_DIR = dataDir;
process.env.SKILLS_HUB_DIR = storeDir;

const { writeSkillContent, resolveSkillDir, deleteSkillDir } = await import("../../src/lib/skillsHub/store.js");
const { updateHubSkill, getHubSkillBySlug, deleteHubSkill } = await import("../../src/lib/db/repos/skillsHubRepo.js");
const { createSkillProfile } = await import("../../src/lib/db/repos/skillProfilesRepo.js");
const { getBuiltinAdapter } = await import("../../src/lib/mcp/builtinAdapters.js");
const { getSkillCatalog, clearSkillCatalog } = await import("../../src/lib/piSkills.js");

describe("9router-skills built-in MCP adapter & profile-aware piSkills", () => {
  let adapter;

  beforeAll(async () => {
    fs.mkdirSync(storeDir, { recursive: true });
    const s1 = await writeSkillContent(
      "cf-workers",
      "---\nname: cf-workers\ndescription: Use when deploying Cloudflare Workers.\ntags: [cloudflare, workers]\n---\n# CF Workers\nDeploy guide.",
      { sourceType: "local" }
    );
    const dir1 = resolveSkillDir("cf-workers");
    fs.mkdirSync(path.join(dir1, "references"), { recursive: true });
    fs.writeFileSync(path.join(dir1, "references", "cli.md"), "wrangler deploy");
    await writeSkillContent(
      "cf-workers",
      "---\nname: cf-workers\ndescription: Use when deploying Cloudflare Workers.\ntags: [cloudflare, workers]\n---\n# CF Workers\nDeploy guide.",
      { sourceType: "local" }
    );

    const s2 = await writeSkillContent(
      "shadcn-ui",
      "---\nname: shadcn-ui\ndescription: Use when building shadcn React components.\ntags: [react, ui]\n---\n# shadcn\nUI guide.",
      { sourceType: "local" }
    );
    const s3 = await writeSkillContent(
      "hidden-skill",
      "---\nname: hidden-skill\ndescription: Disabled skill\n---\n# Disabled",
      { sourceType: "local" }
    );
    await updateHubSkill(s3.id, { enabled: false });

    await createSkillProfile({
      slug: "frontend",
      name: "Frontend",
      skillRules: [{ skillId: s2.id, enabled: true }],
    });

    adapter = getBuiltinAdapter("9router-skills");
    expect(adapter).toBeTruthy();
  });

  afterAll(() => {
    clearSkillCatalog();
    delete global._dbAdapter;
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevSkillsDir === undefined) delete process.env.SKILLS_HUB_DIR;
    else process.env.SKILLS_HUB_DIR = prevSkillsDir;
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  });

  it("lists and searches enabled skills with profile filtering", async () => {
    const tools = await adapter.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      "list_skills",
      "search_skills",
      "read_skill",
      "create_skill",
      "update_skill",
      "pick_skills",
    ]);

    const allRes = await adapter.callTool("list_skills", {});
    const allList = JSON.parse(allRes.content[0].text);
    expect(allList.map((s) => s.slug)).toEqual(["cf-workers", "shadcn-ui"]);

    const profRes = await adapter.callTool("list_skills", { profile: "frontend" });
    const profList = JSON.parse(profRes.content[0].text);
    expect(profList.map((s) => s.slug)).toEqual(["shadcn-ui"]);

    const searchRes = await adapter.callTool("search_skills", { query: "cloudflare" });
    const searchList = JSON.parse(searchRes.content[0].text);
    expect(searchList.map((s) => s.slug)).toEqual(["cf-workers"]);
  });

  it("reads SKILL.md and bundled resource files while rejecting disabled skills and path traversal", async () => {
    const mdRes = await adapter.callTool("read_skill", { slug: "cf-workers" });
    const mdData = JSON.parse(mdRes.content[0].text);
    expect(mdData.content).toContain("Deploy guide.");

    const refRes = await adapter.callTool("read_skill", { slug: "cf-workers", file: "references/cli.md" });
    const refData = JSON.parse(refRes.content[0].text);
    expect(refData.content).toBe("wrangler deploy");

    const disRes = await adapter.callTool("read_skill", { slug: "hidden-skill" });
    expect(disRes.isError).toBe(true);

    const travRes = await adapter.callTool("read_skill", { slug: "cf-workers", file: "../../etc/passwd" });
    expect(travRes.isError).toBe(true);
  });

  it("creates and updates skills through the adapter but never deletes", async () => {
    const created = await adapter.callTool("create_skill", {
      slug: "agent-made",
      content: "---\nname: agent-made\ndescription: Created by an agent.\n---\n# Agent made",
      tags: ["agent"],
    });
    expect(created.isError).toBeFalsy();
    const createdPayload = JSON.parse(created.content[0].text);
    expect(createdPayload.slug).toBe("agent-made");

    const dup = await adapter.callTool("create_skill", {
      slug: "agent-made",
      content: "---\nname: agent-made\ndescription: again\n---\n# again",
    });
    expect(dup.isError).toBe(true);

    const badSlug = await adapter.callTool("create_skill", { slug: ".", content: "# x" });
    expect(badSlug.isError).toBe(true);

    const tooBig = await adapter.callTool("create_skill", {
      slug: "too-big",
      content: "x".repeat(200_001),
    });
    expect(tooBig.isError).toBe(true);

    const updated = await adapter.callTool("update_skill", {
      slug: "agent-made",
      content: "---\nname: agent-made\ndescription: Updated by an agent.\n---\n# Updated",
    });
    expect(updated.isError).toBeFalsy();
    const updatedPayload = JSON.parse(updated.content[0].text);
    expect(updatedPayload.description).toBe("Updated by an agent.");

    const unknown = await adapter.callTool("update_skill", { slug: "nope-nope", content: "# x" });
    expect(unknown.isError).toBe(true);

    const tools = await adapter.listTools();
    expect(tools.some((t) => t.name === "delete_skill")).toBe(false);

    // Clean up so the catalog test below starts from the original store.
    for (const slug of ["agent-made"]) {
      const row = await getHubSkillBySlug(slug);
      await deleteSkillDir(slug);
      if (row) await deleteHubSkill(row.id);
    }
    clearSkillCatalog();
  });

  it("serves profile-scoped catalogs through piSkills.getSkillCatalog()", async () => {
    const defCat = await getSkillCatalog({ profileSlug: "default" });
    expect(defCat.skills.map((s) => s.name)).toEqual(["cf-workers", "shadcn-ui"]);

    const feCat = await getSkillCatalog({ profileSlug: "frontend" });
    expect(feCat.skills.map((s) => s.name)).toEqual(["shadcn-ui"]);
    expect(feCat.version).not.toBe(defCat.version);
  });
});
