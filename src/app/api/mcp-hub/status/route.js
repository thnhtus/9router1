import { NextResponse } from "next/server";
import { getHubStatus } from "@/lib/mcp/hubManager.js";
import { listBuiltinAdapters } from "@/lib/mcp/builtinAdapters.js";
import { mcpCallsByServer } from "@/lib/db/repos/mcpCallRepo.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [status, calls24h] = await Promise.all([
      getHubStatus(),
      mcpCallsByServer(24).catch(() => ({})),
    ]);
    return NextResponse.json({
      ...status,
      calls24h,
      builtinAdapters: listBuiltinAdapters(),
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
