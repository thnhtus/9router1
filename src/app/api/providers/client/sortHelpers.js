import { USAGE_APIKEY_PROVIDERS, USAGE_SUPPORTED_PROVIDERS } from "@/shared/constants/providers";
import { resolveQuotaSource, QUOTA_SOURCE } from "open-sse/services/quotaSources.js";

/**
 * Whether a connection can actually query a live account-quota endpoint.
 * Matches /api/usage/[connectionId] eligibility: OAuth connections on
 * usage-supported providers, or API-key connections on usageApikey providers.
 */
export function isUsageEligible(connection) {
  return USAGE_SUPPORTED_PROVIDERS.includes(connection.provider) && (
    connection.authType === "oauth" || USAGE_APIKEY_PROVIDERS.includes(connection.provider)
  );
}

/**
 * Rank connections so providers with a real quota tracker appear first:
 *   0: live account-quota endpoint (and authType is eligible)
 *   1: live rate-limit-header tracking
 *   2: unavailable / fallback-only / ineligible authType
 */
export function getQuotaTrackerRank(connection) {
  if (isUsageEligible(connection)) return 0;
  const source = connection.usageSource ?? resolveQuotaSource(connection.provider).source;
  if (source === QUOTA_SOURCE.RATE_LIMIT_HEADER) return 1;
  return 2;
}

export function sortConnections(connections, sort) {
  const list = [...connections];

  if (sort === "provider") {
    return list.sort((a, b) => {
      const rankDiff = getQuotaTrackerRank(a) - getQuotaTrackerRank(b);
      if (rankDiff !== 0) return rankDiff;
      const idxA = USAGE_SUPPORTED_PROVIDERS.indexOf(a.provider);
      const idxB = USAGE_SUPPORTED_PROVIDERS.indexOf(b.provider);
      const orderA = idxA === -1 ? Number.MAX_SAFE_INTEGER : idxA;
      const orderB = idxB === -1 ? Number.MAX_SAFE_INTEGER : idxB;
      if (orderA !== orderB) return orderA - orderB;
      return (a.provider || "").localeCompare(b.provider || "");
    });
  }

  return list.sort((a, b) => {
    const rankDiff = getQuotaTrackerRank(a) - getQuotaTrackerRank(b);
    if (rankDiff !== 0) return rankDiff;
    const priorityA = a.priority ?? Number.MAX_SAFE_INTEGER;
    const priorityB = b.priority ?? Number.MAX_SAFE_INTEGER;
    if (priorityA !== priorityB) return priorityA - priorityB;
    return (a.provider || "").localeCompare(b.provider || "");
  });
}

function getProviderOptionRank(providerId) {
  const { source } = resolveQuotaSource(providerId);
  if (source === QUOTA_SOURCE.ACCOUNT_QUOTA) return 0;
  if (source === QUOTA_SOURCE.RATE_LIMIT_HEADER) return 1;
  return 2;
}

export function sortProviderOptions(providers) {
  return [...providers].sort((a, b) => {
    const rankDiff = getProviderOptionRank(a) - getProviderOptionRank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.localeCompare(b);
  });
}
