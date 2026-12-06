import { NextResponse } from "next/server";
import { getMcpServerById } from "@/lib/db/repos/mcpServersRepo.js";
import { getServerRuntime } from "@/lib/mcp/hubManager.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  try {
    const { id } = await params;
    const server = await getMcpServerById(id);
    if (!server) {
      return NextResponse.json({ error: "Server not found" }, { status: 404 });
    }
    const runtimeInfo = getServerRuntime(id);
    return NextResponse.json({
      serverId: id,
      runtimeStatus: runtimeInfo.status,
      toolCount: runtimeInfo.toolCount || 0,
      oauthMeta: server.oauthMeta,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
