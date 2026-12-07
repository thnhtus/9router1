import { NextResponse } from "next/server";
import { updateSettings } from "@/lib/localDb";
import { getResponseCacheStats, clearResponseCache } from "open-sse/services/responseCache.js";
import { applyResponseCacheSettings } from "open-sse/config/responseCacheConfig.js";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    return NextResponse.json(getResponseCacheStats(), { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to get response cache stats:", error);
    return NextResponse.json({ error: "Failed to fetch response cache stats" }, { status: 500 });
  }
}

export async function PATCH(request) {
  try {
    const body = await request.json();
    const patch = {};

    if (body?.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") {
        return NextResponse.json({ error: "enabled must be a boolean" }, { status: 400 });
      }
      patch.responseCacheEnabled = body.enabled;
    }

    for (const [inputKey, settingKey] of [
      ["ttlMs", "responseCacheTtlMs"],
      ["maxEntries", "responseCacheMaxEntries"],
      ["maxBodyBytes", "responseCacheMaxBodyBytes"],
    ]) {
      if (body?.[inputKey] !== undefined) {
        const val = Number(body[inputKey]);
        if (!Number.isFinite(val) || val <= 0) {
          return NextResponse.json({ error: `${inputKey} must be a positive number` }, { status: 400 });
        }
        patch[settingKey] = Math.trunc(val);
      }
    }

    if (Object.keys(patch).length > 0) {
      const updated = await updateSettings(patch);
      applyResponseCacheSettings(updated);
    }

    return NextResponse.json(getResponseCacheStats(), { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to update response cache settings:", error);
    return NextResponse.json({ error: "Failed to update response cache settings" }, { status: 500 });
  }
}

export async function DELETE() {
  try {
    clearResponseCache();
    return NextResponse.json({ cleared: true, ...getResponseCacheStats() }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to clear response cache:", error);
    return NextResponse.json({ error: "Failed to clear response cache" }, { status: 500 });
  }
}
