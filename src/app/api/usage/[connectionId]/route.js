// Ensure proxyFetch is loaded to patch globalThis.fetch
import "open-sse/index.js";

import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { isUnrecoverableRefreshError } from "open-sse/services/tokenRefresh.js";
import { getExecutor } from "open-sse/executors/index.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { USAGE_APIKEY_PROVIDERS } from "@/shared/constants/providers";
import { resolveQuotaSource, resolveUnsupportedReason, QUOTA_SOURCE } from "open-sse/services/quotaSources.js";
import { normalizeUsage, makeQuotaEnvelope, ERROR_CODE } from "open-sse/services/quota/normalize.js";
import { composeFallback, readingEnvelope } from "open-sse/services/quota/fallback.js";
import { collectFallbackReadings, badgeReading } from "@/sse/services/connectionQuotaStatus";

/**
 * Attach the fallback block and, when the live read produced nothing usable, promote
 * the most restrictive fallback lane to the response body (specs/008 FR-030/FR-031).
 *
 * @param {object} connection
 * @param {object} envelope normalizeUsage() output
 * @returns {Promise<object>}
 */
async function withFallback(connection, envelope) {
  let readings = [];
  try {
    readings = await collectFallbackReadings(connection);
  } catch {
    readings = [];
  }
  const fallback = composeFallback(readings);

  // The live read keeps the envelope whenever it produced numbers or an explicit
  // failure (auth/network) — only a "no data" answer is upgraded.
  const liveHasNumbers = envelope?.supported === true && Object.keys(envelope.quotas || {}).length > 0;
  const liveIsRealFailure = Boolean(envelope?.errorCode) && envelope.supported === true;
  if (liveHasNumbers || liveIsRealFailure || !fallback) {
    return fallback ? { ...envelope, fallback } : envelope;
  }

  const badge = badgeReading(readings);
  const promoted = readingEnvelope(badge, { provider: connection.provider });
  if (!promoted) return fallback ? { ...envelope, fallback } : envelope;
  return { ...promoted, fallback };
}

/**
 * Build the response for a connection whose provider has no readable quota
 * source. Still HTTP 200 — an answer, not a failure.
 * @param {object} connection
 */
function unavailableResponse(connection) {
  const { source } = resolveQuotaSource(connection.provider);
  // A header-bearing provider is a real source; before the first request there is
  // simply nothing observed yet. Saying "unavailable" there is wrong (FR-023).
  if (source === QUOTA_SOURCE.RATE_LIMIT_HEADER) {
    return normalizeUsage(null, {
      provider: connection.provider,
      source: QUOTA_SOURCE.UNAVAILABLE,
      reason: "no_request_seen_yet",
      errorCode: ERROR_CODE.UNSUPPORTED,
      message: "No request observed yet — quota for this provider is read from upstream rate-limit headers.",
    });
  }
  return makeQuotaEnvelope(connection.provider, {
    source: QUOTA_SOURCE.UNAVAILABLE,
    reason: resolveUnsupportedReason(connection.provider),
    message: describeUnavailableReason(connection.provider),
  });
}

/** Operator-facing explanation for an `unavailable` provider (FR-030/FR-034). */
function describeUnavailableReason(providerId) {
  const reason = resolveUnsupportedReason(providerId);
  if (reason === "web_only") {
    return "Quota for this provider lives only in its web dashboard — no API read is available.";
  }
  if (reason === "admin_key_required") {
    return "This provider's usage endpoint needs an admin/organization key, not the stored credential.";
  }
  return "Quota is not available for this provider.";
}

/**
 * Answer for a connection with no live quota read: the registered source's reason,
 * then upgraded by whatever fallback lane has data (specs/008 US1..US3).
 * @param {object} connection
 */
async function unavailableWithFallback(connection) {
  return withFallback(connection, unavailableResponse(connection));
}

