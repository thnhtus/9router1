# Feature Specification: Built-in MCP Hub OAuth Client

**Feature Branch**: `004-mcp-hub-oauth-client`  
**Created**: 2026-12-06  
**Status**: Clarified — Ready for Implementation  
**Input**: User request: "đối với các Oauth mcp thì làm sao để dùng qua codemode?" → Option 3: Built-in MCP OAuth Client in 9Router Hub with Spec Kit clarification, planning, and task breakdown.

---

## Clarifications (2026-12-06)

1. **A1 — Coexistence with Direct OAuth**: Keep both modes. **Hub OAuth** is the default for newly added OAuth MCP servers (enables Code Mode + single login in 9Router for all harnesses). Legacy **Direct OAuth** (`config.directOAuth`) stays supported as an opt-in mode with a clean switch/toggle in `ServerModal` & `ServerDetailDrawer`.
2. **A2 — Client Registration**: Support automatic RFC 7591 **Dynamic Client Registration (DCR) + PKCE S256** AND optional manual pre-registered **Client ID / Client Secret / Scopes** overrides for providers that do not support DCR.
3. **A3 — Callback & UX**: Open a **popup window** from Dashboard that redirects back to `/api/mcp-hub/oauth/callback` using the active request origin (supports localhost, custom ports such as `20127`/`20128`, and HTTPS tunnels/reverse proxies), then notifies the opener via `postMessage` + `BroadcastChannel` + `localStorage` fallback (strictly same-origin, no raw tokens in payload) and auto-refreshes Dashboard status.
4. **A4 — Token Lifecycle & 401/Revoked Handling**: Auto-refresh tokens silently in the background via `@modelcontextprotocol/sdk`'s `authProvider`. If refresh fails (401/revoked/missing refresh token), fail-open/degrade gracefully per Constitution Principle III: mark that server `needs_auth` (clearing invalid tokens while keeping config & client registration), allow all other servers in the profile to continue working normally, return an actionable error to Code Mode/MCP callers, and surface a 1-click **Reconnect OAuth** button in Dashboard.

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Connect OAuth MCP Server via Hub OAuth & Use in Code Mode (Priority: P1) 🎯 MVP

A developer adds a remote HTTP/SSE MCP server that requires OAuth 2.1 (e.g., Linear, Sentry, Notion, GitHub, Cloudflare) in 9Router Dashboard under **Hub OAuth** mode, clicks **Connect OAuth** to sign in once via a popup window, and then calls that server's tools from **Code Mode** (`9router__get_code_api` + `9router__run_code`) as well as any connected harness (Claude Code, Cursor, Codex, etc.) without `mcp-remote` or per-harness re-login.

**Why this priority**: This directly solves the core gap — `Direct OAuth` servers currently cannot connect through 9Router Hub and therefore cannot be used in Code Mode.

**Independent Test**: Add a mock or real OAuth 2.1 MCP server with `authMode: "hub_oauth"`, complete the `/oauth/start` → popup consent → `/oauth/callback` flow, verify the server connects and lists tools, and execute `await mcp.<slug>.<tool>(...)` inside `9router__run_code` with tokens scrubbed from any output/error.

**Acceptance Scenarios**:

1. **Given** an enabled HTTP/SSE MCP server configured with `authMode: "hub_oauth"` and no saved tokens, **When** the user clicks **Connect OAuth** in Dashboard, **Then** 9Router performs OAuth discovery + RFC 7591 DCR (with PKCE S256), returns an `authorizationUrl` pointing to `/api/mcp-hub/oauth/callback` on the current origin, and opens a popup window.
2. **Given** the user approves consent in the popup and the provider redirects to `/api/mcp-hub/oauth/callback?code=...&state=...`, **When** the callback exchanges the authorization code for tokens, **Then** tokens and client registration are encrypted with AES-256-GCM and stored in SQLite, the popup notifies the Dashboard via same-origin `postMessage`/`BroadcastChannel`/`localStorage` (without exposing raw tokens) and closes itself, and the server immediately connects and caches its tools.
3. **Given** a profile with Code Mode enabled containing the connected Hub OAuth server, **When** a client calls `9router__get_code_api` and `9router__run_code`, **Then** the server's namespace and typed methods appear in the API surface, tool calls succeed using the Hub-managed OAuth token, and no `access_token`, `refresh_token`, or `client_secret` ever enters the QuickJS/isolated-vm sandbox or leaks in tool output/logs.

---

### User Story 2 - Silent Token Auto-Refresh & Graceful `needs_auth` Degradation (Priority: P1)

