import { NextResponse } from "next/server";
import { getMcpProfileById } from "@/lib/db/repos/mcpProfilesRepo.js";
import { createProfileBridge } from "@/lib/mcp/codeMode/index.js";
import { API_MAX_CHARS } from "@/lib/mcp/codeMode/limits.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const profile = await getMcpProfileById(id);
    if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });

    let body = {};
    try { body = await request.json(); } catch { /* empty body is fine */ }

    const bridge = await createProfileBridge(profile);
    const api = bridge.getApi({ server: typeof body.server === "string" ? body.server : undefined });

    return NextResponse.json({
      profile: profile.slug,
      format: body.format === "json" ? "json" : "ts",
      text: body.format === "json" ? api.jsonText : api.apiText,
      toolCount: api.toolCount,
      charCount: api.charCount,
      truncated: api.truncated,
      hash: api.hash,
      maxChars: API_MAX_CHARS,
      sandboxAvailable: true,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
