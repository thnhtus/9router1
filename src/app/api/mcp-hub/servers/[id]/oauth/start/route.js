import { NextResponse } from "next/server";
import { getMcpServerById, resolveServerAuthMode } from "@/lib/db/repos/mcpServersRepo.js";
import { updateOAuthManualClient } from "@/lib/db/repos/mcpOAuthRepo.js";
import { resolveOAuthRedirectUri, startHubOAuthFlow } from "@/lib/mcp/oauthProvider.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const server = await getMcpServerById(id, { includeSecrets: true });
    if (!server) {
      return NextResponse.json({ error: "Server not found" }, { status: 404 });
    }
    if (server.transport !== "http" && server.transport !== "sse") {
      return NextResponse.json(
        { error: "OAuth is only supported for HTTP and SSE MCP servers" },
        { status: 400 }
      );
    }
    if (resolveServerAuthMode(server.config) !== "hub_oauth") {
      return NextResponse.json(
        { error: "Server authMode must be hub_oauth to start Hub OAuth login" },
        { status: 400 }
      );
    }

    const body = await request.json().catch(() => ({}));
    if (body?.manualClient !== undefined) {
      await updateOAuthManualClient(id, body.manualClient);
    }

    const redirectUri = resolveOAuthRedirectUri(request);
    const result = await startHubOAuthFlow(server, { redirectUri });
    return NextResponse.json({ ok: true, mode: "popup", ...result });
  } catch (err) {
    const msg = String(err?.message || err);
    const status = /Blocked URL|Invalid/i.test(msg) ? 400 : 502;
    return NextResponse.json({ error: msg }, { status });
  }
}
