import { NextResponse } from "next/server";
import { getMcpServerById } from "@/lib/db/repos/mcpServersRepo.js";
import {
  startServer,
  stopServer,
  restartServer,
  refreshServerTools,
  getServerLogs,
  getServerRuntime,
} from "@/lib/mcp/hubManager.js";
import { probeServerConnection } from "@/lib/mcp/serverProbe.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const server = await getMcpServerById(id);
    if (!server) return NextResponse.json({ error: "Server not found" }, { status: 404 });

    const body = await request.json().catch(() => ({}));
    const action = body?.action;

    if (action === "start") {
      const res = await startServer(id);
      return NextResponse.json({ ok: true, ...res, runtime: getServerRuntime(id) });
    }
    if (action === "stop") {
      const res = await stopServer(id);
      return NextResponse.json({ ok: true, ...res, runtime: getServerRuntime(id) });
    }
    if (action === "restart") {
      const res = await restartServer(id);
      return NextResponse.json({ ok: true, ...res, runtime: getServerRuntime(id) });
    }
    if (action === "refresh-tools") {
      const res = await refreshServerTools(id);
      return NextResponse.json({ ok: true, ...res, runtime: getServerRuntime(id) });
    }
    if (action === "logs") {
      return NextResponse.json({ ok: true, logs: getServerLogs(id), runtime: getServerRuntime(id) });
    }
    if (action === "test") {
      // Connection test: real handshake + tool listing. Never throws for an
      // unreachable server — the probe result is the payload the UI renders.
      const probe = await probeServerConnection(id);
      return NextResponse.json({
        ...probe,
        serverId: id,
        testedAt: new Date().toISOString(),
        runtime: getServerRuntime(id),
      });
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
