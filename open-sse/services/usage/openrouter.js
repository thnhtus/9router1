/**
 * OpenRouter usage — GET https://openrouter.ai/api/v1/key
 * Auth: Bearer <apiKey>
 * Docs: https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key
 *
 * Response data: { limit, limit_remaining, limit_reset, usage, usage_daily,
 *   usage_weekly, usage_monthly, is_free_tier, ... }
 * limit=null means unlimited. limit_reset is e.g. "daily" | "weekly" | "monthly" | null.
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { toFiniteNumber, U } from "./shared.js";

const KEY_URL = U("openrouter")?.url || "https://openrouter.ai/api/v1/key";

function nextReset(resetWindow) {
  if (typeof resetWindow !== "string") return null;
  const w = resetWindow.toLowerCase();
  const now = new Date();
  if (w === "daily") {
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    return next.toISOString();
  }
  if (w === "weekly") {
    // OpenRouter resets weekly on Monday 00:00 UTC
    const day = now.getUTCDay(); // 0 Sun
    const daysUntilMonday = (8 - day) % 7 || 7;
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + daysUntilMonday));
    return next.toISOString();
  }
  if (w === "monthly") {
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return next.toISOString();
  }
  return null;
}

function buildLimitQuota(data) {
  const limit = data.limit;
  const remaining = toFiniteNumber(data.limit_remaining, null);
  const used = toFiniteNumber(data.usage, 0);
  const resetAt = nextReset(data.limit_reset);

  if (limit === null || limit === undefined) {
    // Unlimited key: show all-time usage as a credit-style number
    return {
      "Usage (all time)": {
        used,
        total: used,
        remainingPercentage: 100,
        resetAt: null,
        unlimited: true,
        isCreditUsage: true,
      },
    };
  }

  const total = toFiniteNumber(limit, 0);
  const rem = remaining !== null ? remaining : Math.max(0, total - used);
  const usedInWindow = Math.max(0, total - rem);
  return {
    Limit: {
      used: usedInWindow,
      total,
      remainingPercentage: total > 0 ? (rem / total) * 100 : 0,
      resetAt,
      unlimited: false,
    },
  };
}

function addPeriodQuotas(quotas, data) {
  const periods = [
    ["Daily usage", data.usage_daily, "daily"],
    ["Weekly usage", data.usage_weekly, "weekly"],
    ["Monthly usage", data.usage_monthly, "monthly"],
  ];
  for (const [name, value, window] of periods) {
    if (value === null || value === undefined) continue;
    const used = toFiniteNumber(value, 0);
    quotas[name] = {
      used,
      total: used,
      remainingPercentage: 100,
      resetAt: nextReset(window),
      unlimited: true,
      isCreditUsage: true,
    };
  }
}

/**
 * @param {string|null|undefined} apiKey
 * @param {object|null} proxyOptions
 */
export async function getOpenRouterUsage(apiKey = null, proxyOptions = null) {
  if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
    return { message: "OpenRouter API key not available. Add a key to view usage." };
  }

  try {
    const response = await proxyAwareFetch(
      KEY_URL,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      },
      proxyOptions,
    );

    if (response.status === 401 || response.status === 403) {
      return { plan: "OpenRouter", message: "OpenRouter authentication failed. Check the API key." };
    }
    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      return {
        plan: "OpenRouter",
        message: `OpenRouter key API error (${response.status})${errText ? `: ${errText.slice(0, 120)}` : ""}`,
      };
    }

    const body = await response.json().catch(() => null);
    const data = body?.data;
    if (!data || typeof data !== "object") {
      return { message: "OpenRouter key response was not in the expected format." };
    }

    const quotas = buildLimitQuota(data);
    addPeriodQuotas(quotas, data);

    const plan = data.is_free_tier ? "OpenRouter (Free tier)" : "OpenRouter";
    return { plan, quotas };
  } catch (error) {
    return { message: `OpenRouter error: ${error.message}` };
  }
}
