# Tasks: Đồng bộ pi-memory vào DB thật (Harness Memory Ingest)

**Input**: Design documents from `/specs/030-harness-memory-ingest-to-db/`

**Prerequisites**: plan.md, spec.md, data-model.md, quickstart.md

**Tests**: Có (spec yêu cầu SC-001..SC-005 phải kiểm chứng bằng vitest).

**Organization**: Task theo phase; các task [P] có thể làm song song vì khác file.

## Phase 1: Setup

- [x] T001 Tạo `src/lib/memory/harnessEntries.js` với khung export: `HARNESS_ENTRY_LIMIT=50`, `HARNESS_CONTENT_MAX=8000`, `ENTRY_TYPE_MAP`, `entryKeyOf`, `normalizeEntry`, `groupEntriesByKey`.
- [x] T002 [P] Tạo `tests/unit/harness-entries.test.js` (khung describe cho mapping/key/truncation/redact/group).

---

## Phase 2: Foundational (blocking)

**Mục tiêu**: dedupe bền + helper dùng chung trước khi route/extension gọi.

- [x] T003 Migration `src/lib/db/migrations/015-agent-memory-entry-key.js`: dọn row trùng theo `json_extract(metadata,'$.entryKey')` (giữ `createdAt` nhỏ nhất), rồi `CREATE UNIQUE INDEX IF NOT EXISTS idx_am_entry_key ON agentMemories(json_extract(metadata,'$.entryKey')) WHERE json_extract(metadata,'$.entryKey') IS NOT NULL;`; nếu `json_extract` không có thì no-op kèm comment.
- [x] T004 Đăng ký migration 015 trong `src/lib/db/migrations/index.js`.
- [x] T005 [P] Thêm DDL Postgres vào `src/lib/db/postgres.js`: `CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_am_entry_key ON "agentMemories"((metadata->>'entryKey')) WHERE metadata->>'entryKey' IS NOT NULL;`
- [x] T006 [P] Tạo `scripts/supabase/agent-memory-entry-key.sql` (index tương đương cho Supabase) + ghi chú chạy tay trong quickstart.
- [x] T007 `src/lib/db/repos/settingsRepo.js`: thêm default `memoryHarnessIngest: true`.
- [x] T008 `src/lib/memory/evaluate.js`: trong `fileMemory`, thêm `source: "jev"` vào metadata.

**Checkpoint**: index dedupe + setting + source Jev đã có; bắt đầu được US1.

---

## Phase 3: User Story 1 - Mirror memory_write long-term (P1) 🎯 MVP

**Goal**: entry `memory_write` long_term đi từ payload ingest → row `semantic` approved.

- [x] T009 [US1] `harnessEntries.js`: implement `entryKeyOf` = sha256(`${sessionId}|${toolCallId ?? ""}|${index}|${kind}`).slice(0,16).
- [x] T010 [US1] `harnessEntries.js`: implement `normalizeEntry(raw, { sessionId, harness, index })` cho kind `memory_write` + target `long_term` (redact → slice 8000 → type `semantic`, metadata đầy đủ theo data-model, `truncated` khi bị cắt, `status:"approved"`).
- [x] T011 [US1] `src/app/api/v1/memory/ingest/route.js`: parse `entries` (array ≤ 50), đọc setting `memoryHarnessIngest` (fallback true) → nhánh tắt trả `{ok:true, accepted:0, skipped:n}`; gọi `normalizeEntry`, `createMemory` từng entry trong try/catch (23505 → skipped); trả `{ok, accepted, skipped, memories}`.
- [x] T012 [US1] Giữ nguyên nhánh turn cũ trong route (không đổi hành vi `saveRequestDetail` + `scheduleSessionEval` khi payload không có entries).
- [x] T013 [US1] Extension `extensions/pi/memory-ingest.ts`: thêm `pendingEntries`, hook `pi.on("tool_call")` cho `memory_write`, gom vào body `entries` ở `turn_end`, reset sau khi gửi; tôn trọng `NINEROUTER_MEMORY_INGEST=0`.
- [x] T014 [P] [US1] Test `tests/unit/memory-ingest.test.js`: long_term append → 1 row semantic approved; retry cùng entryKey → accepted 0, skipped 1; setting tắt → accepted 0; payload turn cũ vẫn chạy.
- [x] T015 [P] [US1] Test `tests/unit/harness-entries.test.js`: redact Bearer token, truncation 8000 + `truncated:true`, entry kind lạ → null, group trùng key trong batch.

**Independent Test (US1)**: `curl` payload entries long_term → `GET /api/memory?ownerId=harness:pi` thấy row `semantic` approved.

---

## Phase 4: User Story 2 - Daily log & scratchpad (P2)

- [x] T016 [US2] `harnessEntries.js`: mở rộng `normalizeEntry` cho `memory_write` daily (type `episodic`, metadata `date`) và `scratchpad` (type `working`, metadata `action`, `text`).
- [x] T017 [US2] Extension: hook thêm tool `scratchpad`, truyền `action` từ input.
- [x] T018 [P] [US2] Test: batch 3 entry (long_term + daily + scratchpad done) → 3 row đúng type; entry lỗi giữa batch không làm hỏng entry khác; batch > 50 bị cắt.

**Independent Test (US2)**: batch mixed → `GET /api/memory?ownerId=harness:pi` thấy đủ `semantic`, `episodic`, `working`.

---

## Phase 5: User Story 3 - Phân biệt nguồn Jev (P3)

- [x] T019 [US3] Kiểm tra `metadata.source = "jev"` xuất hiện trong candidate do `fileMemory` tạo; cập nhật test hiện có của evaluate nếu có assert metadata.
- [x] T020 [P] [US3] Test: `GET /api/memory?status=candidate` chỉ chứa source jev; row harness không nằm trong đó.

---

## Phase 6: User Story 4 - Cấu hình & quan sát (P3)

- [x] T021 [US4] Quickstart: xác nhận lệnh curl và `psql` kiểm tra row trên Postgres; ghi chú script Supabase chạy tay.
- [x] T022 [P] [US4] Test: `memoryHarnessIngest=false` → không gọi `createMemory` (mock) và trả `accepted:0`.

---

## Phase 7: Polish & Verification

- [x] T023 `npx eslint src/app/api/v1/memory/ingest src/lib/memory src/lib/db/migrations/015-agent-memory-entry-key.js extensions/pi`
- [x] T024 `npx vitest run tests/unit/memory-ingest.test.js tests/unit/harness-entries.test.js`
- [x] T025 `npx next build --webpack`
- [x] T026 Test thủ công trên instance đang chạy :20128 (không mở port mới): *(verified 2026-12-30: `POST /api/v1/memory/ingest` với `entries` `scratchpad` tạo row `90d2846b-9826-4eae-945f-223056960bc8`, gửi lặp trả `accepted:0, skipped:1` dedupe, kiểm tra qua `GET /api/memory` và dọn sạch qua `DELETE /api/memory/[id]`)*.
- [x] T027 Cập nhật `CHANGES.md` nếu repo yêu cầu mục changelog cho feature mới.

---

## Dependencies

- Phase 2 (T003–T008) block mọi user story (index + setting + helper).
- US1 (T009–T015) là MVP; US2 mở rộng `normalizeEntry` sau US1.
- US3, US4 độc lập, có thể làm sau cùng.
- Polish sau tất cả.

## Parallel examples

- T002, T005, T006 có thể chạy song song (khác file).
- T014 + T015 song song sau khi T011/T013 xong.
