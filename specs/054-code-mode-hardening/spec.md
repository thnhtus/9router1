# Feature Specification: Code Mode Hardening & Contract Alignment

**Feature Branch**: `054-code-mode-hardening`

**Created**: 2026-12-30

**Status**: Draft

**Input**: User description: "Khắc phục các vấn đề kỹ thuật và rủi ro bảo mật phát hiện khi đánh giá Code Mode hiện tại (contract mismatch `mcp.listTools()`, mâu thuẫn mặc định `TRUST_LOCAL` / VM fallback, cache key yếu của `buildProfileApi()`, chênh lệch 760 vs 755 tools, xử lý fallback `tsStrip.js`, và contract tests)."

## Context & Verified Baseline

Qua kiểm tra trực tiếp trên server đang chạy (`http://127.0.0.1:20128`, PID `61574`) và audit mã nguồn `src/lib/mcp/codeMode/` (ngày 2026-12-30):

- **Hiện trạng hoạt động**: 7/7 file unit test Code Mode xanh (72/72 tests), `9router__get_code_api` và `9router__run_code` chạy ổn định trên QuickJS sandbox, gọi tool qua namespace và escape hatch `mcp.call()` thành công, lỗi runtime được trả về đúng dạng `[RUNTIME_ERROR]`.
- **Các lỗi/rủi ro đã xác minh**:
  1. **Contract mismatch `mcp.listTools()`**: [apiGenerator.js](../../src/lib/mcp/codeMode/apiGenerator.js) khai báo `Promise<Array<{ name: string; description?: string }>>`, nhưng cả 3 sandbox backend ([quickjsChildSource.js](../../src/lib/mcp/codeMode/quickjsChildSource.js), [isolatedVmBackend.js](../../src/lib/mcp/codeMode/backends/isolatedVmBackend.js), [sandboxWorkerSource.js](../../src/lib/mcp/codeMode/sandboxWorkerSource.js)) thực tế trả về `string[]`. Code agent viết theo `.d.ts` (`tools.map(t => t.name)`) nhận `[null, null, null]`.
  2. **Mâu thuẫn `TRUST_LOCAL` (fail-open security risk)**: [limits.js](../../src/lib/mcp/codeMode/limits.js) xuất `TRUST_LOCAL = process.env.MCP_CODE_MODE_TRUST_LOCAL === "1"` (mặc định `false`, chưa được dùng), trong khi [index.js](../../src/lib/mcp/codeMode/index.js) tính `const allowVm = process.env.MCP_CODE_MODE_TRUST_LOCAL !== "0"` (mặc định `true`). Khi QuickJS lỗi, hệ thống âm thầm hạ cấp sang Node `vm` ngay cả khi chưa opt-in.
  3. **Cache key yếu ở `buildProfileApi()`**: [index.js](../../src/lib/mcp/codeMode/index.js) dùng `${list.length}:${maxChars}`. Nếu đổi tên tool, thay đổi schema, hoặc thay server mà tổng số tool không đổi, cache trả về `apiText`, `nsSpec` và `hash` cũ.
  4. **Chênh lệch số lượng tool (`760` vs `755`)**: `9router__get_code_api` báo `760` tools, nhưng `mcp.listTools()` trả về `755` (chênh 5 tools). Qua analyze code, phát hiện bug trong `uniqueIdents()` ([apiGenerator.js](../../src/lib/mcp/codeMode/apiGenerator.js)): nối hậu tố `_${count}` rồi gọi lại `toIdent()` vốn cắt ở 32 ký tự, khiến các tool trùng 32 ký tự đầu bị cắt ngược về cùng identifier và ghi đè nhau âm thầm trong `nsSpec`.
  5. **Fallback im lặng của `tsStrip.js`**: Khi cả `sucrase` và `node:module stripTypeScriptTypes` không khả dụng, `prepareCode()` trả nguyên code TypeScript cho sandbox JS, khiến lỗi chỉ xuất hiện muộn tại runtime thay vì lỗi cấu hình/cú pháp rõ ràng.

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Khớp tuyệt đối contract `mcp.listTools()` giữa `.d.ts` và Runtime (Priority: P1)

Là một AI agent hoặc developer sử dụng Code Mode, tôi muốn giá trị trả về thực tế của `mcp.listTools()` khớp chính xác với khai báo TypeScript mà `9router__get_code_api` và MCP Resource `9router://code-mode/<slug>/api.d.ts` cung cấp, để code sinh ra theo type hoạt động ngay lần đầu mà không gặp `undefined`/`null`.

**Why this priority**: Đây là bug runtime đã tái hiện live trên `:20128` (`tools.map(t => t.name)` trả `[null, null, null]`), gây fail trực tiếp cho mọi agent làm đúng theo type declaration.

