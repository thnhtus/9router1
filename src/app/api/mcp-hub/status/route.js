import { NextResponse } from "next/server";
import { getHubStatus } from "@/lib/mcp/hubManager.js";
import { listBuiltinAdapters } from "@/lib/mcp/builtinAdapters.js";
import { mcpCallsByServer } from "@/lib/db/repos/mcpCallRepo.js";
import { listMcpProfiles } from "@/lib/db/repos/mcpProfilesRepo.js";
import { codeModeStatusCounts, countCodeModeRuns } from "@/lib/db/repos/codeModeRunsRepo.js";
import { sandboxAvailability } from "@/lib/mcp/codeMode/sandbox.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [status, calls24h, profiles, runs24h, byStatus, sandboxes] = await Promise.all([
      getHubStatus(),
      mcpCallsByServer(24).catch(() => ({})),
      listMcpProfiles().catch(() => []),
      countCodeModeRuns({ sinceHours: 24 }).catch(() => 0),
      codeModeStatusCounts({ sinceHours: 24 }).catch(() => ({})),
      sandboxAvailability().catch(() => ({})),
    ]);
    return NextResponse.json({
      ...status,
      calls24h,
      builtinAdapters: listBuiltinAdapters(),
      codeMode: {
        enabledProfiles: profiles.filter((p) => p.codeMode?.enabled).length,
        totalProfiles: profiles.length,
        runs24h,
        byStatus,
        sandboxes,
      },
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
