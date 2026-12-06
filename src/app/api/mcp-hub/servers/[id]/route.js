import { NextResponse } from "next/server";
import {
  getMcpServerById,
  updateMcpServer,
  deleteMcpServer,
  resolveServerAuthMode,
} from "@/lib/db/repos/mcpServersRepo.js";
import { removeServerFromAllProfiles } from "@/lib/db/repos/mcpProfilesRepo.js";
import {
  getServerRuntime,
  stopServer,
  restartServer,
  notifyToolsChanged,
} from "@/lib/mcp/hubManager.js";
import { validateStdioConfig, validateUpstreamUrl } from "@/lib/mcp/upstreamClient.js";
import { getBuiltinAdapter } from "@/lib/mcp/builtinAdapters.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  try {
    const { id } = await params;
    const server = await getMcpServerById(id);
    if (!server) return NextResponse.json({ error: "Server not found" }, { status: 404 });
    return NextResponse.json({ server: { ...server, runtime: getServerRuntime(id) } });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function PATCH(request, { params }) {
  try {
    const { id } = await params;
    const existing = await getMcpServerById(id);
    if (!existing) return NextResponse.json({ error: "Server not found" }, { status: 404 });

    const body = await request.json();
    const nextTransport = body.transport ?? existing.transport;
    const nextConfig = body.config ?? existing.config;

    if (body.transport !== undefined || body.config !== undefined) {
      if (nextTransport === "stdio") {
        validateStdioConfig(nextConfig);
      } else if (nextTransport === "http" || nextTransport === "sse") {
        await validateUpstreamUrl(nextConfig?.url, { allowLocalNetwork: Boolean(nextConfig?.allowLocalNetwork) });
      } else if (nextTransport === "builtin") {
        if (!getBuiltinAdapter(nextConfig?.builtinId)) {
          throw new Error(`Unknown built-in adapter: ${nextConfig?.builtinId}`);
        }
      }
    }

    const updated = await updateMcpServer(id, body);
    const rt = getServerRuntime(id);
    const authMode = resolveServerAuthMode(updated.config);

    // If server was disabled or switched to direct_oauth while running, stop it;
    // if config/secrets changed while running, restart it.
    if ((!updated.enabled || authMode === "direct_oauth") && rt.status === "connected") {
      await stopServer(id);
    } else if (
      updated.enabled &&
      authMode !== "direct_oauth" &&
      rt.status === "connected" &&
      (body.config !== undefined || body.secrets !== undefined || body.transport !== undefined)
    ) {
      await restartServer(id).catch(() => {});
    } else {
      notifyToolsChanged();
    }

    return NextResponse.json({
      server: {
        ...updated,
        runtime: getServerRuntime(id),
      },
    });
  } catch (err) {
    const status = /already exists|Invalid|required|Slug|Blocked URL|does not exist/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}

export async function DELETE(_request, { params }) {
  try {
    const { id } = await params;
    await stopServer(id);
    const deleted = await deleteMcpServer(id);
    if (!deleted) return NextResponse.json({ error: "Server not found" }, { status: 404 });
    await removeServerFromAllProfiles(id);
    notifyToolsChanged();
    return NextResponse.json({ deleted: true });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
