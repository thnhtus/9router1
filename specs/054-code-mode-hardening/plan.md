# Implementation Plan: Code Mode Hardening & Contract Alignment

**Branch**: `054-code-mode-hardening` | **Date**: 2026-12-30 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/054-code-mode-hardening/spec.md`

## Summary

Khắc phục 4 vấn đề đã xác minh trong `src/lib/mcp/codeMode/` cùng bộ contract test tự động:
1. Đồng bộ contract `mcp.listTools()` giữa `apiGenerator.js` (`.d.ts` paged + detail) và 3 sandbox backend (`quickjs`, `isolated-vm`, `vm`) — mặc định chọn chuẩn khuyến nghị **`Promise<string[]>`** (không làm tăng payload/RAM trong QuickJS).
2. Thống nhất `TRUST_LOCAL` từ `limits.js` làm nguồn sự thật duy nhất trong `index.js` và đổi default `allowVm = false` trong `sandbox.js` để fallback sang Node `vm` mặc định **fail-closed**.
3. Nâng cấp cache key trong `buildProfileApi()` từ `${list.length}:${maxChars}` sang digest nội dung tool danh sách + schema, đồng thời sửa bug collision 32 ký tự trong `uniqueIdents()` (`apiGenerator.js`) gây chênh lệch `760` vs `755` tools giữa `get_code_api` và `mcp.listTools()`.
4. Làm rõ hành vi fallback trong `tsStrip.js` khi thiếu stripper và bổ sung contract tests bảo vệ các invariant trên.

## Technical Context

**Language/Version**: JavaScript (ESM, Node ≥22.5; Next.js 16.4.6 app server)

**Primary Dependencies**: `quickjs-emscripten` / QuickJS WASM child process (default sandbox), `sucrase` (optional TS stripper), `node:module` `stripTypeScriptTypes` (fallback), `isolated-vm` (optional native)

**Storage**: N/A (logic in-memory cache + sandbox runtime; không thay đổi schema DB)

**Testing**: Vitest (`cd tests && npx vitest run <files>`)

**Target Platform**: Node.js local/server (hiện tại chạy live tại `http://127.0.0.1:20128`, PID `61574`, cwd `.next/standalone`)

**Project Type**: Next.js web service / MCP Hub runtime module (`src/lib/mcp/codeMode/`)

**Performance Goals**: Không tăng overhead build API spec quá vài ms; `mcp.listTools()` giữ O(N) nhẹ trên array string.

**Constraints**:
- Không thêm dependency mới.
- Không mở port mới khi verify live (dùng `:20128`).
- Giữ nguyên secret redaction, whitelist `routeMap`, và `CODE_MODE_BOUNDS`.

**Scale/Scope**: Single-node MCP Hub với ~760 tools trên 18 servers (phạm vi P3 multi-replica/Docker backend nằm ngoài implementation này).

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine**: PASS — thay đổi chỉ nằm trong `src/lib/mcp/codeMode/` và `tests/unit/`; không động vào `open-sse/` hay coupling sang Next.js app.
- **II. Format Fidelity Through Translators**: PASS — không sửa translator.
- **III. Fail-Open, Degrade Gracefully**: PASS with justified exception — UX lỗi thường vẫn fail-open (run logging fire-and-forget, redaction an toàn), riêng **security boundary `vm` fallback** fail-closed mặc định (chỉ opt-in qua `MCP_CODE_MODE_TRUST_LOCAL=1`).
- **IV. Config-Driven, Never Hardcoded**: PASS — thống nhất dùng `TRUST_LOCAL` từ `limits.js` (single source of truth).
- **V. Evidence-Verified Change (NON-NEGOTIABLE)**: PASS — plan bao gồm Vitest unit/contract tests, `npx eslint` trên file sửa, và live verification trên `:20128` (`9router__get_code_api` + `9router__run_code`).

## Project Structure

### Documentation (this feature)

```text
specs/054-code-mode-hardening/
├── spec.md              # Feature specification
├── plan.md              # This file
├── tasks.md             # Ordered task list grouped by user story
└── docs/code-mode/
    ├── 08-security-hardening.md
    └── 10-operations.md
```

### Source Code (repository root)

```text
src/lib/mcp/codeMode/
├── apiGenerator.js              # US1: fix listTools() signature; US3: check toolCount vs nsSpec collision
├── index.js                     # US2: import & use TRUST_LOCAL; US3: content-based cache key in buildProfileApi()
├── limits.js                    # Single source of truth for TRUST_LOCAL & limits
├── quickjsChildSource.js        # Read/verify listTools() parity (unchanged if Promise<string[]>)
├── sandbox.js                   # US2: change default allowVm = false (fail-closed)
├── sandboxWorkerSource.js       # Read/verify listTools() parity (unchanged)
├── tsStrip.js                   # US4: explicit fallback error/check when no TS stripper is available
└── backends/
    └── isolatedVmBackend.js     # Read/verify listTools() parity (unchanged)

docs/code-mode/
├── 08-security-hardening.md     # US5: document TRUST_LOCAL fail-closed & docker backend status
└── 10-operations.md             # US5: document single-node rateBuckets/concurrency limits

tests/unit/
├── code-mode-api-generator.test.js   # US1 + US3 tests (listTools signature, collision, toolCount === nsSpec)
├── code-mode-orchestrator.test.js    # US2 + US3 tests (TRUST_LOCAL fail-closed/opt-in, cache key invalidation)
├── code-mode-sandbox.test.js         # US1 + US4 contract tests (listTools shape across backends, tsStrip fallback)
└── code-mode-limits.test.js          # US2 verify TRUST_LOCAL parsing edge cases
```

