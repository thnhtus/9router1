import { NextResponse } from "next/server";
import { makeKv } from "@/lib/db/helpers/kvStore.js";

export const dynamic = "force-dynamic";

const kv = makeKv("cliEndpointPresets");
const KEY = "customPresets";

/**
 * GET /api/cli-tools/presets
 * Returns saved endpoint presets. Also used as the "is there anything in DB?" probe by the client.
 */
export async function GET() {
  try {
    const presets = (await kv.get(KEY, [])) || [];
    return NextResponse.json({ presets: Array.isArray(presets) ? presets : [], migrated: true });
  } catch (error) {
    console.error("Error fetching cli endpoint presets:", error);
    return NextResponse.json({ error: "Failed to fetch presets" }, { status: 500 });
  }
}

/**
 * PUT /api/cli-tools/presets
 * Body: { presets: [...] }  — replaces the stored presets (sync write from client)
 */
export async function PUT(request) {
  try {
    const body = await request.json();
    const presets = Array.isArray(body?.presets) ? body.presets : null;
    if (!presets) return NextResponse.json({ error: "presets array required" }, { status: 400 });
    await kv.set(KEY, presets);
    return NextResponse.json({ presets, ok: true });
  } catch (error) {
    console.error("Error saving cli endpoint presets:", error);
    return NextResponse.json({ error: "Failed to save presets" }, { status: 500 });
  }
}
