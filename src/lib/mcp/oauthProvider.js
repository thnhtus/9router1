// Built-in MCP Hub OAuth 2.1 client provider using @modelcontextprotocol/sdk.
// Supports interactive popup authorization (DCR + PKCE S256 or manual client)
// and background silent refresh with single-flight locking & fail-open needs_auth.

import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import {
  clearOAuthTokens,
  consumeOAuthState,
  createOAuthState,
  extractOAuthSecretValues,
  getOAuthRecord,
  saveOAuthCredentials,
  updateOAuthStatus,
} from "@/lib/db/repos/mcpOAuthRepo.js";
import { getMcpServerById } from "@/lib/db/repos/mcpServersRepo.js";
import { createSsrfCheckedFetch } from "./upstreamClient.js";

export class McpOAuthRequiredError extends Error {
  constructor(serverId, serverSlug, message) {
    super(
      message ||
        `OAuth authentication required for "${serverSlug || serverId}". Reconnect OAuth in Dashboard → MCP Hub.`
    );
    this.name = "McpOAuthRequiredError";
    this.code = "OAUTH_REAUTH_REQUIRED";
    this.serverId = serverId;
    this.serverSlug = serverSlug;
  }
}

const refreshLocks = new Map(); // serverId -> Promise

/**
 * Stable, action-oriented message for an MCP server whose OAuth session cannot be used.
 * Kept in one place so gateway/tool results, UI and tests agree on the wording.
 */
export function buildOAuthRequiredMessage({ slug, name } = {}) {
  const label = slug || name || "unknown";
  return `OAuth required for server "${label}". Reconnect OAuth in Dashboard → MCP Hub.`;
}

const OAUTH_CHALLENGE_CODES = new Set([
  "OAUTH_REAUTH_REQUIRED",
  "invalid_token",
  "invalid_grant",
  401,
  403,
]);

/**
 * Decide whether an upstream error means "this server needs OAuth", as opposed to
 * a bad payload, a dead host or a plain 5xx.
 *
 * Used to auto-tag HTTP/SSE servers with authMode=hub_oauth instead of surfacing a
 * raw 401 to the caller (FR-008 / FR-009).
 */
export function isOAuthChallengeError(err) {
  if (!err || typeof err !== "object") return false;
  if (err instanceof McpOAuthRequiredError) return true;
  const code = err.code ?? err.status ?? err.statusCode;
  if (OAUTH_CHALLENGE_CODES.has(code)) return true;

  const challenge = String(err.wwwAuthenticate || err.headers?.["www-authenticate"] || "");
  if (/^\s*bearer/i.test(challenge)) return true;

  const message = String(err.message || err.error || "");
  if (/\b401\b/.test(message)) return true;
  if (/unauthori[sz]ed/i.test(message)) return true;
  if (/invalid_token|token expired|reauth required/i.test(message)) return true;
  if (/oauth/i.test(message) && /required|missing|expired/i.test(message)) return true;
  return false;
}

export function withRefreshLock(serverId, fn) {
  const existing = refreshLocks.get(serverId);
  if (existing) return existing;
  const p = Promise.resolve()
    .then(fn)
    .finally(() => {
      if (refreshLocks.get(serverId) === p) refreshLocks.delete(serverId);
    });
  refreshLocks.set(serverId, p);
  return p;
}

export function resolveOAuthRedirectUri(request) {
  const protoHeader = request?.headers?.get?.("x-forwarded-proto");
  const hostHeader = request?.headers?.get?.("x-forwarded-host") || request?.headers?.get?.("host");
  if (hostHeader) {
    const proto = (protoHeader ? protoHeader.split(",")[0].trim() : null) ||
      (request?.url ? new URL(request.url).protocol.replace(":", "") : "http");
    return `${proto}://${hostHeader.split(",")[0].trim()}/api/mcp-hub/oauth/callback`;
  }
  if (request?.url) {
    return `${new URL(request.url).origin}/api/mcp-hub/oauth/callback`;
  }
  const base = process.env.NEXT_PUBLIC_BASE_URL || `http://127.0.0.1:${process.env.PORT || 20128}`;
  return `${base.replace(/\/+$/, "")}/api/mcp-hub/oauth/callback`;
}

function computeExpiresAt(tokens) {
  const sec = Number(tokens?.expires_in);
  if (!Number.isFinite(sec) || sec <= 0) return null;
  return new Date(Date.now() + sec * 1000).toISOString();
}

/**
 * Create an SDK OAuthClientProvider bound to a single MCP server.
 */
