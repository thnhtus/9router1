# Technical Research: Built-in MCP Hub OAuth Client

**Feature**: `004-mcp-hub-oauth-client`  
**Date**: 2026-12-06

## 1. `@modelcontextprotocol/sdk` (`^1.32.2`) OAuth Architecture

Inspected `node_modules/@modelcontextprotocol/sdk/dist/esm/client/auth.d.ts`, `streamableHttp.d.ts`, and `sse.d.ts`:

- Both `StreamableHTTPClientTransport` and `SSEClientTransport` accept `{ authProvider, fetch, requestInit }` in their options.
- When `authProvider` is provided:
  - Before/during requests, the transport calls `authProvider.tokens()` and attaches `Authorization: Bearer <access_token>`.
  - On HTTP `401 Unauthorized` (with optional `WWW-Authenticate` `resource_metadata` header), the transport invokes `auth(authProvider, { serverUrl, resourceMetadataUrl, fetchFn })` from `@modelcontextprotocol/sdk/client/auth.js`.
  - If `tokens()` returns a `refresh_token`, `auth()` automatically attempts a `refresh_token` grant (including `issuer` verification so tokens are never sent to a mismatched authorization server).
  - If no valid tokens exist or refresh fails, `auth()` performs discovery + DCR (via `saveClientInformation`) + PKCE (`saveCodeVerifier`), then calls `authProvider.redirectToAuthorization(authorizationUrl)` and returns `"REDIRECT"` (causing the transport to throw `UnauthorizedError`).
- **Design Decision — Dual-Mode `HubOAuthProvider`**:
  - **Interactive mode** (used only by `POST /api/mcp-hub/servers/[id]/oauth/start` and `GET /api/mcp-hub/oauth/callback`):
    - In `/start`: `redirectToAuthorization(url)` captures the `authorizationUrl` instead of throwing, persists `(state, encrypted(codeVerifier), redirectUri)` in `mcpOAuthStates`, and returns `{ authorizationUrl, state, redirectUri }` to the Dashboard to open in a popup.
    - In `/callback`: loads `(serverId, codeVerifier, redirectUri)` from `mcpOAuthStates` (atomically consuming `state`), instantiates the interactive provider, and calls `auth(provider, { serverUrl, authorizationCode: code, fetchFn })` to exchange the code for tokens and persist them.
  - **Background mode** (used by `UpstreamMcpClient` at runtime):
    - `redirectToAuthorization()` does **not** launch a browser or hang; it invalidates stale tokens (`invalidateCredentials("tokens")`), marks `mcpOAuthTokens.status = "needs_auth"`, and throws a typed `McpOAuthRequiredError` so `hubManager` and `codeMode` can fail gracefully for that server while keeping other servers in the profile running.

## 2. SSRF Protection for OAuth Endpoints

- `src/lib/mcp/upstreamClient.js` already implements `createSsrfCheckedFetch({ allowLocalNetwork, headers })` which calls `validateUpstreamUrl(url, { allowLocalNetwork })` (blocking loopback/private/RFC1918 unless `allowLocalNetwork` is true, and always blocking `169.254.169.254` / `metadata.google.internal`).
- **Decision**: Export `createSsrfCheckedFetch` from `upstreamClient.js` (or extract to a shared helper) and pass it as `fetchFn` to `auth(...)` as well as to `StreamableHTTPClientTransport` / `SSEClientTransport`. This guarantees malicious `.well-known` metadata pointing `token_endpoint` or `registration_endpoint` to internal cloud metadata or private IPs is blocked.

## 3. Persistence Separation vs `secretsEncrypted`

- Existing `mcpServers.secretsEncrypted` stores user-edited `{ env, headers }`.
- Storing OAuth tokens inside `secretsEncrypted` would create read-modify-write race conditions when background token refresh updates `access_token` while a user edits server settings, and would clutter `secretsMeta` in `ServerModal`.
- **Decision**: Add two dedicated tables in `src/lib/db/schema.js` (`SCHEMA_VERSION = 11`):
  1. `mcpOAuthTokens` (`serverId` PK, `credentialsEncrypted`, `status`, `issuer`, `scope`, `expiresAt`, `lastRefreshedAt`, `lastError`, `updatedAt`).
  2. `mcpOAuthStates` (`state` PK, `serverId`, `codeVerifierEncrypted`, `redirectUri`, `createdAt`, `expiresAt`).
