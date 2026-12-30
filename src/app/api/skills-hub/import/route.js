import { NextResponse } from "next/server";
import { listHubSkills } from "@/lib/db/repos/skillsHubRepo.js";
import {
  scanLocalHarnessSkills,
  importLocalSkills,
  installSkillFromUrl,
  installBuiltin9RouterSkills,
} from "@/lib/skillsHub/importer.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const mode = body?.mode;

    if (mode === "scan-local") {
      const result = await scanLocalHarnessSkills();
      return NextResponse.json({ mode, result });
    }

    if (mode === "import-local") {
      const conflictPolicy = ["keep-best", "skip", "overwrite"].includes(body?.conflictPolicy)
        ? body.conflictPolicy
        : "keep-best";
      const result = await importLocalSkills({
        items: Array.isArray(body?.items) ? body.items : null,
        conflictPolicy,
      });
      const skills = await listHubSkills();
      return NextResponse.json({ mode, result, skills });
    }

    if (mode === "url") {
      const skill = await installSkillFromUrl({
        url: body?.url,
        slugOverride: body?.slugOverride || "",
        overwrite: Boolean(body?.overwrite),
      });
      const skills = await listHubSkills();
      return NextResponse.json({ mode, result: { skill }, skills });
    }

    if (mode === "builtin") {
      const result = await installBuiltin9RouterSkills({
        ids: Array.isArray(body?.ids) ? body.ids : null,
        pack: typeof body?.pack === "string" ? body.pack : null,
        overwrite: Boolean(body?.overwrite),
      });
      const skills = await listHubSkills();
      return NextResponse.json({ mode, result, skills });
    }

    return NextResponse.json(
      { error: "Invalid import mode. Expected scan-local, import-local, url, or builtin." },
      { status: 400 }
    );
  } catch (err) {
    const status = /Invalid|Blocked|Slug|already exists|required|rate limit|No SKILL\.md|Unsafe|exceeds/i.test(err.message)
      ? 400
      : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}
