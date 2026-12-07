import { NextResponse } from "next/server";
import { updateSettings } from "@/lib/localDb";
import { getResponseCacheStatsAsync, clearResponseCacheAsync } from "open-sse/services/responseCache.js";
import { applyResponseCacheSettings } from "open-sse/config/responseCacheConfig.js";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    return NextResponse.json(await getResponseCacheStatsAsync(), { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to get response cache stats:", error);
    return NextResponse.json({ error: "Failed to fetch response cache stats" }, { status: 500 });
  }
}

export async function PATCH(request) {
  try {
    const body = await request.json();
    const patch = {};

    for (const [inputKey, settingKey] of [
      ["enabled", "responseCacheEnabled"],
      ["streamEnabled", "responseCacheStreamEnabled"],
      ["singleflightEnabled", "responseCacheSingleflightEnabled"],
      ["l2Enabled", "responseCacheL2Enabled"],
    ]) {
      if (body?.[inputKey] !== undefined) {
        if (typeof body[inputKey] !== "boolean") {
          return NextResponse.json({ error: `${inputKey} must be a boolean` }, { status: 400 });
        }
        patch[settingKey] = body[inputKey];
      }
    }

    for (const [inputKey, settingKey] of [
      ["ttlMs", "responseCacheTtlMs"],
      ["maxEntries", "responseCacheMaxEntries"],
      ["maxBodyBytes", "responseCacheMaxBodyBytes"],
      ["maxDiskBytes", "responseCacheMaxDiskBytes"],
    ]) {
      if (body?.[inputKey] !== undefined) {
        const val = Number(body[inputKey]);
        if (!Number.isFinite(val) || val <= 0) {
          return NextResponse.json({ error: `${inputKey} must be a positive number` }, { status: 400 });
        }
        patch[settingKey] = Math.trunc(val);
      }
    }

    if (body?.ignoreFields !== undefined) {
      if (!Array.isArray(body.ignoreFields)) {
        return NextResponse.json({ error: "ignoreFields must be an array of strings" }, { status: 400 });
      }
      patch.responseCacheIgnoreFields = body.ignoreFields
        .map((s) => String(s || "").trim())
        .filter(Boolean);
    }

    if (Object.keys(patch).length > 0) {
      const updated = await updateSettings(patch);
      applyResponseCacheSettings(updated);
    }

    return NextResponse.json(await getResponseCacheStatsAsync(), { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to update response cache settings:", error);
    return NextResponse.json({ error: "Failed to update response cache settings" }, { status: 500 });
  }
}

export async function DELETE() {
  try {
    await clearResponseCacheAsync();
    return NextResponse.json({ cleared: true, ...(await getResponseCacheStatsAsync()) }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to clear response cache:", error);
    return NextResponse.json({ error: "Failed to clear response cache" }, { status: 500 });
  }
}
