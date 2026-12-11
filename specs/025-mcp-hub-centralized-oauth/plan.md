# Implementation Plan: Centralized MCP OAuth on 9router1 Hub

**Branch**: `025-mcp-hub-centralized-oauth` | **Date**: 2026-12-11 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `/specs/025-mcp-hub-centralized-oauth/spec.md`

## Summary

Mục tiêu: Pi (và mọi MCP client) chỉ cần gọi tool qua MCP Hub 9router1; OAuth của upstream MCP server do hub tự xử lý trọn vòng (detect → authorize PKCE+state → lưu token mã hóa → refresh single-flight → báo reconnect khi hết hạn). Hạ tầng lõi **đã có** (`src/lib/mcp/oauthProvider.js`, `src/lib/db/repos/mcpOAuthRepo.js`, routes start/callback/status/disconnect, `hubManager.ensureConnected` gắn `hub_oauth`). Plan tập trung vào các khe hở còn lại để đạt đủ FR-001..FR-014: (1) tự phát hiện server HTTP/SSE cần OAuth và tự gán `authMode=hub_oauth`, (2) đảm bảo luồng connect/reconnect dùng manual client fallback + idempotent callback, (3) bảo đảm thông báo lỗi actionable cho Pi và không rò rỉ token, (4) test/verify bằng vitest + lint + gọi thật trên port đang chạy.

## Technical Context

**Language/Version**: Node.js ≥22.5, Next.js 16.5 (App Router), React 19, ESM (`"type":"module"`)
**Primary Dependencies**: `@modelcontextprotocol/sdk` (`client/auth.js`, `StreamableHTTPClientTransport`, `SSEClientTransport`), `crypto` (PKCE/state), Next Route Handlers, local DB driver (`src/lib/db/driver.js` fallback chain)
**Storage**: SQLite qua `src/lib/db/index.js`; repo `src/lib/db/repos/mcpOAuthRepo.js` (bảng `mcpOAuthTokens`, `mcpOAuthStates`) + `mcpServersRepo.js` (config/authMode). Không thêm bảng mới.
**Testing**: `cd tests && npx vitest run <path>` (KHÔNG dùng script `test` unix-only). Lint: `npx eslint .` trên file đã đổi. Baseline regression: `node tests/__baseline__/verify-no-regression.mjs` khi chạm logic nhạy cảm.
**Target Platform**: Next.js server (nodejs runtime) phục vụ dashboard `/dashboard/mcp-hub` + MCP gateway `/mcp` (rewrite → `/api/mcp-gateway/[profile]`).
**Project Type**: Web app (monorepo single package, `src/app` + `src/lib`).
**Performance Goals**: detect OAuth không làm treo request thêm >2s khi gọi tool; trả lỗi "reconnect OAuth" trong <2s (SC-002); không double-refresh (single-flight lock đã có).
**Constraints**: Fail-open cho mutator (III); không hardcode provider/model (IV); không log/lộ token (V/Platform); không đọc `.env*`; không mở server port mới (dùng 20128 nếu đang chạy); reuse current auth posture (`dynamic="force-dynamic"`).
**Scale/Scope**: ~10-40 MCP servers đăng ký/hub; 1 OAuth connection / server (FR-012); đồng thời vài client (Pi, Claude, Codex) gọi qua gateway.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine**: PASS. Chỉ chạm `src/app/api/mcp-hub/*`, `src/lib/mcp/*`, `src/lib/db/repos/*`, `src/app/(dashboard)/dashboard/mcp-hub/*`. Không import từ `open-sse/` vào app và không chạm `open-sse/` (không đổi format/provider routing).
- **II. Format Fidelity Through Translators**: N/A (không có chuyển đổi format message). Không vi phạm.
- **III. Fail-Open, Degrade Gracefully**: PASS. Auto-detect OAuth chạy ở đường "connect/test" (không phải mutator request body). Mọi nhánh lỗi trả trạng thái rõ (`needs_auth`/error message) và không throw làm chết gateway; refresh đã single-flight (`withRefreshLock`) và fail-open thành `McpOAuthRequiredError` có hướng dẫn reconnect. Không thêm retry vô hạn.
- **IV. Config-Driven, Never Hardcoded**: PASS. Không sửa registry/provider models. Auth mode dùng `resolveServerAuthMode`/config; không hardcode tên provider.
- **V. Evidence-Verified Change**: PASS (bắt buộc ở handoff). Sẽ chạy vitest đích danh + eslint file đổi + probe thật `/mcp` + flow OAuth status trên port đang chạy; báo riêng "đã verify" / "chưa verify".

**Gate result (pre-Phase 0): PASS — không có violation.**

