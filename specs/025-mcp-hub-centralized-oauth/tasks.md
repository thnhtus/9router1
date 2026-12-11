# Tasks: Tập trung OAuth cho MCP trên Hub 9router1

**Input**: Design documents from `/specs/025-mcp-hub-centralized-oauth/`
**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/oauth-hub.md`

**Tests**: Có — spec yêu cầu verify được (SC-001..SC-004) và constitution Principle V bắt buộc evidence, nên mỗi story có test task viết trước.

**Organization**: Task nhóm theo user story để mỗi story implement/test độc lập.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: chạy song song được (file khác nhau, không phụ thuộc)
- **[Story]**: US1 / US2 / US3
- Path tuyệt đối tính từ repo root `/Users/thanhtu1/persona/9router1`

## Path Conventions

Single Next.js web app: `src/app/`, `src/lib/`, `tests/unit/`.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Xác nhận baseline trước khi sửa — không thêm dependency, không đổi schema.

- [x] T001 Chạy baseline test hiện có để biết điểm xuất phát: `cd tests && npx vitest run unit/mcp-oauth-provider.test.js unit/mcp-oauth-repo.test.js unit/mcp-server-probe.test.js unit/mcp-hub-integration.test.js` — ghi lại số pass/fail
- [x] T002 [P] Chạy lint baseline: `npx eslint src/lib/mcp/ src/app/api/mcp-hub/` — ghi lại lỗi sẵn có (nếu có) để không quy oan về feature
- [x] T003 [P] Xác nhận server đang chạy trên port 20128 (`lsof -nP -iTCP:20128 -sTCP:LISTEN`) — KHÔNG mở port mới

**Checkpoint**: Có baseline số liệu để so sánh sau khi implement.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Helper dùng chung cho cả 3 story. Không story nào bắt đầu trước khi xong phase này.

**⚠️ CRITICAL**: US1–US3 đều phụ thuộc T004–T006.

- [x] T004 Tạo helper nhận diện OAuth challenge (pure, dễ test) trong `src/lib/mcp/oauthProvider.js`: `isOAuthChallengeError(err)` — nhận diện `401`, `403 + invalid_token`, `McpOAuthRequiredError`, `WWW-Authenticate: Bearer`, message chứa `invalid_token`/`Unauthorized`. Trả `boolean`.
- [x] T005 [P] Tạo hàm build message hành động ổn định `buildOAuthRequiredMessage({ slug, name })` trong `src/lib/mcp/oauthProvider.js` — output cố định: `OAuth required for server "<slug>". Reconnect OAuth in Dashboard → MCP Hub.` (dùng cho assert test, theo `contracts/oauth-hub.md`)
- [x] T006 [P] Thêm repo helper `markServerHubOAuth(serverId, { status })` trong `src/lib/db/repos/mcpServersRepo.js` — persist `config.authMode = "hub_oauth"` idempotent qua `updateMcpServer`, KHÔNG đụng `direct_oauth`/`stdio`/`builtin`; trả server đã cập nhật.

**Checkpoint**: Helper sẵn sàng; US1 có thể bắt đầu.

---

## Phase 3: User Story 1 - Hub lo OAuth, Pi chỉ gọi tool (Priority: P1) 🎯 MVP

**Goal**: Server HTTP/SSE cần OAuth được **tự phát hiện** và tự chuyển sang `hub_oauth`; Pi gọi tool qua `/mcp` không cần biết OAuth.

**Independent Test**: Import một server HTTP cần OAuth (không set `authMode`) → probe/connect trả trạng thái cần OAuth + server được gán `hub_oauth`; gọi tool qua `/mcp` trả lỗi actionable thay vì lỗi thô.

### Tests for User Story 1 (viết trước, phải FAIL) ⚠️

- [x] T007 [P] [US1] Test auto-detect trong `tests/unit/mcp-server-probe.test.js`: server http `authMode=none`, `ensureConnected` ném lỗi 401 → kỳ vọng `{ ok:false, code:"oauth_required", needsOAuth:true }` và `deps.markHubOAuth` được gọi 1 lần. Thêm case: server `stdio` → KHÔNG gọi `markHubOAuth` (FR-009).
- [x] T008 [P] [US1] Test gateway trong `tests/unit/mcp-hub-integration.test.js`: `tools/call` tới server `hub_oauth` chưa có token → response `isError:true`, text chứa slug + `Reconnect OAuth in Dashboard` (FR-004).

### Implementation for User Story 1

- [x] T009 [US1] Sửa `src/lib/mcp/serverProbe.js`: bọc lỗi `ensureConnected`; nếu `isOAuthChallengeError(error)` và transport là `http`/`sse` và `authMode === "none"` → gọi `d.markHubOAuth(serverId)` (inject qua `deps`, mặc định = repo helper T006) rồi trả `{ ok:false, code:"oauth_required", needsOAuth:true, authMode:"hub_oauth", message }`. Không throw (Principle III). (FR-008, FR-009)
- [x] T010 [US1] Sửa `src/lib/mcp/hubManager.js` (`ensureConnected`): khi `authMode === "none"` + transport `http`/`sse` + catch lỗi OAuth challenge → gọi `markServerHubOAuth` + ném `McpOAuthRequiredError` với `buildOAuthRequiredMessage` (thay vì lỗi thô của SDK). Giữ nguyên nhánh `direct_oauth` hiện tại (không auto-đổi). (FR-001, FR-004, FR-008)
- [x] T011 [US1] Sửa `src/app/api/mcp-hub/servers/[id]/action/route.js`: action `test` trả thêm `needsOAuth`, `authMode` từ kết quả probe để UI hiện nút "Connect OAuth" ngay. (FR-002)
- [x] T012 [US1] Sửa `src/app/api/mcp-hub/servers/route.js` (POST) + `src/app/api/mcp-hub/servers/import/route.js`: sau khi tạo server http/sse với `authMode` mặc định, chạy detect best-effort (reuse `probeServerConnection`); nếu `needsOAuth` → trả `needsOAuthLogin: true` + `authMode: "hub_oauth"` trong payload (không throw, không tự mở browser). (FR-002, FR-008)

**Checkpoint**: US1 hoạt động độc lập — auto-detect + gán mode + gateway trả lỗi actionable.

---

## Phase 4: User Story 2 - Token hết hạn thì hub báo connect lại rõ ràng (Priority: P2)

**Goal**: Token hết hạn/bị thu hồi → `needs_auth` + thông điệp rõ; callback lặp lại không phá credential; refresh không chạy song song.

**Independent Test**: Giả lập token hết hạn → Pi nhận lỗi actionable; gọi callback 2 lần cùng `state` → lần 2 không xoá token đã lưu; 5 refresh đồng thời → chỉ 1 lần gọi upstream refresh.

### Tests for User Story 2 (viết trước, phải FAIL) ⚠️

- [x] T013 [P] [US2] Test single-flight trong `tests/unit/mcp-oauth-provider.test.js`: gọi `withRefreshLock(serverId, fn)` 5 lần đồng thời → `fn` chỉ chạy 1 lần, 5 promise resolve cùng kết quả. (FR-014, edge "concurrent refresh")
- [x] T014 [P] [US2] Test callback idempotent trong `tests/unit/mcp-oauth-provider.test.js`: `completeHubOAuthCallback` với `state` đã consume nhưng server đã `connected`/`hasTokens` → trả `ok:true`, KHÔNG xoá token. (FR-011, edge "double-submit")
- [x] T015 [P] [US2] Test needs-auth trong `tests/unit/mcp-hub-integration.test.js`: sau `handleUpstreamAuthFailure` → `status = "needs_auth"` và `lastError` chứa "Reconnect OAuth". (FR-006, FR-014)

### Implementation for User Story 2

- [x] T016 [US2] Sửa `src/lib/mcp/oauthProvider.js` → `completeHubOAuthCallback`: nếu `consumeOAuthState(state)` trả `null` thì tra `getMcpServerById` theo `state` không được (không có) → fallback: nếu request có `code` và không xác định được state, trả lỗi `Invalid or expired OAuth state`; nếu state đã bị consume nhưng token row của server đang `connected` + `hasTokens` → trả `{ ok:true, status:"connected", idempotent:true }`, KHÔNG ghi đè/xoá. (FR-011)
- [x] T017 [US2] Sửa `src/lib/mcp/hubManager.js` → `handleUpstreamAuthFailure`: mở rộng điều kiện nhận diện qua `isOAuthChallengeError(err)` (đã có T004) thay vì chỉ `/Unauthorized/i`; đảm bảo `clearOAuthTokens(..., { status:"needs_auth" })` + message từ `buildOAuthRequiredMessage`. (FR-004, FR-014)
- [x] T018 [US2] Rà `src/lib/mcp/oauthProvider.js` `invalidateCredentials`/`saveTokens`: xác nhận mọi đường refresh đều đi qua `withRefreshLock` khi gọi từ `hubManager` (đã có wrapper) — bổ sung wrapper cho đường `saveCodeVerifier` nếu thiếu; không đổi hành vi khi đã đúng. (FR-014)

**Checkpoint**: US1 + US2 độc lập hoạt động; US2 không phụ thuộc US1.

---

## Phase 5: User Story 3 - Bảo mật: Pi không bao giờ nhận raw token (Priority: P3)

**Goal**: Mọi phản hồi/lỗi mà Pi thấy không chứa access/refresh token; trạng thái hiển thị được mask.

**Independent Test**: Bơm token giả vào credential store → gọi tool qua gateway (cả nhánh lỗi) → assert response không chứa chuỗi token; `oauth/status` trả mask.

### Tests for User Story 3 (viết trước, phải FAIL) ⚠️

- [x] T019 [P] [US3] Test no-leak trong `tests/unit/mcp-hub-integration.test.js`: lưu token `"SECRET_ACCESS_TOKEN_1234567890"` vào `mcpOAuthTokens`, ép upstream lỗi → response gateway text KHÔNG chứa chuỗi đó. (FR-005, SC-003)
- [x] T020 [P] [US3] Test masking trong `tests/unit/mcp-oauth-repo.test.js`: `maskOAuthMeta(row)` không trả raw `access_token`/`client_secret`, chỉ `hasTokens`/`hasClientSecret`/preview đã mask. (FR-005)

### Implementation for User Story 3

- [x] T021 [US3] Sửa `src/lib/mcp/hubManager.js` → `profileSecrets`: đảm bảo nhánh `hub_oauth` lấy `getOAuthRedactionValues(serverId)` cho **mọi** server trong route map (kể cả khi `status=needs_auth` còn token cũ), để `redactSecretsInText` phủ nhánh lỗi. (FR-005)
- [x] T022 [US3] Sửa `src/app/api/mcp-hub/servers/[id]/oauth/status/route.js` nếu cần: xác nhận chỉ trả `oauthMeta` (đã mask) — không bổ sung field raw nào. (FR-005)

**Checkpoint**: Cả 3 story độc lập hoạt động.

---

## Phase 6: Polish & Cross-Cutting

- [x] T023 [P] Cập nhật copy UI trong `src/app/(dashboard)/dashboard/mcp-hub/components/ServerModal.js` và `ServerDetailDrawer.js`: nêu rõ "Hub tự xử lý OAuth — Pi chỉ cần gọi qua /mcp" (không đổi flow, chỉ text/help)
- [x] T024 [P] Cập nhật `specs/025-mcp-hub-centralized-oauth/checklists/requirements.md` nếu có checklist item chuyển trạng thái sau khi verify
- [x] T025 Chạy full verify theo `quickstart.md`: eslint changed files + vitest 4 file + `node tests/__baseline__/verify-no-regression.mjs`
- [x] T026 Live check trên port 20128: `curl -sS -X POST http://127.0.0.1:20128/mcp -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'` — ghi HTTP status + body rút gọn
- [x] T027 Viết handoff report: tách rõ "đã verify (số test, eslint exit, HTTP status)" và "chưa verify (lý do)" theo Principle V

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: chạy ngay, không phụ thuộc
- **Phase 2 (Foundational)**: sau Phase 1 — **BLOCKS toàn bộ US1–US3**
- **Phase 3 (US1)**, **Phase 4 (US2)**, **Phase 5 (US3)**: sau Phase 2, có thể song song
- **Phase 6 (Polish)**: sau khi các story mong muốn xong

