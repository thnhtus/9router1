import { NextResponse } from "next/server";
import { getMcpProfileById } from "@/lib/db/repos/mcpProfilesRepo.js";
import { createProfileBridge, handleCodeModeCall, RUN_CODE_TOOL } from "@/lib/mcp/codeMode/index.js";
import { normalizeCodeModeConfig } from "@/lib/mcp/codeMode/limits.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Dashboard-only "Test run" button: same handler as the MCP tool, but it works
// even when code mode is not yet enabled so users can try before saving.
export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const profile = await getMcpProfileById(id);
    if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });

    const body = await request.json().catch(() => ({}));
    const code = typeof body.code === "string" ? body.code : "";
    if (!code.trim()) return NextResponse.json({ error: "code is required" }, { status: 400 });

    const cfg = normalizeCodeModeConfig(profile.codeMode);
    const forced = { ...profile, codeMode: { ...cfg, enabled: true } };
    const bridge = await createProfileBridge(profile);

    const result = await handleCodeModeCall({
      profile: forced,
      toolName: RUN_CODE_TOOL,
      args: { code },
      getApi: bridge.getApi,
      callTool: bridge.callTool,
      sessionId: `dashboard-test-${profile.id}`,
      clientName: "dashboard-test",
      redact: bridge.redact,
    });

    return NextResponse.json({
      isError: !!result.isError,
      text: result.content?.[0]?.text || "",
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
