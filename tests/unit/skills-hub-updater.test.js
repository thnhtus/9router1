import { describe, it, expect, beforeEach, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const prevSkillsDir = process.env.SKILLS_HUB_DIR;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "9router-sh-updater-"));
const dataDir = path.join(tmpRoot, "data");
const storeDir = path.join(dataDir, "skills");
process.env.DATA_DIR = dataDir;
process.env.SKILLS_HUB_DIR = storeDir;

const { writeSkillContent, resolveSkillDir, getSkillBackupsRoot } = await import(
  "../../src/lib/skillsHub/store.js"
);
const { getHubSkillBySlug, listSkillVersions } = await import(
  "../../src/lib/db/repos/skillsHubRepo.js"
);
const { checkUpdates, applyUpdate, rollbackSkill } = await import(
  "../../src/lib/skillsHub/updater.js"
);

const REMOTE_URL = "https://raw.githubusercontent.com/acme/skills/main/demo-skill/SKILL.md";

const remoteContent = (body) =>
  `---\nname: demo-skill\ndescription: Use when testing skill updates.\n---\n${body}\n`;

function mockFetcher(remoteBody, { fail = false } = {}) {
  return async (url) => {
    if (fail) throw new Error("network down");
    if (String(url).endsWith("/SKILL.md")) {
      return new Response(remoteContent(remoteBody), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
}

async function seedSkill(slug, body) {
  return writeSkillContent(slug, remoteContent(body), {
    sourceType: "url",
    sourceRef: REMOTE_URL,
  });
}

describe("Skills Hub updater (check / apply / rollback)", () => {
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

  it("reports current when the source is unchanged", async () => {
    await seedSkill("demo-skill", "# v1");
    const res = await checkUpdates({ slugs: ["demo-skill"], force: true, fetcher: mockFetcher("# v1") });
    expect(res.items[0].status).toBe("current");
    expect((await getHubSkillBySlug("demo-skill")).updateStatus).toBe("current");
  });

  it("applies an update, keeps a version, and rolls back", async () => {
    await seedSkill("demo-skill", "# v1");
    const check = await checkUpdates({ slugs: ["demo-skill"], force: true, fetcher: mockFetcher("# v2") });
    expect(check.items[0].status).toBe("outdated");
    expect(check.items[0].diff.changed).toContain("SKILL.md");

    const applied = await applyUpdate("demo-skill", { fetcher: mockFetcher("# v2") });
    expect(applied.skill.updateStatus).toBe("current");
    const afterUpdate = fs.readFileSync(path.join(resolveSkillDir("demo-skill"), "SKILL.md"), "utf-8");
    expect(afterUpdate).toContain("# v2");

    const versions = await listSkillVersions(applied.skill.id);
    expect(versions.length).toBe(1);
    expect(versions[0].backupDir).toContain(getSkillBackupsRoot());

    const rolled = await rollbackSkill("demo-skill");
    expect(rolled.restoredFrom).toBe(versions[0].id);
    const afterRollback = fs.readFileSync(path.join(resolveSkillDir("demo-skill"), "SKILL.md"), "utf-8");
    expect(afterRollback).toContain("# v1");
  });

  it("flags a manual edit as modified and refuses to overwrite without force", async () => {
    await seedSkill("demo-skill", "# v1");
    // Create a version baseline by applying one update.
    await applyUpdate("demo-skill", { fetcher: mockFetcher("# v2") });

    // Hand-edit the local copy.
    fs.writeFileSync(path.join(resolveSkillDir("demo-skill"), "SKILL.md"), remoteContent("# hand-edited"));

    const check = await checkUpdates({ slugs: ["demo-skill"], force: true, fetcher: mockFetcher("# v3") });
    expect(check.items[0].status).toBe("modified");

    await expect(applyUpdate("demo-skill", { fetcher: mockFetcher("# v3") })).rejects.toThrow(/edited locally/i);
    await expect(applyUpdate("demo-skill", { force: true, fetcher: mockFetcher("# v3") })).resolves.toBeTruthy();
  });

  it("marks unreachable sources without changing the skill", async () => {
    await seedSkill("demo-skill", "# v1");
    const res = await checkUpdates({ slugs: ["demo-skill"], force: true, fetcher: mockFetcher("", { fail: true }) });
    expect(res.items[0].status).toBe("unreachable");
    expect(res.items[0].error).toMatch(/network down/);
    const raw = fs.readFileSync(path.join(resolveSkillDir("demo-skill"), "SKILL.md"), "utf-8");
    expect(raw).toContain("# v1");
  });

  it("rejects remote content without frontmatter instead of overwriting", async () => {
    await seedSkill("demo-skill", "# v1");
    // Force bypasses the manual-edit guard so the remote-content validation is
    // what rejects the update; the local copy must survive untouched.
    const fetcher = async () => new Response("just an html error page", { status: 200 });
    await expect(applyUpdate("demo-skill", { force: true, fetcher })).rejects.toThrow(/frontmatter/i);
    const raw = fs.readFileSync(path.join(resolveSkillDir("demo-skill"), "SKILL.md"), "utf-8");
    expect(raw).toContain("# v1");
  });

  it("caches check results within the TTL", async () => {
    await seedSkill("demo-skill", "# v1");
    await checkUpdates({ slugs: ["demo-skill"], force: true, fetcher: mockFetcher("# v2") });
    const second = await checkUpdates({ slugs: ["demo-skill"], fetcher: mockFetcher("# v2") });
    expect(second.items[0].cached).toBe(true);
    expect(second.checked).toBe(0);
  });
});