When an upstream OAuth access token expires during normal MCP or Code Mode usage, 9Router refreshes it silently using the stored `refresh_token`. If the refresh token is missing, expired, or revoked by the provider, 9Router degrades gracefully instead of crashing or blocking other servers in the same profile.

**Why this priority**: OAuth access tokens are short-lived (often 15–60 minutes). Without silent refresh and isolated `needs_auth` degradation, Code Mode profiles with multiple servers would break unpredictably.

**Independent Test**: Simulate an expired access token with a valid refresh token (verify seamless refresh + retry with single-flight locking), then simulate a `401`/invalid refresh token and verify the server transitions to `needs_auth`, other servers in the profile still aggregate and run normally, and Dashboard displays **Reconnect OAuth**.

**Acceptance Scenarios**:

1. **Given** a connected Hub OAuth server whose access token has expired or receives HTTP 401 from upstream, **When** a tool call is triggered from Code Mode or an MCP client, **Then** `UpstreamMcpClient` automatically refreshes the token once (single-flight across concurrent calls), persists the rotated tokens encrypted in SQLite, and retries the request transparently.
2. **Given** token refresh fails (`invalid_grant`, `401`, or no refresh token available), **When** a profile aggregates tools or executes `9router__run_code`, **Then** 9Router clears the invalid tokens (preserving `clientInfo` and `manualClient`), sets OAuth status to `needs_auth`, keeps all other healthy servers in the profile operational, and returns an actionable error telling the user/caller to reconnect OAuth in Dashboard.
3. **Given** a server in `needs_auth` state, **When** the user clicks **Reconnect OAuth** in Dashboard and completes the popup flow, **Then** the server returns to `connected` status and `notifyToolsChanged` refreshes active MCP sessions.

---

### User Story 3 - Manual Pre-Registered OAuth Client Override (Priority: P2)

For OAuth MCP servers or enterprise IdPs that disable RFC 7591 Dynamic Client Registration (DCR), the user can enter a pre-registered `clientId`, optional `clientSecret`, and optional `scopes` in `ServerModal` before clicking **Connect OAuth**.

**Why this priority**: Many real-world OAuth providers (GitHub Apps, Slack, Microsoft Entra, custom enterprise IdPs) do not support DCR and require static client credentials.

**Independent Test**: Configure a Hub OAuth server with `manualClient: { clientId, clientSecret, scopes }`, run `/oauth/start` against a mock OAuth server that rejects `/register`, and verify the flow skips DCR, sends the manual `clientId` + `scope`, authenticates the token exchange with `clientSecret`, and masks `clientSecret` in all API/UI responses.

**Acceptance Scenarios**:

1. **Given** a Hub OAuth server with manual `clientId` (and optional `clientSecret` and `scopes`), **When** the user clicks **Connect OAuth**, **Then** 9Router uses the pre-registered credentials instead of attempting DCR.
2. **Given** a server configured with `clientSecret`, **When** Dashboard fetches server list or detail, **Then** `clientSecret` is never returned in plaintext (only masked preview `hasClientSecret: true` / `clientIdPreview`), and `clientSecret` is included in secret redaction for logs and Code Mode outputs.

---

### User Story 4 - Direct OAuth Coexistence, Mode Switching & Disconnect (Priority: P2)

Existing `Direct OAuth` servers continue working unchanged, users can switch any HTTP/SSE server between `Hub OAuth` and `Direct OAuth` (or `None`) in `ServerModal`/`ServerDetailDrawer`, and users can **Disconnect OAuth** to revoke/wipe local Hub OAuth tokens at any time.

**Why this priority**: Preserves 100% backward compatibility with existing harness configs while making migration to Hub OAuth and token cleanup effortless.

**Independent Test**: Verify an existing `config.directOAuth: true` server still syncs directly to harnesses via `harnessSync.js`, switch a server to `hub_oauth` (confirming it disappears from `directOAuthServers` and connects via Hub), and call `/oauth/disconnect` (confirming tokens/states are wiped and active client is closed).

**Acceptance Scenarios**:

1. **Given** an existing server with `config.directOAuth: true` (and no explicit `authMode`), **When** 9Router reads its config or runs `harnessSync`, **Then** it is treated as `direct_oauth` and continues syncing directly to harnesses without breaking existing setups.
2. **Given** a newly added OAuth MCP server (e.g., via AI Add Server or Server Modal OAuth preset), **When** saved with defaults, **Then** it defaults to `hub_oauth` so it works in Code Mode out of the box.
3. **Given** a connected `hub_oauth` server, **When** the user clicks **Disconnect OAuth**, **Then** all stored tokens and pending OAuth states for that server are deleted, the active `UpstreamMcpClient` connection is closed, `oauthMeta.status` becomes `unauthenticated`, and `notifyToolsChanged` is emitted.

