# API Contracts: Built-in MCP Hub OAuth Client

**Feature**: `004-mcp-hub-oauth-client`

All `/api/mcp-hub/servers/*` routes inherit the existing dashboard + local-only guard (`src/dashboardGuard.js`) and `export const dynamic = "force-dynamic"`.  
Only `GET /api/mcp-hub/oauth/callback` is exempt from dashboard cookie auth because it is authenticated by a single-use 256-bit `state` token.

---

## 1. `POST /api/mcp-hub/servers/[id]/oauth/start`

Initiates OAuth 2.1 discovery, optional RFC 7591 DCR, and PKCE S256 setup for a `hub_oauth` server.

### Request Body (optional JSON)

```json
{
  "manualClient": {
    "clientId": "optional-pre-registered-id",
    "clientSecret": "optional-secret",
    "scopes": "optional space-separated scopes"
  }
}
```
If `manualClient` is supplied, it updates the stored manual client config before starting.

### Responses

- **200 OK (authorization URL generated)**
  ```json
  {
    "ok": true,
    "mode": "popup",
    "authorizationUrl": "https://auth.example.com/authorize?...",
    "state": "opaque-base64url-state",
    "redirectUri": "http://127.0.0.1:20128/api/mcp-hub/oauth/callback"
  }
  ```
- **200 OK (already authorized without needing redirect)**
  ```json
  {
    "ok": true,
    "alreadyConnected": true,
    "oauthMeta": { "mode": "hub_oauth", "status": "connected" }
  }
  ```
- **400 Bad Request**: Server transport is not `http`/`sse`, or `authMode !== "hub_oauth"`.
- **404 Not Found**: Server ID does not exist.
- **502 Bad Gateway**: Upstream OAuth metadata/DCR error or SSRF-blocked endpoint (`{ error: "..." }`, secrets redacted).

---

## 2. `GET /api/mcp-hub/oauth/callback`

Receives OAuth provider redirect with `?code=...&state=...` or `?error=...&error_description=...&state=...`.

### Behavior

1. Validates `state` against `mcpOAuthStates` (must exist, not expired, and atomically deleted on first read).
2. If provider returned `error`, marks error state and returns HTML notifying opener `{ type: "mcp_oauth_callback", serverId, ok: false, error }`.
3. Exchanges `code` using `@modelcontextprotocol/sdk` `auth(provider, { serverUrl, authorizationCode: code, fetchFn })`.
4. Persists encrypted `tokens` (`status = "connected"`), triggers `ensureConnected(serverId)` + `notifyToolsChanged(...)` (best-effort; token save succeeds even if initial tool refresh has a transient network hiccup).
5. Returns `200 OK` (or `400` on invalid/expired state) `text/html; charset=utf-8` with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`:
   - Posts `{ type: "mcp_oauth_callback", serverId, ok, status, error }` to `window.opener` (same-origin), `BroadcastChannel("mcp_oauth_callback")`, and `localStorage` key `"mcp_oauth_callback"`.
   - Never includes `access_token`, `refresh_token`, or `clientSecret`.
   - Auto-closes popup (`window.close()`).

---

## 3. `GET /api/mcp-hub/servers/[id]/oauth/status`

Returns the current masked OAuth metadata and live runtime status for polling/refresh.

### Response (200 OK)

```json
{
  "serverId": "uuid",
  "runtimeStatus": "connected",
  "toolCount": 18,
  "oauthMeta": {
    "mode": "hub_oauth",
    "status": "connected",
    "hasTokens": true,
    "hasRefreshToken": true,
    "hasClientSecret": false,
    "hasManualClient": false,
    "clientIdPreview": "cli…9f2a",
    "manualClient": null,
    "issuer": "https://auth.example.com",
    "scope": "mcp:read",
    "expiresAt": "2026-12-06T15:00:00.000Z",
    "lastRefreshedAt": "2026-12-06T14:00:00.000Z",
    "lastError": null
  }
}
```

---

## 4. `POST /api/mcp-hub/servers/[id]/oauth/disconnect`

Clears stored OAuth tokens, dynamic client registration, and pending states, closes active upstream client, and emits `notifyToolsChanged`.

### Request Body (optional JSON)

```json
{
  "clearManualClient": false
}
```

### Response (200 OK)

```json
{
  "ok": true,
  "oauthMeta": {
    "mode": "hub_oauth",
    "status": "unauthenticated",
    "hasTokens": false
  }
}
```

---

## 5. Server CRUD Extensions (`/api/mcp-hub/servers` & `/api/mcp-hub/servers/[id]`)

- `POST` / `PATCH` accept:
  - `config.authMode`: `"none" | "hub_oauth" | "direct_oauth"` (synced with `config.directOAuth` for backward compatibility).
  - `oauthManualClient`: `{ clientId, clientSecret?, scopes? }` (stored encrypted in `mcpOAuthTokens`; `clientSecret: ""` or `null` clears existing secret; omitted keeps existing secret).
- Validation rejects `config.authMode === "hub_oauth"` combined with `options.delegatedAuth.enabled === true` (`400 Bad Request`).
- `GET` responses attach `oauthMeta` to every server object (never raw credentials).