- Reuse `secretStore.js` AES-256-GCM (`encryptJsonBlob` / `decryptJsonBlob` generic helpers sharing `deriveKey()`) so all OAuth secrets use the exact same encryption key hierarchy as `mcpServers.secretsEncrypted`.
- Compatible across all 4 DB drivers (`bun:sqlite`, `better-sqlite3`, `node:sqlite`, `sql.js`) because `src/lib/db/migrate.js` creates missing tables automatically via `TABLES` when `SCHEMA_VERSION` increments.

## 4. `dashboardGuard.js` & Callback Security

- Inspecting `src/dashboardGuard.js`:
  - `/api/mcp-hub/*` is in both `PROTECTED_API_PATHS` (line 74) and `LOCAL_ONLY_PATHS` (line 87).
  - `/api/auth/oidc/callback` and `/api/auth/saml/acs` are already in `PUBLIC_API_PATHS` (lines 30–31) because external IdPs redirect the user's browser directly to them.
- **Decision**:
  - Keep `/api/mcp-hub/servers/[id]/oauth/start`, `/status`, and `/disconnect` strictly behind `PROTECTED_API_PATHS` + `LOCAL_ONLY_PATHS`.
  - Exempt **only** `/api/mcp-hub/oauth/callback` from `LOCAL_ONLY_PATHS` and `PROTECTED_API_PATHS` (exact path check), because the callback is authenticated by a cryptographically random 256-bit single-use `state` token stored in `mcpOAuthStates` with a 10-minute TTL.
  - Note: Even if a user connects via an HTTPS tunnel, the browser popup hits `/api/mcp-hub/oauth/callback` on the tunnel domain; exempting the callback path ensures tunnel/reverse-proxy callbacks succeed without weakening `/api/mcp-hub/*` local-only protections.

## 5. Popup Messaging Pattern

- Inspecting `src/app/callback/page.js`:
  - Existing OAuth flows use `window.opener.postMessage({ type, ... }, window.location.origin)`, `new BroadcastChannel(...)`, and `localStorage.setItem(...)` as a 3-layer fallback (in case `Cross-Origin-Opener-Policy` severs `window.opener`), followed by `window.close()`.
- **Decision**:
  - `/api/mcp-hub/oauth/callback` returns a minimal `text/html; charset=utf-8` page with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
  - All dynamic strings (`serverId`, `serverSlug`, `error`) are safely JSON-serialized (`JSON.stringify(...).replace(/</g, "\\u003c")`) into `<script>` and HTML-escaped in DOM text to prevent XSS.
  - Payload contains **only** `{ type: "mcp_oauth_callback", serverId, ok, status, error }` — zero tokens or client secrets.

## 6. Single-Flight Refresh & Profile Fail-Open Aggregation

- Concurrent tool calls from `Promise.all` inside Code Mode (`quickjs` / `isolated-vm`) can hit an expired token simultaneously.
- **Decision**: Maintain an in-memory `Map<serverId, Promise>` (`refreshLocks`) in `oauthProvider.js` / `hubManager.js` so concurrent refresh or auth attempts for the same `serverId` await a single in-flight refresh.
- In `hubManager.js` (`getProfileAggregatedTools`): already wraps per-server `ensureConnected` in `try/catch` and records `lastError`. When `McpOAuthRequiredError` is thrown, ensure the server's OAuth status is `needs_auth`, `lastError` is set to a clear reconnect prompt, and other servers in the profile still load and execute normally in Code Mode.

## 7. Secret Redaction in Code Mode & Upstream Logs

- `hubManager.js` (`profileSecrets(routeMap, credential)`) and `codeMode/index.js` (`createProfileBridge()`) collect `Object.values(route.server.secrets || {})` for redaction.
- **Decision**: Attach decrypted OAuth secret values (`tokens.access_token`, `tokens.refresh_token`, `manualClient.clientSecret`, `clientInfo.client_secret`) to a non-enumerable/server-internal redaction list or `getOAuthRedactionValues(serverId)` helper so `profileSecrets()`, `createProfileBridge()`, and `UpstreamMcpClient.appendStderr()` / error handlers always scrub OAuth secrets with `[REDACTED]`.