**Gate result (post-Phase 1, re-check): PASS — không có violation.** Thiết kế cuối cùng không thêm dependency, không thêm bảng DB, không chạm `open-sse/`, không hardcode provider, không log token. Auto-detect chạy ở đường probe/connect và fail-open (trả trạng thái thay vì throw), nên vẫn giữ Principle III.

## Project Structure

### Documentation (this feature)

```text
specs/025-mcp-hub-centralized-oauth/
├── plan.md              # This file
├── research.md          # Phase 0: quyết định kỹ thuật + gap analysis
├── data-model.md        # Phase 1: entity/state (tái dùng bảng hiện có)
├── quickstart.md        # Phase 1: cách verify end-to-end
├── contracts/           # Phase 1: contract cho endpoint/behavior
│   └── oauth-hub.md
└── tasks.md             # Phase 2 (/speckit.tasks - KHÔNG tạo ở bước này)
```

### Source Code (repository root)

```text
src/
├── app/
│   ├── api/mcp-hub/
│   │   ├── oauth/callback/route.js                 # (có) hoàn tất callback + notify/restart
│   │   └── servers/
│   │       ├── route.js                            # (có) POST create + auto-connect
│   │       ├── import/route.js                     # (có) import JSON
│   │       └── [id]/
│   │           ├── route.js                        # (có) PATCH/DELETE
│   │           ├── action/route.js                 # (có) probe/connect
│   │           └── oauth/
│   │               ├── start/route.js              # (có) start PKCE flow
│   │               ├── status/route.js             # (có) read status (masked)
│   │               └── disconnect/route.js         # (có) clear tokens
│   ├── api/mcp-gateway/[profile]/route.js          # (có) MCP endpoint Pi gọi vào
│   └── (dashboard)/dashboard/mcp-hub/
│       ├── McpHubClient.js                         # (có) UI connect/disconnect
│       └── components/ServerModal.js               # (có) chọn authMode + manual client
├── lib/
│   ├── mcp/
│   │   ├── oauthProvider.js                        # (có) PKCE/state/refresh single-flight
│   │   ├── hubManager.js                           # (có) ensureConnected + route call + auth fail handling
│   │   ├── serverProbe.js                          # (có) probe connect/list tools
│   │   └── upstreamClient.js                       # (có) transport + SSRF-guarded fetch
│   └── db/repos/
│       ├── mcpOAuthRepo.js                         # (có) encrypted tokens/states
│       └── mcpServersRepo.js                       # (có) resolveServerAuthMode/mask

tests/unit/
├── mcp-oauth-provider.test.js                      # (có) mở rộng case detect/refresh/idempotent
├── mcp-oauth-repo.test.js                          # (có)
├── mcp-server-probe.test.js                        # (có) mở rộng case auto-detect 401
└── mcp-hub-integration.test.js                     # (có) mở rộng case Pi-call-via-gateway
```

**Structure Decision**: Single Next.js web app hiện có. Tái dùng toàn bộ module OAuth/MCP Hub đã có; chỉ bổ sung logic detect + siết lỗi/UX + test. Không tạo project mới, không thêm dependency.

## Phase 0 — Research (output: `research.md`)

1. **Inventory & gap** (đã xác nhận bằng đọc code): hạ tầng sẵn có = `oauthProvider` (PKCE S256, state one-time, refresh lock, manual client, redaction), `mcpOAuthRepo` (encrypt/mask), `hubManager` (gắn provider khi `hub_oauth`, chặn `direct_oauth`, handle `OAUTH_REAUTH_REQUIRED`), 4 OAuth routes, `serverProbe`, UI `ServerModal`/`ServerDetailDrawer`. 
2. **Gaps cần chốt trong plan**:
   - FR-008 (auto-detect): hiện `createMcpServer`/`import` mặc định `authMode="none"` (`resolveServerAuthMode`), probe trả lỗi thô khi gặp 401/OAuth. Cần cơ chế detect (probe thấy 401 + endpoint hỗ trợ OAuth / SDK báo OAuth) → đề xuất chuyển server sang `hub_oauth` (hoặc trả tín hiệu `needs_oauth`) mà KHÔNG tự mở browser.
   - FR-004/SC-002: chuẩn hoá thông điệp lỗi trả về gateway/tool result để luôn actionable ("Reconnect OAuth in Dashboard → MCP Hub") và không lộ token.
   - FR-013: đã có `manualClient` trong repo/provider/start route — xác nhận end-to-end + UI expose.
   - FR-014/edge "concurrent refresh": đã có `withRefreshLock` — cần test chứng minh không refresh song song.
   - FR-011 edge double callback: `consumeOAuthState` đã one-time — cần test idempotent/không xoá token đã lưu.
