import { NextResponse } from "next/server";
import { updateSettings } from "@/lib/localDb";
import { getResponseCacheStatsAsync, clearResponseCacheAsync } from "open-sse/services/responseCache.js";
import { applyResponseCacheSettings } from "open-sse/config/responseCacheConfig.js";
import { applyActiveResponseCacheStore } from "@/lib/cache/selectResponseCacheStore.js";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };
const VALID_PERIODS = new Set(["today", "24h", "7d", "30d", "60d", "all"]);
const VALID_SCOPES = new Set(["per-identity", "per-model", "cross-provider", "global"]);
const VALID_BACKENDS = new Set(["sqlite", "redis"]);

function parsePeriod(request) {
  try {
    const { searchParams } = new URL(request.url);
    const p = searchParams.get("period") || "all";
    return VALID_PERIODS.has(p) ? p : "all";
  } catch {
    return "all";
  }
}

export async function GET(request) {
  try {
    const period = parsePeriod(request);
    return NextResponse.json(await getResponseCacheStatsAsync({ period }), { headers: NO_STORE_HEADERS });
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
      ["compressL2", "responseCacheCompressL2"],
      ["allowToolRequests", "responseCacheToolsEnabled"],
      ["autoPromptCache", "responseCacheAutoPromptCache"],
      ["semanticEnabled", "responseCacheSemanticEnabled"],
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

    if (body?.cacheScope !== undefined) {
      const scope = String(body.cacheScope).trim().toLowerCase();
      if (!VALID_SCOPES.has(scope)) {
        return NextResponse.json({ error: "cacheScope must be 'per-identity', 'per-model', 'cross-provider', or 'global'" }, { status: 400 });
      }
      patch.responseCacheScope = scope;
    }

    if (body?.semanticThreshold !== undefined) {
      const th = Number(body.semanticThreshold);
      if (!Number.isFinite(th) || th < 0.5 || th > 0.99) {
        return NextResponse.json({ error: "semanticThreshold must be between 0.5 and 0.99" }, { status: 400 });
      }
      patch.responseCacheSemanticThreshold = th;
    }

    if (body?.l2Backend !== undefined) {
      const b = String(body.l2Backend).trim().toLowerCase();
      if (!VALID_BACKENDS.has(b)) {
        return NextResponse.json({ error: "l2Backend must be 'sqlite' or 'redis'" }, { status: 400 });
      }
      patch.responseCacheL2Backend = b;
    }

    if (body?.promptCacheProviderOverrides !== undefined) {
      const v = body.promptCacheProviderOverrides;
      if (!v || typeof v !== "object" || Array.isArray(v)) {
        return NextResponse.json({ error: "promptCacheProviderOverrides must be an object of providerId → boolean" }, { status: 400 });
      }
      for (const [providerId, val] of Object.entries(v)) {
        if (typeof val !== "boolean") {
          return NextResponse.json({ error: `promptCacheProviderOverrides.${providerId} must be true or false` }, { status: 400 });
        }
      }
      patch.responseCachePromptCacheOverrides = v;
    }

    if (body?.redisUrl !== undefined) {
      patch.responseCacheRedisUrl = String(body.redisUrl || "").trim();
    }

    if (body?.maskPatterns !== undefined) {
      if (!Array.isArray(body.maskPatterns)) {
        return NextResponse.json({ error: "maskPatterns must be an array of strings" }, { status: 400 });
      }
      patch.responseCacheMaskPatterns = body.maskPatterns
        .map((s) => String(s || "").trim())
        .filter(Boolean);
    }

    if (body?.routeRules !== undefined) {
      if (!Array.isArray(body.routeRules)) {
        return NextResponse.json({ error: "routeRules must be an array" }, { status: 400 });
      }
      patch.responseCacheRouteRules = body.routeRules;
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
      if (patch.responseCacheL2Backend !== undefined || patch.responseCacheRedisUrl !== undefined) {
        applyActiveResponseCacheStore();
      }
    }

    const period = parsePeriod(request);
    return NextResponse.json(await getResponseCacheStatsAsync({ period }), { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to update response cache settings:", error);
    return NextResponse.json({ error: "Failed to update response cache settings" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    await clearResponseCacheAsync();
    const period = parsePeriod(request);
    return NextResponse.json({ cleared: true, ...(await getResponseCacheStatsAsync({ period })) }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to clear response cache:", error);
    return NextResponse.json({ error: "Failed to clear response cache" }, { status: 500 });
  }
}
