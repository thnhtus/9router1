import { NextResponse } from "next/server";
import {
  getSkillProfileById,
  updateSkillProfile,
  deleteSkillProfile,
} from "@/lib/db/repos/skillProfilesRepo.js";
import { clearSkillCatalog } from "@/lib/piSkills.js";
import { profileBudgets } from "@/lib/skillsHub/budget.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  try {
    const { id } = await params;
    const profile = await getSkillProfileById(id);
    if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    const budgets = await profileBudgets({ slug: profile.slug });
    return NextResponse.json({ profile, budget: budgets.profiles[0] || null, threshold: budgets.threshold });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function PATCH(request, { params }) {
  try {
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const updated = await updateSkillProfile(id, body);
    if (!updated) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    clearSkillCatalog();
    return NextResponse.json({ profile: updated });
  } catch (err) {
    const status = /already exists|Invalid|required|Slug/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}

export async function DELETE(_request, { params }) {
  try {
    const { id } = await params;
    const existing = await getSkillProfileById(id);
    if (!existing) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    await deleteSkillProfile(id);
    clearSkillCatalog();
    return NextResponse.json({ deleted: true });
  } catch (err) {
    const status = /Cannot delete/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}
