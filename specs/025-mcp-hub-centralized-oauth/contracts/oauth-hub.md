# Contracts — OAuth Hub (Phase 1)

## Behavioral
- `POST /api/mcp-hub/servers` + `import`: sau create, probe best-effort; nếu OAuth bắt buộc → set `hub_oauth` + trả `needsOAuthLogin=true`.
- `POST /api/mcp-hub/servers/:id/action`: gặp 401 trên server http/sse `authMode=none` → chuyển `hub_oauth` (persist) + trả actionable error (không mở popup).
- `POST .../oauth/start`: nhận `manualClient`; trả `authorizationUrl` để UI tự mở popup.
- `GET .../oauth/callback`: idempotent với state đã consume nhưng token connected; không ghi đè token.
- Gateway `/mcp` (Pi): lỗi OAuth → `handleUpstreamAuthFailure` → text actionable, không chứa token.

## Chuẩn lỗi actionable (dùng cho assert test)
Message xác định: `OAuth required for server "<slug>". Reconnect OAuth in Dashboard → MCP Hub.`