export function createHubOAuthProvider(
  serverRecord,
  {
    mode = "background",
    redirectUri = "http://127.0.0.1:20128/api/mcp-hub/oauth/callback",
    stateValue = null,
    initialCodeVerifier = null,
    onCaptureAuthUrl = null,
  } = {}
) {
  const serverId = serverRecord.id;
  const serverSlug = serverRecord.slug;
  let capturedVerifier = initialCodeVerifier || "";
  let cachedManualClient = undefined;

  async function loadManualClient() {
    if (cachedManualClient !== undefined) return cachedManualClient;
    const rec = await getOAuthRecord(serverId, { includeSecrets: true });
    cachedManualClient = rec?.credentials?.manualClient || null;
    return cachedManualClient;
  }

  return {
    get redirectUrl() {
      return redirectUri;
    },

    get clientMetadata() {
      const manual = cachedManualClient || null;
      const scope = manual?.scopes || undefined;
      return {
        client_name: "9Router MCP Hub",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: manual?.clientSecret ? "client_secret_post" : "none",
        ...(scope ? { scope } : {}),
      };
    },

    state() {
      return stateValue || "";
    },

    async clientInformation() {
      const rec = await getOAuthRecord(serverId, { includeSecrets: true });
      const manual = rec?.credentials?.manualClient || null;
      cachedManualClient = manual;
      if (manual?.clientId) {
        return {
          client_id: manual.clientId,
          ...(manual.clientSecret ? { client_secret: manual.clientSecret } : {}),
        };
      }
      return rec?.credentials?.clientInfo || undefined;
    },

    async saveClientInformation(clientInfo) {
      await saveOAuthCredentials(serverId, {
        clientInfo,
        ...(clientInfo?.issuer ? { issuer: clientInfo.issuer } : {}),
      });
    },

    async tokens() {
      const rec = await getOAuthRecord(serverId, { includeSecrets: true });
      return rec?.credentials?.tokens || undefined;
    },

    async saveTokens(tokens) {
      const nowStr = new Date().toISOString();
      await saveOAuthCredentials(serverId, {
        tokens,
        status: "connected",
        expiresAt: computeExpiresAt(tokens),
        lastRefreshedAt: nowStr,
        ...(tokens?.issuer ? { issuer: tokens.issuer } : {}),
        ...(tokens?.scope ? { scope: tokens.scope } : {}),
        lastError: null,
      });
    },

    saveCodeVerifier(codeVerifier) {
      capturedVerifier = String(codeVerifier || "");
    },

    codeVerifier() {
      return capturedVerifier;
    },

    async invalidateCredentials(scope) {
      if (scope === "all") {
        await clearOAuthTokens(serverId, {
          clearClientInfo: true,
          status: mode === "background" ? "needs_auth" : "unauthenticated",
        });
      } else if (scope === "client") {
        await saveOAuthCredentials(serverId, { clientInfo: null });
      } else if (scope === "tokens") {
        await clearOAuthTokens(serverId, {
          clearClientInfo: false,
          status: mode === "background" ? "needs_auth" : "unauthenticated",
        });
      } else if (scope === "verifier") {
        capturedVerifier = "";
      }
    },

    async redirectToAuthorization(authorizationUrl) {
      if (mode === "interactive") {
        onCaptureAuthUrl?.(authorizationUrl.toString());
        return;
      }
      await clearOAuthTokens(serverId, {
        clearClientInfo: false,
        status: "needs_auth",
        lastError: `OAuth session expired or revoked for "${serverSlug}". Reconnect in Dashboard.`,
      }).catch(() => {});
      throw new McpOAuthRequiredError(serverId, serverSlug);
    },

    // Expose internal helpers for interactive start
    _getCapturedVerifier: () => capturedVerifier,
    _preloadManualClient: loadManualClient,
  };
}

/**
 * Start an interactive OAuth 2.1 flow (discovery + optional DCR + PKCE S256).
 */
