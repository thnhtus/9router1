---
description: "Task list for 054-code-mode-hardening implementation"
---

# Tasks: Code Mode Hardening & Contract Alignment

**Input**: Design documents from `/specs/054-code-mode-hardening/`
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md)

**Organization**: Tasks are grouped by user story so each slice can be implemented, tested, and verified independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: User story mapping (`US1`–`US5`)

---

## Phase 1: Setup & Diagnosis

**Purpose**: Xác nhận nguyên nhân chênh lệch `760` vs `755` tools và baseline test trước khi sửa.

- [x] T001 Chạy baseline test Code Mode (`cd tests && npx vitest run code-mode-*.test.js mcp-oauth-codemode-e2e.test.js`) và xác nhận 72/72 pass.
- [x] T002 Xác nhận trên dữ liệu tool live profile `default` (`:20128`) rằng 5 tools chênh lệch giữa `760` và `755` trùng khớp với bug collision 32 ký tự trong `uniqueIdents()` (`src/lib/mcp/codeMode/apiGenerator.js:148-156`) hoặc ghi nhận thêm nguyên nhân khác nếu có.

**Checkpoint**: Có xác nhận đầy đủ nguyên nhân 5 tools chênh lệch (`FR-001` đã chốt `Promise<string[]>`).

---

## Phase 2: User Story 1 — Khớp contract `mcp.listTools()` (Priority: P1) 🎯 MVP

**Goal**: Declaration `mcp.listTools()` trong `api.d.ts` (paged + detail) khớp 100% với runtime trên cả 3 sandbox backend.

**Independent Test**: `cd tests && npx vitest run code-mode-api-generator.test.js code-mode-sandbox.test.js`

- [x] T003 [P] [US1] Viết/cập nhật test trong `tests/unit/code-mode-api-generator.test.js` khẳng định cả `renderFull` và `renderPaged` xuất `listTools(): Promise<string[]>;`.
- [x] T004 [P] [US1] Viết contract test trong `tests/unit/code-mode-sandbox.test.js` kiểm tra `await mcp.listTools()` trả về `string[]` (mảng các chuỗi, không phải object) trên mọi backend được khả dụng trong môi trường hiện tại (`quickjs`, `vm`; `isolated-vm` nếu được cài đặt).
- [x] T005 [US1] Cập nhật signature `listTools()` ở `renderFull` và `renderPaged` trong `src/lib/mcp/codeMode/apiGenerator.js` (depends on T003).

**Checkpoint**: US1 xanh hoàn toàn; `.d.ts` và runtime không còn lệch type.

---

## Phase 3: User Story 2 — Fail-closed `TRUST_LOCAL` cho VM fallback (Priority: P1)

**Goal**: Chỉ cho phép fallback sang Node `vm` khi `MCP_CODE_MODE_TRUST_LOCAL === "1"`; mặc định fail-closed.

**Independent Test**: `cd tests && npx vitest run code-mode-limits.test.js code-mode-orchestrator.test.js`

- [x] T006 [P] [US2] Thêm test trong `tests/unit/code-mode-limits.test.js` dùng `vi.resetModules()` + dynamic `await import(...)` để kiểm tra `TRUST_LOCAL` với các giá trị unset, `"0"`, `"true"`, `""` (false) và `"1"` (true).
- [x] T007 [P] [US2] Thêm test trong `tests/unit/code-mode-orchestrator.test.js` và `tests/unit/code-mode-sandbox.test.js` xác minh: (a) `runInSandbox()` mặc định `allowVm = false` khi không truyền `allowVm`; (b) khi `quickjs` unavailable và `TRUST_LOCAL` false → trả `SANDBOX_UNAVAILABLE` (không gọi `vm`); (c) khi `TRUST_LOCAL` true → cho phép fallback `vm` (dùng `vi.resetModules()` + dynamic import khi đổi env).
- [x] T008 [US2] Cập nhật `src/lib/mcp/codeMode/index.js` dùng `TRUST_LOCAL` từ `limits.js` thay vì `process.env.MCP_CODE_MODE_TRUST_LOCAL !== "0"`, VÀ đổi default parameter `allowVm = true` → `allowVm = false` trong `src/lib/mcp/codeMode/sandbox.js:75` (depends on T006, T007).

**Checkpoint**: US2 xanh hoàn toàn; không còn mâu thuẫn mặc định giữa `limits.js` và `index.js`.

---

## Phase 4: User Story 3 — Cache key mạnh & đồng bộ `toolCount === nsSpec` (Priority: P2)

**Goal**: `buildProfileApi()` không trả stale cache khi cùng số lượng tool nhưng đổi nội dung/schema, và `toolCount` khớp tuyệt đối với tổng keys trong `nsSpec`.

**Independent Test**: `cd tests && npx vitest run code-mode-orchestrator.test.js code-mode-api-generator.test.js`

- [x] T009 [P] [US3] Thêm test cache invalidation trong `tests/unit/code-mode-orchestrator.test.js`: 2 danh sách cùng `length` nhưng đổi tên tool hoặc `inputSchema` phải tạo `hash` mới; gọi có filter `server` không ghi đè cache tổng profile.
- [x] T010 [P] [US3] Thêm test trong `tests/unit/code-mode-api-generator.test.js` kiểm tra nhiều tool dài >32 ký tự trùng prefix vẫn tạo unique identifiers và `Object.values(nsSpec).reduce((n, fns) => n + Object.keys(fns).length, 0) === toolCount`.
- [x] T011 [US3] Thay cache key `${list.length}:${maxChars}` trong `buildProfileApi()` (`src/lib/mcp/codeMode/index.js`) bằng digest nội dung tool list + `maxChars` (depends on T009).
- [x] T012 [US3] Sửa bug collision 32 ký tự trong `uniqueIdents()` (`src/lib/mcp/codeMode/apiGenerator.js:148-156`) — chừa chỗ cho suffix `_${count}` trước khi slice 32 chars và dùng `Set` tránh trùng — cùng mọi nguyên nhân khác (nếu có) từ T002 (depends on T002, T010).