**Independent Test**: Gọi `9router__get_code_api` để đọc kiểu của `mcp.listTools()`, sau đó chạy `9router__run_code` gọi `await mcp.listTools()` trên từng sandbox backend (`quickjs`, `vm`, và `isolated-vm` nếu khả dụng) — cấu trúc trả về phải khớp chính xác với type đã khai báo.

**Acceptance Scenarios**:

1. **Given** một profile có bật Code Mode và có ít nhất 1 tool khả dụng, **When** agent gọi `await mcp.listTools()` trong `9router__run_code`, **Then** giá trị trả về khớp 100% với signature khai báo trong `api.d.ts` (không còn trường `undefined`/`null` khi truy cập đúng type — ví dụ `tools.map(t => t.name)` không còn trả `[null, null, null]`).
2. **Given** chế độ paged (`get_code_api` không truyền `server`) và chế độ chi tiết (`get_code_api({ server })`), **When** đọc khai báo `listTools()`, **Then** cả hai nơi đều dùng cùng một signature duy nhất và nhất quán.
3. **Given** bất kỳ backend nào được chọn (`quickjs`, `isolated-vm`, `vm`), **When** chạy cùng đoạn code gọi `mcp.listTools()`, **Then** kết quả trả về có cùng shape và cùng số lượng phần tử.

---

### User Story 2 - Fail-closed cho VM fallback qua `TRUST_LOCAL` (Priority: P1)

Là người vận hành 9Router, tôi muốn Code Mode chỉ fallback sang Node `vm` khi tôi chủ động opt-in (`MCP_CODE_MODE_TRUST_LOCAL=1`), và mặc định fail-closed khi `quickjs` không khả dụng, để tránh âm thầm hạ cấp sandbox sang môi trường không đảm bảo security boundary.

**Why this priority**: Node `vm` không phải security isolation boundary thật sự. Việc đảo ngược mặc định giữa `limits.js` và `index.js` tạo ra rủi ro bảo mật âm thầm trên production/remote.

**Independent Test**: Unit test `handleCodeModeCall` / `executeRun` với `quickjs` mocked unavailable ở 3 trạng thái env: unset, `"0"`, và `"1"`.

**Acceptance Scenarios**:

1. **Given** `MCP_CODE_MODE_TRUST_LOCAL` không được set hoặc bằng `"0"`, **When** `quickjs` không khả dụng, **Then** `9router__run_code` trả về lỗi `SANDBOX_UNAVAILABLE` và KHÔNG chạy code trên Node `vm`.
2. **Given** `MCP_CODE_MODE_TRUST_LOCAL="1"`, **When** `quickjs` không khả dụng, **Then** hệ thống được phép fallback sang Node `vm` (chỉ trong chế độ local opt-in).
3. **Given** cấu hình profile đặt trực tiếp `sandbox: "vm"` khi `MCP_CODE_MODE_TRUST_LOCAL` không phải `"1"`, **When** gọi `9router__run_code`, **Then** hệ thống từ chối với mã lỗi `SANDBOX_INSECURE_FOR_REMOTE`.
4. **Given** codebase sau khi sửa, **When** kiểm tra nguồn đọc `MCP_CODE_MODE_TRUST_LOCAL`, **Then** chỉ có duy nhất một nguồn sự thật tại `src/lib/mcp/codeMode/limits.js` (`TRUST_LOCAL`).

---

### User Story 3 - Tính chính xác của API Cache & Tool Inventory (Priority: P2)

Là người dùng MCP Hub thường xuyên bật/tắt/cập nhật MCP server, tôi muốn `get_code_api` và `mcp.listTools()` luôn phản ánh chính xác danh sách tool mới nhất của profile, và tổng số tool được báo cáo khớp với số tool thực sự gọi được trong sandbox.

**Why this priority**: Cache key hiện tại (`${list.length}:${maxChars}`) có thể trả stale API surface dù tool/schema đã đổi, và chênh lệch `760` vs `755` tools làm agent mất niềm tin vào số liệu của `get_code_api`.

**Independent Test**: Tạo 2 danh sách tool cùng số lượng phần tử nhưng khác tên/schema rồi gọi `buildProfileApi()` — phải trả về `hash`, `apiText` và `nsSpec` mới. Thêm test với các tool có prefix giống nhau dài >32 ký tự để kiểm tra không mất tool khi build `nsSpec`.

**Acceptance Scenarios**:

1. **Given** `buildProfileApi()` đã cache API cho một profile có `N` tools, **When** 1 tool bị đổi tên hoặc thay đổi `inputSchema` (tổng số tool vẫn là `N`), **Then** `buildProfileApi()` phát hiện thay đổi, tái tạo API spec, và trả về `hash` khác biệt (khác với `hash` cũ).
2. **Given** nhiều tool trong cùng một server có tên dài >32 ký tự và trùng 32 ký tự đầu (hoặc trùng sau khi sanitize `toIdent`), **When** `buildApiSpec()` tạo `nsSpec`, **Then** mỗi tool đều có identifier duy nhất (không ghi đè nhau), và số lượng key trong `nsSpec` bằng đúng `toolCount`.
3. **Given** profile mặc định trên môi trường live `:20128`, **When** so sánh `toolCount` từ `9router__get_code_api` và `(await mcp.listTools()).length` từ `9router__run_code`, **Then** hai con số này bằng nhau (hoặc mọi ngoại lệ được ghi rõ và loại khỏi `toolCount`).

---

### User Story 4 - Hành vi rõ ràng & Contract Test cho `tsStrip` và Sandbox (Priority: P2)

Là maintainer của 9Router, tôi muốn `tsStrip.js` xử lý rõ ràng khi không có TypeScript stripper khả dụng, và có bộ contract test tự động để ngăn ngừa lệch contract giữa `apiGenerator` và 3 sandbox backend tái diễn.

**Why this priority**: Bảo vệ dài hạn cho Code Mode trước các lần nâng cấp sandbox backend hoặc dependency.

**Independent Test**: Chạy `cd tests && npx vitest run` trên các file test Code Mode — tất cả xanh và bao phủ đủ contract của `listTools()`, `TRUST_LOCAL`, cache invalidation, identifier uniqueness, và `tsStrip` fallback.

**Acceptance Scenarios**:

1. **Given** môi trường thiếu cả `sucrase` lẫn `node:module stripTypeScriptTypes`, **When** code chứa cú pháp TypeScript cần strip, **Then** hành vi được tài liệu hóa rõ và trả lỗi có mã xác định thay vì âm thầm pass nguyên TS syntax vào sandbox JS (nếu phát hiện TS syntax) hoặc giữ behavior nhất quán theo cấu hình `TS_STRIP`.
2. **Given** bộ test Code Mode chạy trên CI/local, **When** ai đó đổi shape trả về của `mcp.listTools()` ở chỉ 1 backend hoặc chỉ ở `apiGenerator.js`, **Then** contract test lập tức fail.

---

### User Story 5 - Đánh giá khả năng scale & Docker backend (Priority: P3)

Là kiến trúc sư triển khai 9Router cho nhiều instance hoặc workload untrusted đa tenant, tôi muốn có ranh giới tài liệu rõ ràng về giới hạn hiện tại (in-memory rate limit & concurrency queue) và điều kiện để nâng cấp sang Docker backend / shared rate limiter.

**Why this priority**: Chưa cấp thiết cho single-node local usage nhưng cần ghi rõ trong spec để không gây hiểu nhầm khi triển khai multi-replica.

**Independent Test**: Tài liệu hóa rõ trong phần Constraints/Assumptions & Roadmap; không phá vỡ behavior single-node hiện tại.

**Acceptance Scenarios**:

1. **Given** người vận hành đọc cấu hình/tài liệu Code Mode, **When** triển khai multi-worker hoặc multi-tenant, **Then** có ghi chú rõ về giới hạn per-process của `rateBuckets` và `active/queue`, cùng hướng mở rộng.

---

### Edge Cases

- Tool name hoặc server slug chứa ký tự đặc biệt, bắt đầu bằng số, hoặc dài >32 ký tự làm trùng identifier sau `toIdent()`.
- Tool upstream có `name` trùng reserved tool (`9router__run_code`, `9router__get_code_api`) phải tiếp tục bị loại khỏi cả `apiText`, `nsSpec` và `toolCount`.
- Profile có `0` tools: `mcp.listTools()` phải trả `[]` và `toolCount` phải bằng `0`.
- `buildProfileApi()` được gọi với `server` filter: không được làm bẩn hoặc ghi đè cache tổng của toàn profile.
- `MCP_CODE_MODE_TRUST_LOCAL` có giá trị rác (ví dụ `"true"`, `"yes"`, `""`): phải được xử lý fail-closed (chỉ `"1"` mới bật opt-in `vm`).
- `run_code` nhận `code` rỗng, chỉ toàn khoảng trắng, hoặc vượt `MAX_CODE_CHARS`: tiếp tục reject sớm trước khi acquire slot sandbox.
- Lỗi từ sandbox có chứa secret/OAuth token: vẫn phải được redact trên cả `output` và `error.message`.