---

### Edge Cases

- **Popup blocked by browser**: `window.open` returns `null`; Dashboard displays a fallback banner with a direct **Open OAuth Login** link and copyable URL.
- **Expired, tampered, or replayed `state`**: `state` is 256-bit random, single-use (atomically consumed on callback), and expires after 10 minutes (`expiresAt`). Invalid/expired/replayed callbacks render a safe error HTML page and do not modify tokens.
- **User denies consent (`?error=access_denied`)**: Callback page renders the provider error safely (HTML-escaped, no XSS), posts `{ type: "mcp_oauth_callback", ok: false, error }` to opener, and leaves prior config intact.
- **Issuer mismatch**: `@modelcontextprotocol/sdk` pins `issuer` on `clientInformation` and `tokens`; if the upstream authorization server changes issuer, credentials are invalidated cleanly and the server transitions to `needs_auth`.
- **Concurrent refresh race**: Multiple parallel `9router__run_code` or MCP tool calls hitting an expired token at the same time share one in-flight refresh promise per `serverId` (single-flight lock) so refresh tokens with rotation are never double-spent.
- **SSRF via malicious OAuth metadata**: Discovery metadata (`authorization_endpoint`, `token_endpoint`, `registration_endpoint`) MUST be fetched and called through `createSsrfCheckedFetch({ allowLocalNetwork })` so private/cloud-metadata IPs are blocked unless `allowLocalNetwork` is explicitly enabled.
- **Token leakage into Code Mode**: `access_token`, `refresh_token`, and `client_secret` MUST be included in `profileSecrets()` and `UpstreamMcpClient` redaction lists so even if an upstream server echoes a token in tool output or stderr, it is replaced with `[REDACTED]`.
- **Server deleted while popup is open**: Callback checks server existence before saving tokens; if missing, deletes pending state and displays a clean error.
- **Reverse proxy / tunnel origin**: `redirectUri` is derived from `x-forwarded-proto` + `x-forwarded-host` (when present) or request `url` origin (or `NEXT_PUBLIC_BASE_URL` fallback) so callbacks work on `localhost:20128`, `127.0.0.1:20127`, or HTTPS tunnels.

---

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST support three explicit auth modes for HTTP/SSE MCP servers (`none`, `hub_oauth`, `direct_oauth`), treating legacy `config.directOAuth: true` without `authMode` as `direct_oauth`, and defaulting newly detected/added OAuth servers to `hub_oauth`.
- **FR-002**: System MUST disallow enabling both `hub_oauth` and `delegatedAuth.enabled` simultaneously on the same server (mutually exclusive validation in API/repo).
- **FR-003**: System MUST store all OAuth tokens (`access_token`, `refresh_token`, etc.), dynamic client registration info, manual `clientSecret`, and pending PKCE `codeVerifier` encrypted at rest using AES-256-GCM (`secretStore.js`) in SQLite (`mcpOAuthTokens` and `mcpOAuthStates` tables).
- **FR-004**: System MUST implement `@modelcontextprotocol/sdk`'s `OAuthClientProvider` interface supporting RFC 7591 Dynamic Client Registration (DCR) + PKCE S256 by default, plus optional manual pre-registered `clientId`, `clientSecret`, and `scopes`.
- **FR-005**: System MUST generate a cryptographically random, single-use `state` parameter with a 10-minute TTL bound to `(serverId, codeVerifier, redirectUri)` in `mcpOAuthStates` and purge expired states automatically.
- **FR-006**: System MUST expose `POST /api/mcp-hub/servers/[id]/oauth/start` (protected by dashboard/local-only guard) to initiate discovery/DCR and return `{ authorizationUrl, state, redirectUri }`.
- **FR-007**: System MUST expose `GET /api/mcp-hub/oauth/callback` (exempt from dashboard cookie auth in `dashboardGuard.js` because it is authenticated by single-use `state`, similar to `/api/auth/oidc/callback`) to complete `auth(..., { authorizationCode })`, persist encrypted tokens, trigger connection + tool refresh, and return minimal self-closing HTML notifying the opener via same-origin `postMessage`, `BroadcastChannel`, and `localStorage` without any raw secret material.
- **FR-008**: System MUST route all OAuth discovery, DCR, and token exchange/refresh HTTP requests through `createSsrfCheckedFetch({ allowLocalNetwork })`.
- **FR-009**: `UpstreamMcpClient` MUST attach the background-mode `OAuthClientProvider` to `StreamableHTTPClientTransport` and `SSEClientTransport` whenever `authMode === "hub_oauth"`, enabling automatic silent token refresh on 401/expiry.
- **FR-010**: System MUST enforce a single-flight lock per `serverId` during token refresh and OAuth connection initialization so concurrent Code Mode calls do not double-use rotating refresh tokens.
- **FR-011**: When background token refresh fails or upstream requires re-authentication, the server MUST transition to `needs_auth` (invalidating bad tokens while preserving `clientInfo` and `manualClient`), MUST NOT block or fail other servers in the same profile during `getProfileAggregatedTools` or `9router__run_code`, and MUST return an actionable error message instructing the user to reconnect OAuth in Dashboard.
- **FR-012**: System MUST include decrypted OAuth `access_token`, `refresh_token`, and `client_secret` in secret redaction across `UpstreamMcpClient` stderr/errors, `hubManager` tool results, and `codeMode` sandbox outputs/errors.
- **FR-013**: System MUST expose `GET /api/mcp-hub/servers/[id]/oauth/status` and `POST /api/mcp-hub/servers/[id]/oauth/disconnect` (protected by dashboard/local-only guard) to inspect masked OAuth metadata and wipe tokens/disconnect cleanly.
- **FR-014**: Dashboard UI (`ServerModal`, `ServerDetailDrawer`, `McpHubClient`, `AiAddServerModal`) MUST display Hub OAuth status (`Unauthenticated`, `Pending`, `Connected`, `Needs auth`), provide **Connect OAuth** / **Reconnect OAuth** / **Disconnect** actions with popup handling, and allow configuring optional manual `clientId`, `clientSecret`, and `scopes` as well as switching between `Hub OAuth` and `Direct OAuth`.
- **FR-015**: `harnessSync.js` MUST include only `direct_oauth` servers in `directOAuthServers` pushed directly to harnesses; `hub_oauth` servers MUST be exposed solely through the 9Router Hub URL (and Code Mode).
- **FR-016**: All server list/detail API responses MUST return only masked `oauthMeta` (never raw tokens, `clientSecret`, or `codeVerifier`).

