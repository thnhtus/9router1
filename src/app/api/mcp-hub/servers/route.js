import { NextResponse } from "next/server";
import {
  listMcpServers,
  createMcpServer,
  getMcpServerById,
  normalizeSlug,
  resolveServerAuthMode,
} from "@/lib/db/repos/mcpServersRepo.js";
import {
  ensureBootstrapped,
  getServerRuntime,
  startServer,
  notifyToolsChanged,
} from "@/lib/mcp/hubManager.js";
import { isOAuthChallengeError } from "@/lib/mcp/oauthProvider.js";
import { validateStdioConfig, validateUpstreamUrl } from "@/lib/mcp/upstreamClient.js";
import { getBuiltinAdapter } from "@/lib/mcp/builtinAdapters.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function validateServerPayload(body) {
  const transport = body?.transport;
  const config = body?.config && typeof body.config === "object" ? body.config : {};

  if (transport === "stdio") {
    validateStdioConfig(config);
  } else if (transport === "http" || transport === "sse") {
    await validateUpstreamUrl(config.url, { allowLocalNetwork: Boolean(config.allowLocalNetwork) });
  } else if (transport === "builtin") {
    if (!getBuiltinAdapter(config.builtinId)) {
      throw new Error(`Unknown built-in adapter: ${config.builtinId}`);
    }
  } else {
    throw new Error(`Invalid transport "${transport}"`);
  }
}

export async function GET() {
  try {
    await ensureBootstrapped();
    const servers = await listMcpServers();
    const enriched = servers.map((s) => ({
      ...s,
      runtime: getServerRuntime(s.id),
    }));
    return NextResponse.json({ servers: enriched });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    await ensureBootstrapped();
    const body = await request.json();
    await validateServerPayload(body);

    const slug = body.slug ? String(body.slug).trim().toLowerCase() : normalizeSlug(body.name);
    const created = await createMcpServer({
      slug,
      name: body.name || slug,
      transport: body.transport,
      enabled: body.enabled !== false,
      config: body.config,
      secrets: body.secrets,
      toolFilter: body.toolFilter,
      options: body.options,
      oauthManualClient: body.oauthManualClient,
    });

    const authMode = resolveServerAuthMode(created.config);
    let needsOAuthLogin = authMode === "hub_oauth" && !created.oauthMeta?.hasTokens;
    let startError = null;
    if (body.connectNow && created.enabled && authMode !== "direct_oauth" && !needsOAuthLogin) {
      try {
        await startServer(created.id);
      } catch (e) {
        // FR-008: an upstream that answers with an OAuth challenge is flipped to
        // hub-managed OAuth by ensureConnected — surface it as "needs login", not an error.
        if (isOAuthChallengeError(e)) needsOAuthLogin = true;
        else startError = e.message;
      }
    } else {
      notifyToolsChanged();
    }

    // ensureConnected may have flipped authMode to hub_oauth, so re-read the record.
    const finalServer = needsOAuthLogin ? (await getMcpServerById(created.id)) || created : created;

    return NextResponse.json(
      {
        server: {
          ...finalServer,
          runtime: getServerRuntime(created.id),
        },
        ...(needsOAuthLogin ? { needsOAuthLogin: true, authMode: "hub_oauth" } : {}),
        ...(startError ? { startError } : {}),
      },
      { status: 201 }
    );
  } catch (err) {
    const status = /already exists|Invalid|required|Slug|Blocked URL|does not exist/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}
