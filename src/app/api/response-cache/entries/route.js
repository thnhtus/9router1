import { NextResponse } from "next/server";
import {
  listResponseCacheEntriesAsync,
  invalidateResponseCacheAsync,
  getResponseCacheStatsAsync,
} from "open-sse/services/responseCache.js";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const q = searchParams.get("q") || "";
    const provider = searchParams.get("provider") || "";
    const model = searchParams.get("model") || "";
    const layer = searchParams.get("layer") || "all";
    const limit = Number(searchParams.get("limit") || 50);
    const offset = Number(searchParams.get("offset") || 0);

    const data = await listResponseCacheEntriesAsync({ q, provider, model, layer, limit, offset });
    return NextResponse.json(data, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to list response cache entries:", error);
    return NextResponse.json({ error: "Failed to list response cache entries" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    let body = {};
    try {
      body = await request.json();
    } catch { /* query-only DELETE is valid */ }

    const key = (body?.key || searchParams.get("key") || "").trim() || undefined;
    const provider = (body?.provider || searchParams.get("provider") || "").trim() || undefined;
    const model = (body?.model || searchParams.get("model") || "").trim() || undefined;
    const period = searchParams.get("period") || "all";

    if (!key && !provider && !model) {
      return NextResponse.json(
        { error: "Provide at least one filter: key, provider, or model" },
        { status: 400 }
      );
    }

    const { deleted } = await invalidateResponseCacheAsync({ key, provider, model });
    const stats = await getResponseCacheStatsAsync({ period });
    return NextResponse.json({ deleted, ...stats }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to invalidate response cache entries:", error);
    return NextResponse.json({ error: "Failed to invalidate response cache entries" }, { status: 500 });
  }
}
