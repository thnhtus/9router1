import { NextResponse } from "next/server";
import {
  countCodeModeRuns,
  codeModeStatusCounts,
  getCodeModeRun,
  listCodeModeRuns,
  pruneCodeModeRuns,
} from "@/lib/db/repos/codeModeRunsRepo.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (id) {
      const run = await getCodeModeRun(id);
      if (!run) return NextResponse.json({ error: "Run not found" }, { status: 404 });
      return NextResponse.json({ run });
    }

    const profileSlug = searchParams.get("profile") || null;
    const limit = Number(searchParams.get("limit") || 50);
    const offset = Number(searchParams.get("offset") || 0);
    const [runs, total24h, byStatus] = await Promise.all([
      listCodeModeRuns({ profileSlug, limit, offset }),
      countCodeModeRuns({ sinceHours: 24 }),
      codeModeStatusCounts({ sinceHours: 24 }),
    ]);
    return NextResponse.json({ runs, total24h, byStatus });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const keepPerProfile = Number(searchParams.get("keep") || 500);
    const maxAgeDays = Number(searchParams.get("maxAgeDays") || 30);
    const result = await pruneCodeModeRuns({ keepPerProfile, maxAgeDays });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
