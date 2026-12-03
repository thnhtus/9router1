import { NextResponse } from "next/server";
import { getHubSkillBySlug, normalizeSkillSlug, validateSkillSlug } from "@/lib/db/repos/skillsHubRepo.js";
import { reconcileStoreWithDb, writeSkillContent } from "@/lib/skillsHub/store.js";
import { findDuplicateSkills } from "@/shared/utils/skillDuplicates.js";
import { skillPickStats } from "@/lib/skillPickStats.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [skills, stats24h] = await Promise.all([
      reconcileStoreWithDb(),
      skillPickStats(24).catch(() => ({ topSkills: [] })),
    ]);

    const dup = findDuplicateSkills(
      skills.map((s) => ({ key: s.id, name: s.slug, root: "hub", description: s.description }))
    );
    const picksMap = new Map((stats24h?.topSkills || []).map((t) => [t.skill, t.picks || 0]));

    const enriched = skills.map((s) => ({
      ...s,
      picks24h: picksMap.get(s.slug) || 0,
      closeWith: dup.closeWith.get(s.id) || [],
    }));

    return NextResponse.json({
      skills: enriched,
      duplicates: {
        closePairs: dup.closePairs,
      },
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const rawSlug = body?.slug || body?.name || "";
    const slug = normalizeSkillSlug(rawSlug);
    validateSkillSlug(slug);

    const existing = await getHubSkillBySlug(slug);
    if (existing && !body?.overwrite) {
      return NextResponse.json({ error: `Skill "${slug}" already exists` }, { status: 400 });
    }

    const content = typeof body?.content === "string" ? body.content : "";
    if (!content.trim() || content.length > 200_000) {
      return NextResponse.json({ error: "SKILL.md content is required (max 200,000 chars)" }, { status: 400 });
    }

    const saved = await writeSkillContent(slug, content, {
      category: body.category,
      tags: body.tags,
      enabled: body.enabled !== false,
      sourceType: body.sourceType || "local",
      sourceRef: body.sourceRef || null,
      userRating: body.userRating,
    });

    return NextResponse.json({ skill: saved }, { status: 201 });
  } catch (err) {
    const status = /Invalid|Slug|required|already exists/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}
