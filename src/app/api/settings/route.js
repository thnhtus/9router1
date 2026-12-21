import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import { applyOutboundProxyEnv } from "@/lib/network/outboundProxy";
import { applyResponseCacheSettings } from "open-sse/config/responseCacheConfig.js";
import { resetComboRotation } from "open-sse/services/combo.js";
import { validatePatterns } from "@/lib/agentRunner/scopeMatcher.js";
import bcrypt from "bcryptjs";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const SETTINGS_RESPONSE_HEADERS = {
  "Cache-Control": "no-store"
};

// Secrets must never be mass-assigned from request body (CWE-915)
const PROTECTED_SETTING_KEYS = ["password", "mitmSudoEncrypted"];

export async function GET() {
  try {
    const settings = await getSettings();
    const { password, oidcClientSecret, ...safeSettings } = settings;
    safeSettings.oidcConfigured = !!(safeSettings.oidcIssuerUrl && safeSettings.oidcClientId && oidcClientSecret);
    
    const enableRequestLogs = process.env.ENABLE_REQUEST_LOGS === "true";
    const enableTranslator = process.env.ENABLE_TRANSLATOR === "true";
    
    return NextResponse.json({ 
      ...safeSettings, 
      enableRequestLogs,
      enableTranslator,
      hasPassword: !!password
    }, { headers: SETTINGS_RESPONSE_HEADERS });
  } catch (error) {
    console.log("Error getting settings:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function PATCH(request) {
  try {
    const body = await request.json();

    // Strip protected secrets before any internal handling sets them
    for (const key of PROTECTED_SETTING_KEYS) delete body[key];

    // If updating password, hash it
    if (body.newPassword) {
      const settings = await getSettings();
      const currentHash = settings.password;

      // Verify current password if it exists
      if (currentHash) {
        if (!body.currentPassword) {
          return NextResponse.json({ error: "Current password required" }, { status: 400 });
        }
        const isValid = await bcrypt.compare(body.currentPassword, currentHash);
        if (!isValid) {
          return NextResponse.json({ error: "Invalid current password" }, { status: 401 });
        }
      } else {
        // First time setting password, no current password needed
        // Allow empty currentPassword or default "123456"
        if (body.currentPassword && body.currentPassword !== "123456") {
           return NextResponse.json({ error: "Invalid current password" }, { status: 401 });
        }
      }

      const salt = await bcrypt.genSalt(10);
      body.password = await bcrypt.hash(body.newPassword, salt);
      delete body.newPassword;
      delete body.currentPassword;
    }

    if (Object.prototype.hasOwnProperty.call(body, "oidcClientSecret")) {
      if (!body.oidcClientSecret || !String(body.oidcClientSecret).trim()) {
        delete body.oidcClientSecret;
      }
    }

    if (Object.prototype.hasOwnProperty.call(body, "delegationMonitor")) {
      const dm = body.delegationMonitor;
      if (!dm || typeof dm !== "object" || Array.isArray(dm)) {
        return NextResponse.json({ error: "Invalid delegationMonitor: must be an object" }, { status: 400 });
      }
      if (dm.loopThreshold !== undefined) {
        const lt = Number(dm.loopThreshold);
        if (!Number.isInteger(lt) || lt < 2 || lt > 20) {
          return NextResponse.json({ error: "delegationMonitor.loopThreshold must be an integer between 2 and 20" }, { status: 400 });
        }
      }
      if (dm.maxDistinctFiles !== undefined) {
        const mf = Number(dm.maxDistinctFiles);
        if (!Number.isInteger(mf) || mf < 2 || mf > 200) {
          return NextResponse.json({ error: "delegationMonitor.maxDistinctFiles must be an integer between 2 and 200" }, { status: 400 });
        }
      }
      if (dm.retentionDays !== undefined) {
        const rd = Number(dm.retentionDays);
        if (!Number.isInteger(rd) || rd < 1 || rd > 90) {
          return NextResponse.json({ error: "delegationMonitor.retentionDays must be an integer between 1 and 90" }, { status: 400 });
        }
      }
      if (dm.sensitivePathPatterns !== undefined) {
        const patRes = validatePatterns(dm.sensitivePathPatterns);
        if (!patRes.ok) {
          return NextResponse.json({ error: `Invalid delegationMonitor.sensitivePathPatterns: ${patRes.error}` }, { status: 400 });
        }
        dm.sensitivePathPatterns = patRes.patterns;
      }
      if (dm.loopBreakerNudge !== undefined && typeof dm.loopBreakerNudge !== "boolean") {
        return NextResponse.json({ error: "delegationMonitor.loopBreakerNudge must be a boolean" }, { status: 400 });
      }
      if (dm.autoEscalateOnLoop !== undefined && typeof dm.autoEscalateOnLoop !== "boolean") {
        return NextResponse.json({ error: "delegationMonitor.autoEscalateOnLoop must be a boolean" }, { status: 400 });
      }
      if (dm.escalationModel !== undefined) {
        if (typeof dm.escalationModel !== "string") {
          return NextResponse.json({ error: "delegationMonitor.escalationModel must be a string" }, { status: 400 });
        }
        const trimmedModel = dm.escalationModel.trim();
        if (trimmedModel.length > 200) {
          return NextResponse.json({ error: "delegationMonitor.escalationModel must be at most 200 characters" }, { status: 400 });
        }
        dm.escalationModel = trimmedModel;
      }
    }

    if (Object.prototype.hasOwnProperty.call(body, "modelGrouping")) {
      const mg = body.modelGrouping;
      if (!mg || typeof mg !== "object" || Array.isArray(mg)) {
        return NextResponse.json({ error: "Invalid modelGrouping: must be an object" }, { status: 400 });
      }
      if (mg.enabled !== undefined && typeof mg.enabled !== "boolean") {
        return NextResponse.json({ error: "modelGrouping.enabled must be a boolean" }, { status: 400 });
      }
      if (mg.fallbackStrategy !== undefined && !["same-group-then-similar", "any-available"].includes(mg.fallbackStrategy)) {
        return NextResponse.json({ error: "modelGrouping.fallbackStrategy must be same-group-then-similar or any-available" }, { status: 400 });
      }
      if (mg.contextBuckets !== undefined) {
        if (!Array.isArray(mg.contextBuckets) || mg.contextBuckets.length < 1 || mg.contextBuckets.length > 5 ||
            !mg.contextBuckets.every((v) => Number.isInteger(v) && v > 0)) {
          return NextResponse.json({ error: "modelGrouping.contextBuckets must be an array of 1-5 positive integers" }, { status: 400 });
        }
      }
      if (mg.capabilityWeights !== undefined) {
        const cw = mg.capabilityWeights;
        if (!cw || typeof cw !== "object" || Array.isArray(cw) ||
            !["vision", "reasoning", "tools", "search"].every((k) => cw[k] === undefined || (typeof cw[k] === "number" && Number.isFinite(cw[k]) && cw[k] >= 0 && cw[k] <= 100))) {
          return NextResponse.json({ error: "modelGrouping.capabilityWeights must map vision/reasoning/tools/search to numbers 0-100" }, { status: 400 });
        }
      }
      if (mg.maxGroupsPerCombo !== undefined && !(Number.isInteger(mg.maxGroupsPerCombo) && mg.maxGroupsPerCombo >= 1 && mg.maxGroupsPerCombo <= 50)) {
        return NextResponse.json({ error: "modelGrouping.maxGroupsPerCombo must be an integer between 1 and 50" }, { status: 400 });
      }
    }

    const settings = await updateSettings(body);

    // Apply outbound proxy settings immediately (no restart required)
    if (
      Object.prototype.hasOwnProperty.call(body, "outboundProxyEnabled") ||
      Object.prototype.hasOwnProperty.call(body, "outboundProxyUrl") ||
      Object.prototype.hasOwnProperty.call(body, "outboundNoProxy")
    ) {
      applyOutboundProxyEnv(settings);
    }

    if (
      Object.prototype.hasOwnProperty.call(body, "responseCacheEnabled") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheTtlMs") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheMaxEntries") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheMaxBodyBytes") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheStreamEnabled") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheSingleflightEnabled") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheL2Enabled") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheMaxDiskBytes") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheIgnoreFields") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheScope") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheCompressL2") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheToolsEnabled") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheAutoPromptCache") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheMaskPatterns") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheRouteRules") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheSemanticEnabled") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheSemanticThreshold") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheL2Backend") ||
      Object.prototype.hasOwnProperty.call(body, "responseCacheRedisUrl")
    ) {
      applyResponseCacheSettings(settings);
    }

    // Invalidate combo rotation state when strategy settings change
    if (
      Object.prototype.hasOwnProperty.call(body, "comboStrategy") ||
      Object.prototype.hasOwnProperty.call(body, "comboStickyRoundRobinLimit") ||
      Object.prototype.hasOwnProperty.call(body, "comboStrategies")
    ) {
      resetComboRotation();
    }

    if (
      Object.prototype.hasOwnProperty.call(body, "claudeAutoPing") ||
      Object.prototype.hasOwnProperty.call(body, "codexAutoPing")
    ) {
      // Keep the scheduler absent when no account opted in; load its provider graph only on demand.
      import("@/shared/services/quotaAutoPing")
        .then(({ configureQuotaAutoPing }) => {
          configureQuotaAutoPing(settings);
        })
        .catch((error) => console.warn("[AutoPing] settings update failed:", error.message));
    }

    const { password, oidcClientSecret, ...safeSettings } = settings;
    safeSettings.oidcConfigured = !!(safeSettings.oidcIssuerUrl && safeSettings.oidcClientId && oidcClientSecret);
    return NextResponse.json(safeSettings, { headers: SETTINGS_RESPONSE_HEADERS });
  } catch (error) {
    console.log("Error updating settings:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
