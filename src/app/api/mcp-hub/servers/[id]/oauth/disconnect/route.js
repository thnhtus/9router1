import { NextResponse } from "next/server";
import { getMcpServerById } from "@/lib/db/repos/mcpServersRepo.js";
import { clearOAuthTokens } from "@/lib/db/repos/mcpOAuthRepo.js";
import { notifyToolsChanged, stopServer } from "@/lib/mcp/hubManager.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const existing = await getMcpServerById(id);
    if (!existing) {
      return NextResponse.json({ error: "Server not found" }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    await stopServer(id).catch(() => {});
    await clearOAuthTokens(id, {
      clearClientInfo: true,
      clearManualClient: Boolean(body?.clearManualClient),
      status: "unauthenticated",
      lastError: null,
    });
    notifyToolsChanged();

    const updated = await getMcpServerById(id);
    return NextResponse.json({ ok: true, oauthMeta: updated?.oauthMeta || null });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
