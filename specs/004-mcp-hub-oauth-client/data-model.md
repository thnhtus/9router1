# Data Model: Built-in MCP Hub OAuth Client

**Feature**: `004-mcp-hub-oauth-client`  
**Schema Version**: `10` → `11` (`src/lib/db/schema.js`)

## 1. SQLite Tables

### `mcpOAuthTokens`

Stores encrypted OAuth credentials and non-secret connection status per MCP server (`1:1` with `mcpServers.id`).

| Column | Type | Constraints | Description |
| --- | --- | --- | --- |
| `serverId` | `TEXT` | `PRIMARY KEY` | References `mcpServers.id` |
| `credentialsEncrypted` | `TEXT` | nullable | AES-256-GCM JSON blob (`v1:<iv>:<tag>:<cipher>`) |
| `status` | `TEXT` | `NOT NULL DEFAULT 'unauthenticated'` | `unauthenticated \| pending \| connected \| needs_auth \| error` |
| `issuer` | `TEXT` | nullable | Pinned OAuth issuer URL from SDK |
| `scope` | `TEXT` | nullable | Space-separated granted or configured scopes |
| `expiresAt` | `TEXT` | nullable | ISO-8601 access token expiry timestamp (if `expires_in` provided) |
| `lastRefreshedAt` | `TEXT` | nullable | ISO-8601 timestamp of last successful token exchange/refresh |
| `lastError` | `TEXT` | nullable | Redacted human-readable error when `needs_auth` or `error` |
| `updatedAt` | `TEXT` | `NOT NULL` | ISO-8601 timestamp |

Index: `CREATE INDEX IF NOT EXISTS idx_moauth_status ON mcpOAuthTokens(status)`

#### Encrypted Payload (`credentialsEncrypted`)

```json
{
  "tokens": {
    "access_token": "string",
    "token_type": "Bearer",
    "expires_in": 3600,
    "refresh_token": "string",
    "scope": "read write",
    "issuer": "https://auth.example.com"
  },
  "clientInfo": {
    "client_id": "string",
    "client_secret": "string",
    "issuer": "https://auth.example.com"
  },
  "manualClient": {
    "clientId": "string",
    "clientSecret": "string",
    "scopes": "read write"
  }
}
```

### `mcpOAuthStates`

Ephemeral single-use PKCE authorization state with 10-minute TTL.

| Column | Type | Constraints | Description |
| --- | --- | --- | --- |
| `state` | `TEXT` | `PRIMARY KEY` | 32-byte URL-safe random token (`base64url`) |
| `serverId` | `TEXT` | `NOT NULL` | Target `mcpServers.id` |
| `codeVerifierEncrypted` | `TEXT` | `NOT NULL` | AES-256-GCM encrypted PKCE `code_verifier` |
| `redirectUri` | `TEXT` | `NOT NULL` | Exact `redirect_uri` sent in `/authorize` |
| `createdAt` | `TEXT` | `NOT NULL` | ISO-8601 timestamp |
| `expiresAt` | `TEXT` | `NOT NULL` | ISO-8601 expiry (`createdAt + 10 minutes`) |

Index: `CREATE INDEX IF NOT EXISTS idx_moauth_state_exp ON mcpOAuthStates(expiresAt)`

## 2. `mcpServers.config` Auth Mode Resolution

| `config.authMode` | Legacy `config.directOAuth` | Effective Auth Mode | Behavior |
| --- | --- | --- | --- |
| `"hub_oauth"` | `false` / omitted | `"hub_oauth"` | Hub manages OAuth; works in Code Mode & harnesses via Hub |
| `"direct_oauth"` | `true` | `"direct_oauth"` | Harness-direct OAuth; Hub refuses connect; `harnessSync` pushes directly |
| `"none"` | `false` / omitted | `"none"` | Standard static headers / stdio / builtin |
| omitted | `true` | `"direct_oauth"` | Backward-compatible legacy Direct OAuth |
| omitted | `false` / omitted | `"none"` | Backward-compatible standard server |

Helper `resolveServerAuthMode(config)` normalizes this in one place so all repos, `hubManager`, `harnessSync`, and UI components agree.

## 3. Client-Safe DTO (`oauthMeta`)

Returned on `GET /api/mcp-hub/servers`, `GET /api/mcp-hub/servers/[id]`, and `GET /api/mcp-hub/servers/[id]/oauth/status`. Never contains raw tokens, `clientSecret`, or `codeVerifier`.

```json
{
  "mode": "hub_oauth",
  "status": "connected",
  "hasTokens": true,
  "hasRefreshToken": true,
  "hasClientSecret": true,
  "hasManualClient": false,
  "clientIdPreview": "cli…9f2a",
  "manualClient": {
    "clientId": "my-client-id",
    "hasClientSecret": true,
    "clientSecretPreview": "sec…8a1b",
    "scopes": "mcp:read mcp:write"
  },
  "issuer": "https://auth.example.com",
  "scope": "mcp:read mcp:write",
  "expiresAt": "2026-12-06T15:00:00.000Z",
  "lastRefreshedAt": "2026-12-06T14:00:00.000Z",
  "lastError": null
}
```

## 4. OAuth Status State Machine

| From | Event | To | Side Effects |
| --- | --- | --- | --- |
| `unauthenticated` / `needs_auth` / `error` | `POST /oauth/start` | `pending` | Saves `mcpOAuthStates` row; keeps `manualClient` / `clientInfo` |
| `pending` | `GET /oauth/callback` succeeds | `connected` | Consumes `state`, encrypts & saves `tokens`, connects `UpstreamMcpClient`, refreshes tools |
| `pending` | `GET /oauth/callback` error/denied | `error` (or previous) | Consumes `state`, records redacted `lastError` |
| `connected` | Token expired + refresh succeeds | `connected` | Single-flight refresh, saves rotated `tokens`, updates `expiresAt` & `lastRefreshedAt` |
| `connected` | Token expired / 401 + refresh fails | `needs_auth` | Clears `tokens` (keeps `clientInfo`/`manualClient`), records `lastError`, closes client |
| any | `POST /oauth/disconnect` | `unauthenticated` | Deletes `tokens`, `clientInfo`, `mcpOAuthStates`; keeps `manualClient` if configured (or clears if requested), closes client |
