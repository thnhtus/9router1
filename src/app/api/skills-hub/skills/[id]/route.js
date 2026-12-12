import { NextResponse } from "next/server";
import {
  getHubSkillById,
  getHubSkillBySlug,
  updateHubSkill,
  deleteHubSkill,
} from "@/lib/db/repos/skillsHubRepo.js";
import { removeSkillFromAllProfiles } from "@/lib/db/repos/skillProfilesRepo.js";
import { clearSkillCatalog } from "@/lib/piSkills.js";
import {
  readSkillContent,
  readSkillResourceFile,
  writeSkillContent,
  deleteSkillDir,
  trustLevel,
} from "@/lib/skillsHub/store.js";
import { listSkillVersions } from "@/lib/db/repos/skillsHubRepo.js";
import { pruneDeletedSkillLinks } from "@/lib/skillsHub/harnessSync.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function findSkill(idOrSlug) {
  return (await getHubSkillById(idOrSlug)) || (await getHubSkillBySlug(idOrSlug));
}

export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const skill = await findSkill(id);
    if (!skill) {
      return NextResponse.json({ error: "Skill not found" }, { status: 404 });
    }

    const reqUrl = new URL(request.url);
    const fileParam = reqUrl.searchParams.get("file");
    if (fileParam) {
      const fileData = await readSkillResourceFile(skill.slug, fileParam, { maxBytes: 100_000 });
      return NextResponse.json({ skill, fileContent: fileData });
    }

    const doc = await readSkillContent(skill.slug).catch(() => ({
      path: "",
      raw: "",
      truncated: false,
      resources: skill.resources || [],
    }));
    const versions = await listSkillVersions(skill.id).catch(() => []);
    return NextResponse.json({
      skill,
      raw: doc.raw,
      truncated: doc.truncated,
      resources: doc.resources,
      trust: trustLevel({ ...skill, resources: doc.resources }),
      versions,
    });
  } catch (err) {
    const status = /Invalid|Path|Symlink|escapes|not a readable file/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}

export async function PATCH(request, { params }) {
  try {
    const { id } = await params;
    const existing = await findSkill(id);
    if (!existing) {
      return NextResponse.json({ error: "Skill not found" }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    let updated = existing;

    if (typeof body.content === "string") {
      if (!body.content.trim() || body.content.length > 200_000) {
        return NextResponse.json({ error: "SKILL.md content must be 1..200,000 chars" }, { status: 400 });
      }
      updated = await writeSkillContent(existing.slug, body.content, {
        ...(body.category !== undefined ? { category: body.category } : {}),
        ...(body.tags !== undefined ? { tags: body.tags } : {}),
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.userRating !== undefined ? { userRating: body.userRating } : {}),
      });
    } else {
      updated = await updateHubSkill(existing.id, {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.category !== undefined ? { category: body.category } : {}),
        ...(body.tags !== undefined ? { tags: body.tags } : {}),
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.userRating !== undefined ? { userRating: body.userRating } : {}),
      });
      clearSkillCatalog();
    }

    return NextResponse.json({ skill: updated });
  } catch (err) {
    const status = /Invalid|required|Slug/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}

export async function DELETE(_request, { params }) {
  try {
    const { id } = await params;
    const existing = await findSkill(id);
    if (!existing) {
      return NextResponse.json({ error: "Skill not found" }, { status: 404 });
    }

    await deleteSkillDir(existing.slug);
    await deleteHubSkill(existing.id);
    await removeSkillFromAllProfiles(existing.id);
    const prunedHarnesses = pruneDeletedSkillLinks(existing.slug);
    clearSkillCatalog();

    return NextResponse.json({
      deleted: true,
      id: existing.id,
      slug: existing.slug,
      prunedHarnesses,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