3. **Quyết định**:
   - Detect bằng tín hiệu từ lần connect/probe đầu tiên: nếu transport http/sse và lỗi là 401/`Unauthorized`/`McpOAuthRequiredError` hoặc có OAuth metadata khả dụng → đánh dấu `hub_oauth` + `status needs_auth`, KHÔNG tự redirect (tránh mở popup ngoài ý người dùng). (Tuân III: fail-open, không throw vỡ flow.)
   - Không auto-migrate ngầm server đang có header/env đang hoạt động (`authMode none` + connect OK) — chỉ detect khi connect thất bại vì auth hoặc khi user chọn "Auto".
   - Token refresh chỉ qua `withRefreshLock`; mọi lỗi refresh → `clearOAuthTokens`/`markNeedsAuth` + ném `McpOAuthRequiredError` (đã có) → hubManager trả text actionable.
   - Callback double-submit: state consume là atomic một lần; nếu state đã dùng mà server đã `connected` với tokens → trả OK idempotent; nếu không → lỗi rõ ràng, không xoá token hiện hữu.

## Phase 1 — Design & Contracts (outputs: `data-model.md`, `contracts/*`, `quickstart.md`)

### Data model (tái dùng, không migration mới)
- `mcpServers.config.authMode`: `"none" | "hub_oauth" | "direct_oauth"` (đã có). Auto-detect chỉ set `"hub_oauth"` cho http/sse.
- `mcpServers.config.oauthAutoDetected?: boolean` (tùy chọn, chỉ metadata) — chỉ thêm nếu cần hiển thị UI; mặc định bỏ qua để tránh mở rộng schema không cần thiết.
- `mcpOAuthTokens` (đã có, encrypted): `{clientInfo, tokens, codeVerifier, manualClient}` + `status` (`pending|connected|needs_auth|disconnected|error`) + `lastError` (redacted). Không lưu raw token ngoài blob mã hóa.
- `mcpOAuthStates` (đã có): one-time state + codeVerifier + redirectUri + expiresAt.

### Contracts (behavioral)
- `POST /api/mcp-hub/servers` & `POST /api/mcp-hub/servers/import`: giữ hành vi hiện tại; thêm bước post-create/probe-best-effort: nếu connect/probe phát hiện OAuth bắt buộc → set `hub_oauth` + trả `needsOAuthLogin=true` + `authMode` trong response (đã có field) để UI hiện nút Connect OAuth.
- `POST /api/mcp-hub/servers/:id/action` (probe/connect): khi gặp 401/OAuth-required trên server http/sse `authMode=none` → chuyển `hub_oauth` (persist) + trả lỗi actionable "OAuth required — click Connect OAuth in MCP Hub" (không mở popup). Khi `hub_oauth` thiếu token → `McpOAuthRequiredError` (đã có).
- `POST /api/mcp-hub/servers/:id/oauth/start`: chấp nhận `manualClient` (đã có); trả `authorizationUrl` để UI tự mở popup (giữ contract hiện tại).
- `GET /api/mcp-hub/oauth/callback`: idempotent với state đã consume nhưng token đã connected; không xóa token đang có.
- Gateway `/mcp` (Pi gọi): mọi lỗi OAuth đi qua `handleUpstreamAuthFailure` → response text có hướng dẫn reconnect, KHÔNG chứa token/secret (đã redact qua `profileSecrets`/`redactSecretsInText`).

### Implementation slices (để /speckit.tasks bẻ nhỏ)

1. **Auto-detect & mode transition (FR-001, FR-008, FR-009)**
   - Thêm helper nhỏ trong `src/lib/mcp/oauthProvider.js` hoặc `serverProbe.js`: `isOAuthChallengeError(err)` (401/invalid_token/OAUTH_REAUTH_REQUIRED) và `detectOAuthSupport(serverRecord)` (HEAD/GET probe an toàn bằng SSRF-guarded fetch, chỉ khi http/sse).
   - Trong `hubManager.ensureConnected`/`serverProbe`/action route: khi http/sse + `authMode=none` + lỗi là OAuth challenge → cập nhật server sang `hub_oauth` (persist qua repo) và ném/return `McpOAuthRequiredError` actionable. Không auto-detect cho stdio/builtin.
   - Không override khi user đã set `direct_oauth` hoặc server có header/env hoạt động.

2. **Callback/idempotency & manual-client UX (FR-002, FR-010, FR-011, FR-013)**
   - `completeHubOAuthCallback`: nếu `consumeOAuthState` null nhưng token row đã `connected` cho cùng server và có `hasTokens` → trả kết quả idempotent OK (không ghi đè, không xóa). Nếu không thì lỗi state invalid/expired như hiện tại.
   - Giữ manual client path (`updateOAuthManualClient` + start route body) — verify UI đang gửi `manualClient` (ServerModal đã có field); chỉ chỉnh nếu thiếu wiring.

