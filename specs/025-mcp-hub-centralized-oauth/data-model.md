# Data Model — Phase 1

## Entities (tái dùng, không migration mới)

### mcpServers.config
- `authMode: "none" | "hub_oauth" | "direct_oauth"` (đã có).
- Auto-detect chỉ set `"hub_oauth"` cho http/sse, không đụng `direct_oauth`/stdio/builtin.

### mcpOAuthTokens (đã có, encrypted)
`{ clientInfo, tokens, codeVerifier, manualClient, status, lastError }`
- `status`: `pending | connected | needs_auth | disconnected | error`
- `lastError`: chỉ string redacted (không raw token).
- `manualClient`: `{ clientId, clientSecret }` fallback khi không DCR.

### mcpOAuthStates (đã có)
- one-time `state` + `codeVerifier` + `redirectUri` + `expiresAt`.

## Transition
```
none --probe 401/OAuth--> hub_oauth(needs_auth)
hub_oauth(needs_auth) --start--> pending --callback--> connected
connected --refresh fail/expired--> needs_auth (giữ token encrypted cũ, không xóa)
connected/needs_auth --disconnect--> disconnected (xóa token)
```
