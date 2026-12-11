# Quickstart — Verify End-to-End (Phase 1)

1. `cd /Users/thanhtu1/persona/9router1`
2. Van: `cd tests && npx vitest run unit/mcp-oauth-provider.test.js unit/mcp-server-probe.test.js unit/mcp-hub-integration.test.js`
3. Lint: `npx eslint src/lib/mcp/oauthProvider.js src/lib/mcp/hubManager.js src/lib/mcp/serverProbe.js`
4. Live (server đang chạy :20128):
   `curl -sS -X POST http://127.0.0.1:20128/mcp -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | head -c 400`
   Kỳ vọng: lỗi actionable, không mở browser, không token.
