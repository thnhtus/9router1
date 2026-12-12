import { NextResponse } from "next/server";
import { checkUpdates, applyUpdate, rollbackSkill } from "@/lib/skillsHub/updater.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const asSlugList = (val) => {
  if (Array.isArray(val)) return val.map((s) => String(s || "").trim().toLowerCase()).filter(Boolean);
  if (typeof val === "string" && val.trim()) return [val.trim().toLowerCase()];
  return null;
};

export async function GET(request) {
  try {
    const url = new URL(request.url);
    const force = url.searchParams.get("force") === "1";
    const slugs = asSlugList(url.searchParams.getAll("slug"));
    const result = await checkUpdates({ slugs, force });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || "").trim();

    if (action === "check") {
      const result = await checkUpdates({ slugs: asSlugList(body?.slugs), force: Boolean(body?.force) });
      return NextResponse.json(result);
    }

    if (action === "apply" || action === "rollback") {
      const slugs = asSlugList(body?.slugs) || asSlugList(body?.slug);
      if (!slugs) {
        return NextResponse.json({ error: "slug is required" }, { status: 400 });
      }
      const results = [];
      for (const slug of slugs) {
        try {
          const r = action === "apply"
            ? await applyUpdate(slug, { force: Boolean(body?.force) })
            : await rollbackSkill(slug);
          results.push({ slug, ok: true, ...r });
        } catch (err) {
          results.push({ slug, ok: false, error: err.message });
        }
      }
      const failed = results.filter((r) => !r.ok);
      return NextResponse.json({ results }, { status: failed.length === results.length ? 400 : 200 });
    }

    return NextResponse.json({ error: `Unknown action "${action}"` }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