---

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Hệ thống MUST đảm bảo contract `mcp.listTools()` trong `apiGenerator.js` (cả full/detail view lẫn paged view) khớp chính xác với giá trị trả về thực tế trên mọi sandbox backend (`quickjs`, `isolated-vm`, `vm`) theo chuẩn **`Promise<string[]>`** (đã chốt: nhẹ nhất trong QuickJS, không làm tăng payload/RAM, khớp 100% implementation hiện tại của cả 3 backend).
- **FR-002**: Hệ thống MUST sử dụng duy nhất hằng số `TRUST_LOCAL` từ `src/lib/mcp/codeMode/limits.js` để quyết định `allowVm`, với mặc định fail-closed (`false` khi `MCP_CODE_MODE_TRUST_LOCAL !== "1"`), đồng thời đổi default parameter `allowVm` của `runInSandbox()` trong `src/lib/mcp/codeMode/sandbox.js` từ `true` sang `false` để caller trực tiếp không bị fail-open.
- **FR-003**: `buildProfileApi()` MUST tính cache key dựa trên nội dung thực tế của danh sách tool (ví dụ: hash từ `exposedName`, `originalName`, `serverSlug`, và `inputSchema`/`description` hoặc canonical `api.hash`), không được chỉ dựa vào `list.length` và `maxChars`.
- **FR-004**: `buildApiSpec()` MUST đảm bảo số lượng tool hiển thị trong `toolCount` khớp 1-1 với tổng số entries trong `nsSpec` (không bị ghi đè im lặng do trùng identifier sau `toIdent()` hoặc `uniqueIdents()`).
- **FR-005**: Hệ thống MUST có unit/contract tests bao phủ:
  - Shape thực tế của `mcp.listTools()` khớp declaration `.d.ts` trên các backend khả dụng.
  - `TRUST_LOCAL` fail-closed (unset / `"0"` / giá trị khác `"1"`) và opt-in (`"1"`).
  - Cache invalidation của `buildProfileApi()` khi tool name hoặc schema đổi nhưng `list.length` giữ nguyên.
  - Đếm `toolCount === nsSpec` key count khi có tool trùng prefix/dài >32 ký tự.
- **FR-006**: Khi `TS_STRIP` bật nhưng không có stripper nào khả dụng và code không parse được như JS, `prepareCode()` MUST trả về lỗi xác định (mã `SYNTAX_ERROR`) thay vì pass nguyên code TypeScript vào sandbox JS.
- **FR-007**: Không được thay đổi hành vi secret redaction, whitelist `routeMap`, hoặc giới hạn `CODE_MODE_BOUNDS` hiện có.

### Key Entities

- **CodeModeConfig**: Cấu hình per-profile (`enabled`, `expose`, `sandbox`, `timeoutMs`, `maxOutputChars`, `maxCallsPerRun`, `storeCode`), được clamp qua `normalizeCodeModeConfig()`.
- **ApiSpec**: Gồm `apiText` (`.d.ts`), `jsonText` (manifest JSON), `nsSpec` (map `namespace -> fnIdent -> exposedName`), `hash` (digest đại diện surface hiện tại), `toolCount`.
- **SandboxBackend**: `quickjs` (default), `isolated-vm` (optional native), `vm` (chỉ local opt-in qua `TRUST_LOCAL`), `docker` (chưa implement, trả `SANDBOX_UNAVAILABLE`).

---

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Khi `quickjs` unavailable và `MCP_CODE_MODE_TRUST_LOCAL` không set (hoặc `≠ "1"`), `100%` request trả `SANDBOX_UNAVAILABLE` và `0` request rơi xuống Node `vm`.
- **SC-002**: Khi đổi tên hoặc schema của 1 tool mà giữ nguyên tổng số tool, `buildProfileApi()` trả về `hash` khác biệt (khác với `hash` cũ) ngay lần gọi kế tiếp (`100%` deterministic).
- **SC-003**: Toàn bộ unit/contract test Code Mode xanh (`cd tests && npx vitest run code-mode-*.test.js mcp-oauth-codemode-e2e.test.js`), và `npx eslint .` pass trên các file sửa.
- **SC-004**: Verified trực tiếp trên server đang chạy `:20128` (không mở port mới).

---

## Assumptions

- Môi trường chính là single-node local server (`:20128`) với `quickjs` sandbox làm default; shared rate-limiter (Redis/DB) và `docker` backend thuộc giai đoạn mở rộng sau (P3), ngoài phạm vi fix P0/P1 của spec này.
- Thay đổi phải tuân thủ **Constitution Principle III (Fail-Open / Degrade Gracefully)** cho UX bình thường, nhưng riêng security boundary (`vm` fallback) phải **fail-closed** theo mặc định để không âm thầm mở lỗ hổng thực thi code không cô lập.
- Sau khi triển khai, server `:20128` cần được kiểm tra lại bằng cùng bộ lệnh `9router__get_code_api` và `9router__run_code` đã dùng khi audit.
