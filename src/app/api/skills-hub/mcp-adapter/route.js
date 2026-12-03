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
      (s) => s.transport === "builtin" && s.config?.builtinId === "9router-skills"
    );

    if (!target && nextEnabled) {
      const slugTaken = servers.some((s) => s.slug === "skills");
      target = await createMcpServer({
        slug: slugTaken ? "skills-hub" : "skills",
        name: "9Router Skills (Built-in)",
        transport: "builtin",
        enabled: true,
        config: { builtinId: "9router-skills" },
        options: { autoStart: true, smartFilterOutput: false },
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
