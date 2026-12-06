// Local-only API to inspect and sync 9Router MCP Hub + Direct OAuth MCPs into installed AI harnesses.
// Protected by dashboardGuard LOCAL_ONLY_PATHS + PROTECTED_API_PATHS (/api/mcp-hub/*).

import { NextResponse } from "next/server";
import { inspectAllHarnesses, syncHarnesses } from "@/lib/mcp/harnessSync.js";
import { getMcpProfileBySlug, ensureDefaultMcpProfile } from "@/lib/db/repos/mcpProfilesRepo.js";
import { listMcpServers, resolveServerAuthMode } from "@/lib/db/repos/mcpServersRepo.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveLoopbackBaseUrl(request) {
  const reqUrl = new URL(request.url);
  const port = process.env.PORT || reqUrl.port || "20128";
  return `http://127.0.0.1:${port}`;
}

function toDirectOAuthList(servers, { profile = null, onlyServerIds = null } = {}) {
  const idFilter = Array.isArray(onlyServerIds) && onlyServerIds.length > 0 ? new Set(onlyServerIds) : null;
  let list = (servers || []).filter(
    (s) => s && s.enabled && (s.transport === "http" || s.transport === "sse") && resolveServerAuthMode(s.config) === "direct_oauth" && s.config?.url
  );
  if (idFilter) {
    list = list.filter((s) => idFilter.has(s.id));
  } else if (profile && !profile.isDefault && Array.isArray(profile.serverRules) && profile.serverRules.length > 0) {
    const allowed = new Set(profile.serverRules.filter((r) => r.enabled).map((r) => r.serverId));
    list = list.filter((s) => allowed.has(s.id));
  }
  return list.map((s) => ({
    id: s.id,
    slug: s.slug,
    name: s.name,
    transport: s.transport,
    url: s.config.url,
  }));
}

export async function GET(request) {
  try {
    await ensureDefaultMcpProfile();
    const allServers = await listMcpServers();
    const directOAuthServers = toDirectOAuthList(allServers);
    const harnesses = inspectAllHarnesses({ directOAuthServers });
    return NextResponse.json({
      baseUrl: resolveLoopbackBaseUrl(request),
      directOAuthServers,
      harnesses,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    await ensureDefaultMcpProfile();
    const body = await request.json().catch(() => ({}));
    const action = body?.action === "unsync" ? "unsync" : "sync";
    const includeDirectOAuth = body?.includeDirectOAuth !== false;
    const oauthOnly = Boolean(body?.oauthOnly);
    const profileSlug = typeof body?.profileSlug === "string" && body.profileSlug.trim()
      ? body.profileSlug.trim().toLowerCase()
      : "default";

    let profile = null;
    if (action === "sync" && !oauthOnly) {
      profile = await getMcpProfileBySlug(profileSlug);
      if (!profile) {
        return NextResponse.json({ error: `Unknown MCP profile: ${profileSlug}` }, { status: 400 });
      }
    }

    const harnessIds = Array.isArray(body?.harnessIds)
      ? body.harnessIds.filter((id) => typeof id === "string" && id.trim())
      : null;

    const allServers = await listMcpServers();
    const directOAuthServers = toDirectOAuthList(allServers, {
      profile,
      onlyServerIds: body?.directOAuthServerIds,
    });
    const allEnabledOAuth = toDirectOAuthList(allServers);

    const baseUrl = resolveLoopbackBaseUrl(request);
    const out = syncHarnesses({
      harnessIds,
      profileSlug,
      baseUrl,
      action,
      directOAuthServers,
      includeDirectOAuth,
      oauthOnly,
    });

    // Re-inspect against all enabled OAuth servers so UI counts stay consistent
    const harnesses = inspectAllHarnesses({ directOAuthServers: allEnabledOAuth });

    return NextResponse.json({
      baseUrl,
      directOAuthServers: allEnabledOAuth,
      ...out,
      harnesses,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
