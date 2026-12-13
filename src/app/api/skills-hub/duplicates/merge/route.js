import { NextResponse } from "next/server";
import { mergeDuplicatePair } from "@/lib/skillsHub/duplicates.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const keepSlug = String(body?.keepSlug || "").trim().toLowerCase();
    const dropSlug = String(body?.dropSlug || "").trim().toLowerCase();
    if (!keepSlug || !dropSlug) {
      return NextResponse.json({ error: "keepSlug and dropSlug are required" }, { status: 400 });
    }
    const decisions = body?.resourceDecisions && typeof body.resourceDecisions === "object"
      ? body.resourceDecisions
      : {};
    const result = await mergeDuplicatePair({ keepSlug, dropSlug, resourceDecisions: decisions });
    return NextResponse.json(result);
  } catch (err) {
    const status = /required|different|not found|Unsafe/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}