// Detect auth-expired messages returned by usage providers instead of throwing
const AUTH_EXPIRED_PATTERNS = ["expired", "authentication", "unauthorized", "401", "re-authorize"];
function isAuthExpiredMessage(usage) {
  if (!usage?.message) return false;
  const msg = usage.message.toLowerCase();
  return AUTH_EXPIRED_PATTERNS.some((p) => msg.includes(p));
}

/**
 * Refresh credentials using executor and update database
 * @param {boolean} force - Skip needsRefresh check and always attempt refresh
 * @returns Promise<{ connection, refreshed: boolean }>
 */
export async function refreshAndUpdateCredentials(connection, force = false, proxyOptions = null) {
  // Re-read latest tokens: OpenAI rotates the refresh token on every refresh, and
  // refreshing with a stale snapshot (reuse) revokes the whole session → account logout.
  const latest = connection.id ? await getProviderConnectionById(connection.id) : null;
  if (latest) connection = latest;

  const executor = getExecutor(connection.provider);

  // Build credentials object from connection
  const credentials = {
    accessToken: connection.accessToken,
    refreshToken: connection.refreshToken,
    idToken: connection.idToken,
    expiresAt: connection.expiresAt || connection.tokenExpiresAt,
    lastRefreshAt: connection.lastRefreshAt,
    connectionId: connection.id,
    providerSpecificData: connection.providerSpecificData,
    // For GitHub
    copilotToken: connection.providerSpecificData?.copilotToken,
    copilotTokenExpiresAt: connection.providerSpecificData?.copilotTokenExpiresAt,
  };

  // Check if refresh is needed (skip when force=true)
  const needsRefresh = force || executor.needsRefresh(credentials);

  if (!needsRefresh) {
    return { connection, refreshed: false };
  }

  // Use executor's refreshCredentials method (with optional proxy)
  const refreshResult = await executor.refreshCredentials(credentials, console, proxyOptions);

  // Refresh token reused/invalidated — token family is revoked; do not continue with the dead token.
  if (refreshResult && isUnrecoverableRefreshError(refreshResult)) {
    throw new Error("Refresh token invalid or reused. Please re-authorize the connection.");
  }

  if (!refreshResult) {
    // Refresh failed but we still have an accessToken — try with existing token
    if (connection.accessToken) {
      return { connection, refreshed: false };
    }
    throw new Error("Failed to refresh credentials. Please re-authorize the connection.");
  }

  // Build update object
  const now = new Date().toISOString();
  const updateData = {
    updatedAt: now,
  };

  // Update accessToken if present
  if (refreshResult.accessToken) {
    updateData.accessToken = refreshResult.accessToken;
  }

  // Update refreshToken if present
  if (refreshResult.refreshToken) {
    updateData.refreshToken = refreshResult.refreshToken;
  }

  if (refreshResult.idToken) {
    updateData.idToken = refreshResult.idToken;
  }

  if (refreshResult.lastRefreshAt) {
    updateData.lastRefreshAt = refreshResult.lastRefreshAt;
  }

  // Update token expiry
  if (refreshResult.expiresIn) {
    updateData.expiresAt = new Date(Date.now() + refreshResult.expiresIn * 1000).toISOString();
    updateData.expiresIn = refreshResult.expiresIn;
  } else if (refreshResult.expiresAt) {
    updateData.expiresAt = refreshResult.expiresAt;
  }

  // Handle provider-specific data (copilotToken for GitHub, etc.)
  const providerSpecificUpdates = {
    ...(refreshResult.providerSpecificData || {}),
    ...(refreshResult.copilotToken ? { copilotToken: refreshResult.copilotToken } : {}),
    ...(refreshResult.copilotTokenExpiresAt ? { copilotTokenExpiresAt: refreshResult.copilotTokenExpiresAt } : {}),
  };
  if (Object.keys(providerSpecificUpdates).length > 0) {
    updateData.providerSpecificData = {
      ...(connection.providerSpecificData || {}),
      ...providerSpecificUpdates,
    };
  }

  // Update database
  await updateProviderConnection(connection.id, updateData);

  // Return updated connection
  const updatedConnection = {
    ...connection,
    ...updateData,
    providerSpecificData: updateData.providerSpecificData || connection.providerSpecificData,
  };

  return {
    connection: updatedConnection,
    refreshed: true,
  };
}

