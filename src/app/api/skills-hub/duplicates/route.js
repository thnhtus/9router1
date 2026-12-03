import { NextResponse } from "next/server";
import { buildDuplicateReport, markDuplicateSkills, clearDuplicateMarks } from "@/lib/skillsHub/duplicates.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const clampThreshold = (val) => {
  const n = Number(val);
  if (!Number.isFinite(n)) return undefined;
  return Math.min(0.95, Math.max(0.3, n));
};

export async function GET(request) {
  try {
    const url = new URL(request.url);
    const threshold = clampThreshold(url.searchParams.get("threshold"));
    const report = await buildDuplicateReport(threshold === undefined ? {} : { threshold });
    return NextResponse.json(report);
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = body?.action || "mark";
    if (action === "clear") {
      const result = await clearDuplicateMarks();
      return NextResponse.json(result);
    }
    if (action !== "mark") {
      return NextResponse.json({ error: `Unknown action "${action}"` }, { status: 400 });
    }
    const result = await markDuplicateSkills({ apply: true });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
