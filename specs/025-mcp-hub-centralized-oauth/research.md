# Research — Phase 0 (MCP Hub Centralized OAuth)

## Câu hỏi đã trả lời bằng đọc code
- Hạ tầng OAuth lõi **đã có** (không phải xây mới): `src/lib/mcp/oauthProvider.js` (352 dòng) cung cấp PKCE S256, state one-time, refresh single-flight lock (`withRefreshLock`), manual client, redaction. `src/lib/db/repos/mcpOAuthRepo.js` lưu token encrypt + trạng thái. `hubManager.js` có `resolveServerAuthMode`/`ensureConnected`/`handleUpstreamAuthFailure`.
- 4 route OAuth đã tồn tại: `servers/:id/oauth/{start,status,disconnect}` + `oauth/callback`.
- Pi gọi qua gateway `POST /mcp` → `src/app/api/mcp-gateway/[profile]/route.js` → `hubManager.callTool` → `ensureConnected` → upstream hoặc token.
- UI `ServerModal` đã có selector `authMode` + field `clientId/clientSecret` (manual client).

## Gap analysis đối chiếu FR
| FR | Trạng thái | Gap |
|----|-----------|-----|
| FR-001 hub giữ token | ✅ có | — |
| FR-002 login qua dashboard | ✅ có | — |
| FR-003 1 user — 1 token | ✅ có (mặc định) | — |
| FR-004 expired/403 → thông báo rõ | 🟡 | message chưa chuẩn hoá cho client (Pi) |
| FR-005 token không rò | 🟡 | cần test assert khép kín |
| FR-006 refresh single-flight | ✅ có | cần test concurrency |
| FR-007 không refresh đồng thời | 🟡 | cần test |
| FR-008 auto-detect server cần OAuth | ❌ **THIẾU** | probe/connect mặc định `authMode=none`, gặp 401 trả lỗi thô |
| FR-009 override thủ công | 🟡 | `direct_oauth` chưa delegate hẳn; cần allow-set `none` |
| FR-010 callback idempotent | 🟡 | cần test double-submit |
| FR-011 không re-auth khi đã có token | 🟡 | cần test |
| FR-012 1 connection/server | ✅ có | — |
| FR-013 manual client fallback | ✅ có | verify wiring UI |
| FR-014 upstream không DCR | ✅ | qua manual client |

## Quyết định kỹ thuật
1. **Detect** = tín hiệu từ lần connect/probe đầu: nếu transport `http`/`sse` và lỗi là OAuth challenge (`401`/`invalid_token`/`McpOAuthRequiredError`/`WWW-Authenticate: Bearer`) → set `hub_oauth` + `status=needs_auth`, **KHÔNG tự mở browser**. (Tuân III: fail-open.)
2. Không auto-migrate server đang hoạt động bằng header/env (`authMode=none` + connect OK).
3. Refresh chỉ qua `withRefreshLock`; lỗi refresh → `markNeedsAuth` + ném `McpOAuthRequiredError`.
4. Callback state là atomic one-time; nếu state đã dùng nhưng token row `connected` → trả OK idempotent; không xóa token đang có.