### Within Each Story

Tests (T007/T008, T013–T015, T019/T020) viết trước và phải **FAIL** trước khi implement.

### Parallel Opportunities

- T002/T003 song song
- T005/T006 song song (khác file)
- T007/T008 song song (khác file)
- T013/T014/T015 song song (T013+T014 cùng file `mcp-oauth-provider.test.js` → thực tế chạy tuần tự trong cùng file; T015 file khác → song song)
- T019/T020 song song
- T023/T024 song song

### Cross-story

US1, US2, US3 không phụ thuộc nhau về code path (khác hàm/nhánh), nhưng cùng chạm `hubManager.js` (T010, T017, T021) → nếu làm song song phải tuần tự hoá theo file `hubManager.js` để tránh conflict.

---

## Implementation Strategy

### MVP First (US1)

1. Phase 1 → Phase 2
2. Phase 3 (US1): auto-detect + gán `hub_oauth` + lỗi actionable
3. **STOP & VALIDATE**: chạy T007/T008, eslint, live `curl`
4. Đây là giá trị cốt lõi: server OAuth import vào là dùng được

### Incremental

1. + US2 → refresh/reauth/callback idempotent
2. + US3 → no-leak
3. + Phase 6 → verify & handoff

---

## Notes

- Không thêm dependency, không thêm bảng DB (đúng Constitution IV)
- Không mở port mới — dùng 20128 nếu đang chạy (Constitution V)
- `direct_oauth` giữ nguyên hành vi chặn trong hub (ngoài phạm vi, không auto-migrate)
- Mọi thay đổi message phải khớp `contracts/oauth-hub.md` để test assert ổn định