3. **Pi-facing error clarity & no-leak (FR-004, FR-005, FR-006, FR-007, FR-014)**
   - Chuẩn hoá message `McpOAuthRequiredError`/`handleUpstreamAuthFailure` thành một chuỗi hành động ổn định (dùng cho assert test): chứa "Reconnect OAuth in Dashboard → MCP Hub" và server slug; tuyệt đối không kèm token.
   - Đảm bảo `profileSecrets`/`getOAuthRedactionValues` bao phủ mọi đường trả lỗi (gateway đã redact; bổ sung test).
   - Xác nhận `withRefreshLock` bao quanh `saveTokens`/`invalidateCredentials` (đã có) — thêm test đồng thời.

4. **Tests (vitest, đích danh)**
   - Mở rộng `tests/unit/mcp-oauth-provider.test.js`: state hết hạn/bị dùng lại/idempotent callback; refresh lock không chạy song song.
   - Mở rộng `tests/unit/mcp-server-probe.test.js`: probe gặp 401 trên http server authMode=none → trả needs_oauth (hoặc chuyển mode) không crash.
   - Mở rộng `tests/unit/mcp-hub-integration.test.js` (hoặc thêm `mcp-hub-oauth-gateway.test.js`): tool call qua gateway với server `hub_oauth` không token → lỗi actionable; sau khi có token (mock provider) → gọi thành công; response không chứa token.
   - Giữ test hiện có xanh: `mcp-oauth-repo.test.js`, `mcp-oauth-codemode-e2e.test.js` (chỉ chạy nếu liên quan).

5. **Docs/UX nhỏ (không bắt buộc code lớn)**
   - Cập nhật text trong `ServerModal`/`ServerDetailDrawer` để nêu rõ "Hub sẽ tự xử lý OAuth; Pi chỉ cần gọi qua /mcp" (nếu đang mơ hồ). Không đổi flow.

## Phase 2 — Task Planning Approach (handoff cho /speckit.tasks)

- Tạo tasks theo story: US1 (P1) = detect + connect + gateway dùng token; US2 = refresh/reauth actionable; US3 = redaction/no-leak.
- Mỗi task ghi rõ file đích và command verify. Ưu tiên thay đổi nhỏ, tái dùng module có sẵn.
- Không tạo `tasks.md` trong bước plan này.

## Verification Plan (evidence bắt buộc khi implement)

Chạy trên port đang có (20128). Không mở port mới.

```bash
# lint (changed files)
npx eslint src/lib/mcp/oauthProvider.js src/lib/mcp/hubManager.js src/lib/mcp/serverProbe.js src/lib/db/repos/mcpServersRepo.js src/app/api/mcp-hub/servers/[id]/action/route.js src/app/api/mcp-hub/oauth/callback/route.js

# unit tests đích danh
cd tests && npx vitest run unit/mcp-oauth-provider.test.js unit/mcp-oauth-repo.test.js unit/mcp-server-probe.test.js unit/mcp-hub-integration.test.js

# (nếu chạm baseline-sensitive) regression check
node tests/__baseline__/verify-no-regression.mjs

# live (server đã chạy :20128) — xác nhận gateway trả lỗi actionable khi chưa OAuth
curl -sS -X POST http://127.0.0.1:20128/mcp -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | head -c 400
```

Ghi nhận trong handoff: số test pass/fail, exit code eslint, HTTP status/body rút gọn. Nếu không chạy được lệnh nào → ghi `NOT VERIFIED` + lý do.

## Risks & Mitigations

- **False-positive detect (401 do API key sai, không phải OAuth)**: chỉ auto-chuyển sang `hub_oauth` khi có tín hiệu OAuth (WWW-Authenticate Bearer/oauth metadata/SDK oauth flow) hoặc khi user xác nhận; luôn cho phép override về `none`/manual headers (FR-009).
- **Provider không hỗ trợ DCR/PKCE**: giữ manual clientId/secret fallback (FR-013); báo lỗi rõ, không hạ cấp bảo mật im lặng.
- **Token leak qua log/error**: chỉ lưu encrypted; mọi hiển thị qua `maskOAuthMeta`/`getOAuthRedactionValues`; test assert không có token string.
- **Race refresh**: `withRefreshLock` + test concurrency.
- **Không mở browser từ Pi/gateway**: gateway chỉ trả lỗi actionable; OAuth start chỉ do user bấm ở dashboard.

## Complexity Tracking

> Không có vi phạm Constitution.

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| (none) | — | — |