**Checkpoint**: US3 xanh hoàn toàn; cache chính xác và `toolCount` khớp 1-1 với `nsSpec`.

---

## Phase 5: User Story 4 — Rõ ràng hóa `tsStrip.js` fallback (Priority: P2)

**Goal**: Không âm thầm nuốt lỗi thiếu TS stripper trong `prepareCode()`.

**Independent Test**: `cd tests && npx vitest run code-mode-sandbox.test.js`

- [x] T013 [P] [US4] Thêm test trong `tests/unit/code-mode-sandbox.test.js` cho trường hợp thiếu stripper / code TS không hợp lệ trả về mã lỗi xác định (ví dụ `SYNTAX_ERROR`) thay vì pass nguyên TS code vào JS sandbox.
- [x] T014 [US4] Cập nhật nhánh fallback trong `src/lib/mcp/codeMode/tsStrip.js` (depends on T013).

**Checkpoint**: US4 xanh hoàn toàn.

---

## Phase 6: User Story 5 & Verification (Polish & Live Check)

**Purpose**: Kiểm chứng end-to-end, lint, tài liệu hóa giới hạn scale.

- [x] T015 [P] [US5] Cập nhật `docs/code-mode/08-security-hardening.md` (ghi rõ `TRUST_LOCAL` fail-closed + `allowVm = false` + `docker` backend chưa implement) và `docs/code-mode/10-operations.md` (ghi rõ giới hạn single-node của `rateBuckets` và `active/queue`).
- [x] T016 Chạy toàn bộ test Code Mode: `cd tests && npx vitest run code-mode-*.test.js mcp-oauth-codemode-e2e.test.js`, không thêm entry mới vào `tests/__baseline__/known-fails.txt`, và chạy `node tests/__baseline__/verify-no-regression.mjs`.
- [x] T017 Chạy lint trên các file đã sửa: `npx eslint src/lib/mcp/codeMode/ tests/unit/code-mode-*.test.js`.
- [x] T018 Rebuild qua luồng production thông thường của operator (`npm run build`), rồi khởi động lại đúng process đã chạy sẵn trên `:20128` (KHÔNG mở port mới), và verify live qua `9router__get_code_api` + `9router__run_code` (endpoint `http://127.0.0.1:20128`):
  - `await mcp.listTools()` trả về `string[]` khớp `.d.ts`.
  - `(await mcp.listTools()).length === toolCount` của `get_code_api`.
  - Các call `mcp.memory.list_candidates({})` và `mcp.call()` vẫn hoạt động bình thường.
- [x] T019 Verify secret redaction, routeMap whitelist, and CODE_MODE_BOUNDS behavior are unchanged (regression check) in the Code Mode test files (tests/unit/code-mode-*.test.js).

---

## Dependencies & Execution Order

- **Phase 1 (T001–T002)** → chặn T012 (cần kết luận nguyên nhân chênh 5 tools).
- **Phase 2 (US1: T003–T005)** và **Phase 3 (US2: T006–T008)** là **P1 MVP**, có thể làm song song nếu tách file (`apiGenerator.js` vs `index.js`).
- **Phase 4 (US3: T009–T012)** phụ thuộc nhẹ vào cùng file `index.js` và `apiGenerator.js` nên nên chạy sau US1/US2 để tránh xung đột edit.
- **Phase 5 (US4: T013–T014)** độc lập (`tsStrip.js`), có thể chạy song song với US1/US2.
- **Phase 6 (T015–T019)** chạy cuối cùng sau khi các US đã hoàn tất.

---

## Implementation Strategy

### MVP First (User Story 1 + User Story 2)
1. Complete Phase 1 (T001–T002).
2. Complete Phase 2 (US1: T003–T005) and Phase 3 (US2: T006–T008).
3. Validate US1 and US2 independently (Independent Test commands: `cd tests && npx vitest run code-mode-api-generator.test.js code-mode-sandbox.test.js` and `cd tests && npx vitest run code-mode-limits.test.js code-mode-orchestrator.test.js`).
4. Deploy/demo if ready.

### Incremental Delivery
1. Setup + US1 + US2 → foundation with fail-closed VM handling.
2. US3 (T009–T012): cache key strength + `toolCount` sync.
3. US4 (T013–T014): tsStrip fallback clarity.
4. US5 (T015) + verification (T016–T019): full suite, lint, live check on `:20128`.

---

## Live Latency Benchmark (2026-12-30 — `:20128`, QuickJS)

| Scenario | Total (`run_code`) | Inner (`innerMs`) | Notes |
|---|---:|---:|---|
| No-op JS (`return "ping"`) | `5ms` | — | Sandbox warm |
| `await mcp.listTools()` (760 tools) | `2ms` | `0ms` | In-memory `__spec` |
| Disallowed tool (`TOOL_NOT_ALLOWED`) | `2ms` | — | Early reject at `routeMap` |
| 3× sequential `mcp.skills.list_skills({})` | `12ms` | `11ms` | ~3–4ms/call |
| 3× parallel `Promise.all` `mcp.skills.list_skills({})` | `9ms` | `7ms` | ~25% faster than sequential |
| Cold start QuickJS (first run after restart) | `543ms` | — | One-time WASM/child warmup |
| `mcp.memory.list_candidates({})` | `845–943ms` | — | Dominated by upstream DB/I/O |

**Conclusion**: Warm QuickJS sandbox overhead is **2–5ms**; end-to-end latency on real calls is dominated by upstream tool I/O, not Code Mode.