**Structure Decision**: Không tạo file production mới ngoài các module hiện có trong `src/lib/mcp/codeMode/` để giữ diff tối thiểu, dễ review, và tránh phân mảnh logic.

## Technical Approach by User Story

### US1 — Khớp contract `mcp.listTools()` (P1)
- **Phương án mặc định (khuyến nghị)**: Cập nhật 2 dòng khai báo trong `src/lib/mcp/codeMode/apiGenerator.js` (cả `renderFull` và `renderPaged`) từ:
  `listTools(): Promise<Array<{ name: string; description?: string }>>;`
  thành:
  `listTools(): Promise<string[]>;`
- Giữ nguyên 3 backend trả về `Object.values(__spec).flatMap((fns) => Object.keys(fns))` (đã nhất quán và nhẹ trong QuickJS).
- *Ghi chú*: Nếu user chọn phương án 2 (`{ name, description }`), cần sửa đồng thời `quickjsChildSource.js`, `isolatedVmBackend.js`, `sandboxWorkerSource.js` và pass metadata description vào worker.

### US2 — Fail-closed `TRUST_LOCAL` (P1)
- Trong `src/lib/mcp/codeMode/index.js`:
  - Import `TRUST_LOCAL` từ `./limits.js`.
  - Đổi `const allowVm = process.env.MCP_CODE_MODE_TRUST_LOCAL !== "0";` thành `const allowVm = TRUST_LOCAL;`.
- Trong `src/lib/mcp/codeMode/sandbox.js`:
  - Đổi default parameter của `runInSandbox()` từ `allowVm = true` thành `allowVm = false` (caller trực tiếp không truyền `allowVm` cũng mặc định fail-closed).
- Test `code-mode-limits.test.js` & `code-mode-orchestrator.test.js`:
  - Vì `TRUST_LOCAL` được đánh giá 1 lần lúc import `limits.js`, dùng `vi.resetModules()` + dynamic `await import(...)` khi test nhiều giá trị env (`unset`, `"0"`, `"true"`, `""`, `"1"`).

### US3 — Cache key mạnh & sửa bug collision `uniqueIdents()` (`760` vs `755` tools) (P2)
- Trong `buildProfileApi()` (`src/lib/mcp/codeMode/index.js`):
  - Thay `const key = `${list.length}:${maxChars}`;` bằng digest SHA-256 (hex) từ `exposedName`, `originalName`, `server.slug`, và `inputSchema` (hoặc `canonicalize` tương tự `apiGenerator.js`), đảm bảo cùng `list.length` nhưng đổi tên/schema vẫn invalidate cache.
  - Không thay đổi behavior bỏ qua cache khi có filter `server`.
- Sửa bug `uniqueIdents()` (`src/lib/mcp/codeMode/apiGenerator.js:148-156`):
  - Khi phát hiện trùng `base`, cắt prefix để dành chỗ cho suffix `_${count}` (ví dụ `base.slice(0, 32 - suffix.length) + suffix`) và kiểm tra vòng lặp `used.has(candidate)` để đảm bảo duy nhất 100% — không để `toIdent()` cắt ngược về identifier cũ và ghi đè `nsSpec[ns][fn]`.
  - Verify trên `:20128` rằng `toolCount` của `get_code_api` bằng đúng `(await mcp.listTools()).length`.

### US4 — Rõ ràng hóa `tsStrip.js` & Contract Tests (P2)
- Trong `src/lib/mcp/codeMode/tsStrip.js`:
  - Khi cả `sucrase` và `node:module stripTypeScriptTypes` đều không khả dụng, không âm thầm pass TS code mà không báo; khi `stripTs` bật và có lỗi/thiếu stripper, MUST trả về `{ ok: false, error: { code: "SYNTAX_ERROR", message: "..." } }`; chỉ fallback passthrough khi code parse được như JS thuần.
- Bổ sung contract tests kiểm tra:
  - `.d.ts` declaration của `listTools()` khớp thực tế giá trị trả về từ `runInSandbox`.
  - Không backend nào lệch shape.

### US5 — Ghi nhận giới hạn single-node & roadmap (P3)
- Cập nhật `docs/code-mode/08-security-hardening.md` (ghi rõ `TRUST_LOCAL` fail-closed + `allowVm = false` + `docker` backend chưa implement) và `docs/code-mode/10-operations.md` (ghi rõ giới hạn per-process của `rateBuckets` / `active/queue`).

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| Security exception to Principle III (fail-closed `vm` fallback) | Node `vm` không phải sandbox security boundary; âm thầm fallback khi QuickJS lỗi tạo lỗ hổng RCE tiềm ẩn | Giữ `allowVm` mặc định `true` sẽ gây rủi ro thực thi code không cô lập trên môi trường remote |
