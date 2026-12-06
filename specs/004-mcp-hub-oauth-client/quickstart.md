# Quickstart & Verification Guide: MCP Hub OAuth Client

**Feature**: `004-mcp-hub-oauth-client`

## 1. Automated Tests

Run all MCP OAuth and Code Mode unit/integration tests (uses local in-process mock OAuth 2.1 + MCP HTTP server, no external network required):

```bash
npx vitest run -c tests/vitest.config.js tests/unit/mcp-oauth-*.test.js tests/unit/code-mode-*.test.js
```

## 2. Lint & Build Verification

```bash
npx eslint src/lib/mcp/ src/lib/db/ src/dashboardGuard.js src/app/api/mcp-hub/ src/app/\(dashboard\)/dashboard/mcp-hub/
npm run build
```

## 3. Live Verification on Running Server (`:20128`)

> Per `AGENTS.md` and Constitution Principle V, test against the already-running instance on port `20128`; do not start a second server.

1. Open `http://127.0.0.1:20128/dashboard/mcp-hub`.
2. Click **Add Server** → choose HTTP/SSE transport → select **Hub OAuth** (or add an OAuth server via **AI Add** where Hub OAuth is now the default).
3. Click **Connect OAuth**:
   - Verify a popup opens to the provider's `/authorize` URL with `redirect_uri=http://127.0.0.1:20128/api/mcp-hub/oauth/callback` (or active origin).
   - Complete login; verify the popup closes automatically and the server card updates to **Connected** with its discovered tool count.
4. Enable **Code Mode** on a profile containing that server:
   - Call `9router__get_code_api` via `/mcp` → verify the OAuth server's namespace and typed tools appear.
   - Call `9router__run_code` calling `await mcp.<slug>.<tool>(...)` → verify tool execution succeeds and no `access_token` / `refresh_token` appears in logs or output.
5. Test failure isolation:
   - Click **Disconnect OAuth** (or simulate an invalid token) → verify status becomes `unauthenticated` / `needs_auth`, other servers in the same profile still work in `9router__run_code`, and clicking **Reconnect OAuth** restores connectivity.
