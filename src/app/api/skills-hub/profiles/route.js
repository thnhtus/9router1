import { NextResponse } from "next/server";
import { listHubSkills, normalizeSkillSlug } from "@/lib/db/repos/skillsHubRepo.js";
import {
  listSkillProfiles,
  createSkillProfile,
  resolveProfileSkills,
} from "@/lib/db/repos/skillProfilesRepo.js";
import { clearSkillCatalog } from "@/lib/piSkills.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [profiles, allSkills] = await Promise.all([listSkillProfiles(), listHubSkills()]);
    const enriched = profiles.map((p) => {
      const resolved = resolveProfileSkills(p, allSkills);
      const totalChars = resolved.reduce((acc, s) => acc + (s.charCount || 0), 0);
      return {
        ...p,
        skillCount: resolved.length,
        totalChars,
        estTokens: Math.round(totalChars / 4),
        resolvedSlugs: resolved.map((s) => s.slug),
      };
    });
    return NextResponse.json({ profiles: enriched });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const slug = body?.slug ? String(body.slug).trim().toLowerCase() : normalizeSkillSlug(body?.name);
    const created = await createSkillProfile({
      slug,
      name: body?.name || slug,
      description: body?.description || "",
      skillRules: body?.skillRules || [],
    });
    clearSkillCatalog();
    return NextResponse.json({ profile: created }, { status: 201 });
  } catch (err) {
    const status = /already exists|Invalid|required|Slug/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}
