import { NextResponse } from "next/server";
import {
  listMcpServers,
  createMcpServer,
  updateMcpServer,
} from "@/lib/db/repos/mcpServersRepo.js";
import {
  ensureBootstrapped,
  startServer,
  stopServer,
  notifyToolsChanged,
} from "@/lib/mcp/hubManager.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    await ensureBootstrapped();
    const body = await request.json().catch(() => ({}));
    const nextEnabled = body?.enabled !== false;

    const servers = await listMcpServers();
    let target = servers.find(
      (s) => s.transport === "builtin" && s.config?.builtinId === "9router-research"
    );

    if (!target && nextEnabled) {
      const slugTaken = servers.some((s) => s.slug === "research");
      target = await createMcpServer({
        slug: slugTaken ? "feynman-research" : "research",
        name: "9Router Research (Feynman)",
        transport: "builtin",
        enabled: true,
        config: { builtinId: "9router-research" },
        options: { autoStart: true, smartFilterOutput: false, callTimeoutMs: 30000 },
      });
    } else if (target) {
      target = await updateMcpServer(target.id, { enabled: nextEnabled });
    }

    if (target) {
      if (nextEnabled) {
        await startServer(target.id).catch(() => {});
      } else {
        await stopServer(target.id).catch(() => {});
      }
      notifyToolsChanged();
    }

    return NextResponse.json({
      installed: Boolean(target),
      enabled: Boolean(target?.enabled),
      serverId: target?.id || null,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