export async function startHubOAuthFlow(serverRecord, { redirectUri }) {
  const serverUrl = serverRecord?.config?.url;
  if (!serverUrl) throw new Error("Server URL is required for OAuth");

  const allowLocalNetwork = Boolean(serverRecord?.config?.allowLocalNetwork);
  const fetchFn = createSsrfCheckedFetch({ allowLocalNetwork });

  let capturedUrl = null;
  const { state } = await createOAuthState({
    serverId: serverRecord.id,
    codeVerifier: "__pending__",
    redirectUri,
  });

  const provider = createHubOAuthProvider(serverRecord, {
    mode: "interactive",
    redirectUri,
    stateValue: state,
    onCaptureAuthUrl: (u) => { capturedUrl = u; },
  });
  const manual = await provider._preloadManualClient();

  const result = await auth(provider, {
    serverUrl,
    ...(manual?.scopes ? { scope: manual.scopes } : {}),
    fetchFn,
  });

  if (result === "AUTHORIZED") {
    // Clean up unused pending state
    await consumeOAuthState(state).catch(() => {});
    const rec = await getOAuthRecord(serverRecord.id);
    return { alreadyConnected: true, oauthMeta: rec?.meta || null };
  }

  const verifier = provider._getCapturedVerifier();
  if (!capturedUrl || !verifier) {
    await consumeOAuthState(state).catch(() => {});
    throw new Error("OAuth provider did not produce an authorization URL");
  }

  // Replace pending placeholder with real encrypted PKCE verifier bound to state
  await consumeOAuthState(state).catch(() => {});
  const persisted = await createOAuthState({
    serverId: serverRecord.id,
    codeVerifier: verifier,
    redirectUri,
  });

  // Update the state query param in authorizationUrl to match the persisted state key
  const authUrlObj = new URL(capturedUrl);
  authUrlObj.searchParams.set("state", persisted.state);

  await updateOAuthStatus(serverRecord.id, { status: "pending", lastError: null });

  return {
    alreadyConnected: false,
    authorizationUrl: authUrlObj.toString(),
    state: persisted.state,
    redirectUri,
  };
}

/**
 * Complete an OAuth 2.1 callback (atomic state check + authorization_code exchange).
 */
export async function completeHubOAuthCallback({ state, code, error, errorDescription }) {
  // Single-use state: a replayed callback (double-submit, page refresh) consumes nothing and
  // must NOT touch credentials that a previous successful exchange already stored (FR-011).
  const pending = await consumeOAuthState(state);
  if (!pending) {
    return {
      ok: false,
      serverId: null,
      serverSlug: null,
      status: "error",
      error: "Invalid or expired OAuth state. Please restart OAuth login from Dashboard.",
    };
  }

  const server = await getMcpServerById(pending.serverId, { includeSecrets: true });
  if (!server) {
    return {
      ok: false,
      serverId: pending.serverId,
      serverSlug: null,
      status: "error",
      error: "MCP server no longer exists.",
    };
  }

  if (error) {
    const msg = errorDescription ? `${error}: ${errorDescription}` : String(error);
    await updateOAuthStatus(server.id, { status: "error", lastError: msg }).catch(() => {});
    return {
      ok: false,
      serverId: server.id,
      serverSlug: server.slug,
      status: "error",
      error: msg,
    };
  }

  if (!code) {
    const msg = "Missing authorization code in OAuth callback.";
    await updateOAuthStatus(server.id, { status: "error", lastError: msg }).catch(() => {});
    return { ok: false, serverId: server.id, serverSlug: server.slug, status: "error", error: msg };
  }

  const allowLocalNetwork = Boolean(server.config?.allowLocalNetwork);
  const fetchFn = createSsrfCheckedFetch({ allowLocalNetwork });
  const provider = createHubOAuthProvider(server, {
    mode: "interactive",
    redirectUri: pending.redirectUri,
    stateValue: pending.state,
    initialCodeVerifier: pending.codeVerifier,
  });
  const manual = await provider._preloadManualClient();

  try {
    const res = await auth(provider, {
      serverUrl: server.config.url,
      authorizationCode: code,
      ...(manual?.scopes ? { scope: manual.scopes } : {}),
      fetchFn,
    });
    if (res !== "AUTHORIZED") {
      throw new Error("OAuth authorization did not complete");
    }
    return {
      ok: true,
      serverId: server.id,
      serverSlug: server.slug,
      status: "connected",
      error: null,
    };
  } catch (err) {
    const redactions = await extractOAuthSecretValues(server.id);
    let msg = String(err?.message || err);
    for (const r of redactions) {
      if (msg.includes(r)) msg = msg.split(r).join("[REDACTED]");
    }
    await updateOAuthStatus(server.id, { status: "error", lastError: msg }).catch(() => {});
    return {
      ok: false,
      serverId: server.id,
      serverSlug: server.slug,
      status: "error",
      error: msg,
    };
  }
}

export async function getOAuthRedactionValues(serverId) {
  return extractOAuthSecretValues(serverId);
}
