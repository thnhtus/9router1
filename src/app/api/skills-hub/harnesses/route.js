import { NextResponse } from "next/server";
import { listHubSkills } from "@/lib/db/repos/skillsHubRepo.js";
import {
  ensureDefaultSkillProfile,
  getSkillProfileBySlug,
  resolveProfileSkills,
} from "@/lib/db/repos/skillProfilesRepo.js";
import { reconcileStoreWithDb } from "@/lib/skillsHub/store.js";
import { inspectAllSkillHarnesses, syncSkillHarnesses } from "@/lib/skillsHub/harnessSync.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await ensureDefaultSkillProfile();
    const harnesses = inspectAllSkillHarnesses();
    return NextResponse.json({ harnesses });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    await ensureDefaultSkillProfile();
    const body = await request.json().catch(() => ({}));
    const action = body?.action === "unsync" ? "unsync" : "sync";
    const profileSlug = typeof body?.profileSlug === "string" && body.profileSlug.trim()
      ? body.profileSlug.trim().toLowerCase()
      : "default";
    const replaceConflicts = Boolean(body?.replaceConflicts);
    const harnessIds = Array.isArray(body?.harnessIds)
      ? body.harnessIds.filter((id) => typeof id === "string" && id.trim())
      : null;

    let skills = [];
    if (action === "sync") {
      const profile = await getSkillProfileBySlug(profileSlug);
      if (!profile) {
        return NextResponse.json({ error: `Unknown skill profile: ${profileSlug}` }, { status: 400 });
      }
      await reconcileStoreWithDb();
      const allSkills = await listHubSkills({ enabledOnly: true });
      skills = resolveProfileSkills(profile, allSkills);
    }

    const out = syncSkillHarnesses({
      harnessIds,
      profileSlug,
      skills,
      action,
      replaceConflicts,
    });

    return NextResponse.json(out);
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