### Key Entities

- **`McpOAuthCredential`**: Per-server encrypted OAuth state persisted in `mcpOAuthTokens` — links `serverId` to encrypted `{ tokens, clientInfo, manualClient }`, non-secret status metadata (`status`, `issuer`, `scope`, `expiresAt`, `lastRefreshedAt`, `lastError`), and timestamps.
- **`McpOAuthPendingState`**: Ephemeral single-use authorization session persisted in `mcpOAuthStates` — maps random `state` token to `serverId`, encrypted `codeVerifier`, `redirectUri`, and `expiresAt` (10-minute TTL).
- **`McpServerOAuthConfig`**: Server `config.authMode` (`"none" | "hub_oauth" | "direct_oauth"`) with backward-compatible resolution for legacy `config.directOAuth`.

---

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A user can add a `hub_oauth` MCP server, complete popup OAuth login in under 30 seconds, and invoke its tools via `9router__run_code` in Code Mode without `mcp-remote` or per-harness OAuth login.
- **SC-002**: 100% of OAuth `access_token`, `refresh_token`, and `client_secret` values are encrypted at rest in SQLite and redacted (`[REDACTED]`) if echoed in MCP tool outputs, stderr logs, or Code Mode errors; 0 secrets are injected into the QuickJS/isolated-vm sandbox.
- **SC-003**: Under simulated concurrent Code Mode calls when an access token expires, exactly 1 refresh token request is sent to the authorization server (single-flight) and all concurrent calls succeed transparently.
- **SC-004**: When refresh fails (`401`/`invalid_grant`), the affected server transitions to `needs_auth` within 1 request cycle while 100% of other healthy servers in the same profile continue returning tools and executing in Code Mode.
- **SC-005**: Existing `Direct OAuth` (`config.directOAuth: true`) and `Delegated Auth` (`options.delegatedAuth.enabled: true`) servers exhibit 0 regressions.
- **SC-006**: All new unit/mock-OAuth integration tests pass, `npx eslint` passes with 0 errors on changed files, and `npm run build` succeeds cleanly.

---

## Assumptions

- Target MCP servers implement standard MCP OAuth 2.1 authorization (RFC 8414 / RFC 9728 Protected Resource Metadata + PKCE S256, with optional RFC 7591 DCR) as supported by `@modelcontextprotocol/sdk@^1.32.2`.
- When 9Router runs behind a reverse proxy/tunnel for remote OAuth callbacks, the proxy forwards standard `x-forwarded-proto` and `x-forwarded-host` headers (or `NEXT_PUBLIC_BASE_URL` is configured).
- Non-interactive `client_credentials` or `private_key_jwt` flows are out of scope for v1 unless manually supplied as static headers; v1 focuses on interactive user OAuth (PKCE + DCR or manual client credentials) with refresh tokens.
