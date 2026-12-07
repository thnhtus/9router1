import { NextResponse } from "next/server";
import {
  listMcpProfiles,
  createMcpProfile,
} from "@/lib/db/repos/mcpProfilesRepo.js";
import { listMcpServers, normalizeSlug } from "@/lib/db/repos/mcpServersRepo.js";
import { ensureBootstrapped, notifyToolsChanged } from "@/lib/mcp/hubManager.js";
import { resolveProfileServers, aggregateProfileTools } from "@/lib/mcp/toolNaming.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await ensureBootstrapped();
    const [profiles, servers] = await Promise.all([listMcpProfiles(), listMcpServers()]);

    const enriched = profiles.map((profile) => {
      const resolved = resolveProfileServers(profile, servers);
      const { tools } = aggregateProfileTools(
        resolved.map(({ server, profileToolFilter }) => ({
          server,
          profileToolFilter,
          tools: server.cachedTools || [],
        }))
      );
      return {
        ...profile,
        activeServerCount: resolved.length,
        cachedToolCount: tools.length,
      };
    });

    return NextResponse.json({ profiles: enriched });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    await ensureBootstrapped();
    const body = await request.json();
    const slug = body.slug ? String(body.slug).trim().toLowerCase() : normalizeSlug(body.name);
    const created = await createMcpProfile({
      slug,
      name: body.name || slug,
      description: body.description || "",
      serverRules: body.serverRules || [],
      codeMode: body.codeMode,
      scopePolicy: body.scopePolicy,
    });
    notifyToolsChanged([created.slug]);
    return NextResponse.json({ profile: created }, { status: 201 });
  } catch (err) {
    const status = /already exists|Invalid|required|Slug/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}