/**
 * GET /api/usage/[connectionId] - Get usage data for a specific connection
 */
export async function GET(request, { params }) {
  let connection;
  try {
    const { connectionId } = await params;
    const force = new URL(request.url).searchParams.get("force") === "1";


    // Get connection from database
    connection = await getProviderConnectionById(connectionId);
    if (!connection) {
      return Response.json({ error: "Connection not found" }, { status: 404 });
    }

    // Allow OAuth connections, plus whitelisted apikey providers (glm/minimax/kiro/...)
    // Kiro's headless api-key flow persists authType "api_key" (underscore) while
    // generic apikey providers persist "apikey" — accept both spellings here.
    const isOAuth = connection.authType === "oauth";
    const isApikeyAuth =
      connection.authType === "apikey" || connection.authType === "api_key";
    const isApikeyEligible =
      isApikeyAuth && USAGE_APIKEY_PROVIDERS.includes(connection.provider);

    if (!isOAuth && !isApikeyEligible) {
      // Not eligible for a live read, but the answer is still a well-formed
      // envelope so every active provider reports a status instead of a bare
      // message (spec FR-009). Fallback lanes (wall/header/budget) fill it in.
      return Response.json(await unavailableWithFallback(connection));
    }

    // Resolve connection proxy config; force strictProxy=false so quota/refresh fall back to direct on failure
    const proxyConfig = await resolveConnectionProxyConfig(connection.providerSpecificData);
    const proxyOptions = {
      connectionProxyEnabled: proxyConfig.connectionProxyEnabled === true,
      connectionProxyUrl: proxyConfig.connectionProxyUrl || "",
      connectionNoProxy: proxyConfig.connectionNoProxy || "",
      vercelRelayUrl: proxyConfig.vercelRelayUrl || "",
      strictProxy: false,
    };

    // Refresh credentials only for OAuth connections (apikey has no token refresh)
    if (isOAuth) {
      try {
        const result = await refreshAndUpdateCredentials(connection, false, proxyOptions);
        connection = result.connection;
      } catch (refreshError) {
        console.error("[Usage API] Credential refresh failed:", refreshError);
        return Response.json({
          error: `Credential refresh failed: ${refreshError.message}`
        }, { status: 401 });
      }
    }

    // Fetch usage from provider API
    let usage = await getUsageForProvider(connection, proxyOptions, { force });
    // If provider returned an auth-expired message instead of throwing,
    // force-refresh token and retry once (OAuth only)
    if (isOAuth && isAuthExpiredMessage(usage) && connection.refreshToken) {
      try {
        const retryResult = await refreshAndUpdateCredentials(connection, true, proxyOptions);
        connection = retryResult.connection;
        usage = await getUsageForProvider(connection, proxyOptions, { force });
      } catch (retryError) {
        console.warn(`[Usage] ${connection.provider}: force refresh failed: ${retryError.message}`);
      }
    }

    const liveEnvelope = normalizeUsage(usage, { provider: connection.provider, source: QUOTA_SOURCE.ACCOUNT_QUOTA });
    return Response.json(await withFallback(connection, liveEnvelope));
  } catch (error) {
    const provider = connection?.provider ?? "unknown";
    console.warn(`[Usage] ${provider}: ${error.message}`);
    const failed = normalizeUsage(
      { message: error.message },
      { provider, source: QUOTA_SOURCE.ACCOUNT_QUOTA, errorCode: ERROR_CODE.NETWORK },
    );
    const body = connection ? await withFallback(connection, failed) : failed;
    return Response.json(body, { status: 500 });
  }
}
