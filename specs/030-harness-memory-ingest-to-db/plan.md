# Implementation Plan: Đồng bộ pi-memory vào DB thật (Harness Memory Ingest)

**Branch**: `030-harness-memory-ingest-to-db` | **Date**: 2026-12-13 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/030-harness-memory-ingest-to-db/spec.md`

## Summary

Mirror các thao tác ghi memory của Pi (package `pi-memory`: `memory_write`, `scratchpad`) xuống DB thật của 9router. Extension Pi hook `tool_call` để thu thập entry, gửi batch trong field `entries` của `POST /api/v1/memory/ingest` hiện có; route này lưu từng entry thành row `agentMemories` qua `createMemory()` (tự route Postgres → Supabase → SQLite qua `storageBackend`). Markdown vẫn là source of truth; không patch package bên thứ ba; không đổi schema.

## Technical Context

**Language/Version**: JavaScript (Next.js 16 App Router, `src/`), TypeScript (Pi extension, chạy trực tiếp qua Node/pi loader)

**Primary Dependencies**: `@/lib/db/repos/agentMemoriesRepo.js`, `@/lib/db/storageBackend.js`, `@/lib/memory/evaluate.js` (redact), `uuid`; phía Pi: pi extension API (`pi.on("tool_call" | "turn_end")`)

**Storage**: `agentMemories` (Postgres khi `DATABASE_URL`, Supabase REST khi `JEV_SUPABASE_URL`, fallback SQLite) — đã nằm trong `HEAVY_TABLES`

**Testing**: vitest (`tests/unit/memory-ingest.test.js`), eslint, `next build --webpack`

**Target Platform**: 9router server (local), harness Pi trên macOS

**Project Type**: web-service (Next.js API) + agent extension

**Performance Goals**: Ingest batch ≤ 50 entry không thêm quá ~50ms/turn vào đường agent; extension là fire-and-forget

**Constraints**: Fail-open tuyệt đối (Constitution III); không hardcode owner/type (Constitution IV); backward-compatible payload; không đổi schema

**Scale/Scope**: Một harness (Pi) hiện tại, thiết kế mở cho harness khác qua field `harness`

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine**: PASS — thay đổi nằm trong `src/app/api/v1/memory/ingest/route.js` và `src/lib/memory/*`, không đụng `open-sse/`.
- **II. Format Fidelity**: N/A — không có translator.
- **III. Fail-Open, Degrade Gracefully**: PASS — extension nuốt mọi lỗi; route bắt lỗi từng entry; `createMemory` đã fail-open sang SQLite.
- **IV. Config-Driven, Never Hardcoded**: PASS — owner/type mapping tập trung trong một module constant; bật/tắt qua setting `memoryHarnessIngest` + env client.
- **V. Evidence-Verified Change**: bắt buộc test vitest + build trước khi coi là xong.

## Project Structure

### Documentation (this feature)

```text
specs/030-harness-memory-ingest-to-db/
├── spec.md
├── plan.md
├── data-model.md
└── quickstart.md
```

### Source Code (repository root)

```text
src/
├── app/api/v1/memory/ingest/route.js     # thêm parse + lưu entries (giữ nguyên turn ingest)
└── lib/memory/
    ├── harnessEntries.js                # MỚI: validate/normalize/mapping entry → memory
    └── evaluate.js                      # thêm metadata.source = "jev" trong fileMemory

extensions/pi/memory-ingest.ts           # hook tool_call, gom batch, gửi entries

tests/unit/
├── memory-ingest.test.js                # bổ sung test entries
└── harness-entries.test.js              # MỚI: mapping, dedupe key, truncation, config off
```

**Structure Decision**: Giữ đúng layout repo hiện có (Next.js `src/app` + `src/lib`, extension trong `extensions/pi`, vitest `tests/unit`). Không tạo package mới.

## Thiết kế chi tiết

### 1. Module `src/lib/memory/harnessEntries.js` (mới)

```js
export const HARNESS_ENTRY_LIMIT = 50;
export const HARNESS_CONTENT_MAX = 8000;

// Mapping khai báo một chỗ (Constitution IV)
export const ENTRY_TYPE_MAP = {
  "memory_write:long_term": "semantic",
  "memory_write:daily": "episodic",
  scratchpad: "working",
};

export function entryKeyOf({ sessionId, toolCallId, index, kind }) {
  return createHash("sha256")
    .update(`${sessionId}|${toolCallId ?? ""}|${index}|${kind}`)
    .digest("hex").slice(0, 16);
}

export function normalizeEntry(raw, { sessionId, harness, index }) {
  // 1. kind phải là "memory_write" | "scratchpad", ngược lại return null
  // 2. content = redact(str(raw.content)).slice(0, HARNESS_CONTENT_MAX)
  // 3. type = ENTRY_TYPE_MAP[...]; metadata = { source:"harness", kind, target/action,
  //    sessionId, harness, entryKey, status:"approved", date?, mode?, truncated }
  // 4. return { entryKey, type, content, metadata }
}
```

- `redact` import từ `evaluate.js` (đã export sẵn).
- `metadata.status = "approved"` để ghi đè default `candidate` của evaluator (createMemory merge `{status:"approved", ...data.metadata}`).

### 2. Route `src/app/api/v1/memory/ingest/route.js`

- Giữ nguyên nhánh turn: nếu có `prompt`/`response`/`tools` như cũ → `saveRequestDetail` + `scheduleSessionEval`.
- Thêm nhánh entries:
  - `entries` phải là array, cắt tối đa 50.
  - Setting `memoryHarnessIngest === false` → trả `{ ok: true, accepted: 0, skipped: entries.length }`.
  - Với từng entry: `normalizeEntry`; nếu null → skipped++. Nếu `entryKey` đã có trong batch trước đó → skipped++.
  - Dedupe bền: unique index biểu thức trên `metadata->>'entryKey'` (xem mục 2b). Trong request, gộp entry trùng key trước khi ghi.
  - Gọi `createMemory({ ownerType: "agent", ownerId: `harness:${harness}`, type, content, metadata, importance: 0.5 })` trong try/catch từng entry; lỗi unique violation (code 23505) → skipped++ (coi như đã có), lỗi khác → skipped++, log throttled.
  - Trả `{ ok: true, accepted, skipped, memories: [{ id, type, status }] }`.
- Không gọi `scheduleSessionEval` cho entries (chúng là memory đã có người ghi, không cần Jev chấm).
- Vẫn validate `sessionId` bắt buộc như hiện tại.

### 3. Extension `extensions/pi/memory-ingest.ts`

- Thêm state per turn: `pendingEntries: entry[]`.
- `pi.on("tool_call", (event) => { if (event.toolName === "memory_write" || event.toolName === "scratchpad") pendingEntries.push({ kind, toolCallId, input: event.input }); })` — chỉ đọc input, không mutate, không block.
- Trong `turn_end` hiện có: build `entries` từ `pendingEntries` (kèm index, sessionId, harness "pi"), thêm vào body POST; reset `pendingEntries`.
- Tôn trọng `NINEROUTER_MEMORY_INGEST=0` → không gửi entries (turn ingest vẫn chạy).
- Giữ fire-and-forget, timeout 5s, không retry.
- Cập nhật symlink `~/.pi/agent/extensions/9r-memory-ingest.ts` (đã trỏ vào file này).

### 2b. Dedupe bền (unique index biểu thức)

- Migration mới `src/lib/db/migrations/015-agent-memory-entry-key.js` (SQLite):
  ```sql
  CREATE UNIQUE INDEX IF NOT EXISTS idx_am_entry_key
    ON agentMemories(json_extract(metadata, '$.entryKey'))
    WHERE json_extract(metadata, '$.entryKey') IS NOT NULL;
  ```
  Dọn trùng trước khi tạo index: giữ row `createdAt` nhỏ nhất cho mỗi entryKey (DELETE các row sau).
- Postgres DDL (`src/lib/db/postgres.js`): thêm vào `DDL`
  ```sql
  CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_am_entry_key
    ON "agentMemories"((metadata->>'entryKey'))
    WHERE metadata->>'entryKey' IS NOT NULL;
  ```
- SQLite có `json_extract` (JSON1 có sẵn trong node:sqlite/better-sqlite3 hiện dùng) — kiểm tra trong migration, nếu thiếu thì no-op với comment.
- Supabase: thêm `scripts/supabase/agent-memory-entry-key.sql` (index tương đương Postgres) và ghi chú trong quickstart; không tự chạy RPC.
- Dedupe read-check (trước insert) vẫn dùng `listMemories` không hiệu quả với metadata; thay vào đó dựa vào unique violation làm cơ chế chính, nên chỉ cần gộp trùng trong request.

### 4. `src/lib/memory/evaluate.js`

- Trong `fileMemory`, metadata thêm `source: "jev"` (giữ nguyên status candidate/approved logic).

### 5. Setting

- `src/lib/db/repos/settingsRepo.js` defaults thêm `memoryHarnessIngest: true`; đọc trong route qua `getSettings().catch(() => null)` với fallback true.

## Data Model (tóm tắt)

Xem `data-model.md`. Không có bảng mới; dùng `agentMemories` hiện có:

| Trường | Giá trị harness entry |
|---|---|
| ownerType | `agent` |
| ownerId | `harness:pi` |
| type | `semantic` / `episodic` / `working` |
| content | entry đã redact, ≤ 8000 ký tự |
| metadata | `{ source:"harness", kind, target/action, sessionId, harness, entryKey, status:"approved", date?, mode?, truncated? }` |
| importance | 0.5 |
| embedding | null (v1) |

## Complexity Tracking

Không có vi phạm Constitution.

## Thứ tự thực thi

1. `harnessEntries.js` + unit test (mapping, key, truncation, redact).
2. Migration 015 + Postgres DDL + script Supabase cho unique entryKey index.
3. Route ingest nhánh entries + test (accepted/skipped/dedupe/config off/backward compat turn).
4. `evaluate.js` thêm `source:"jev"` + cập nhật test hiện có nếu cần.
5. Extension hook `tool_call` + gom batch.
6. `settingsRepo` default.
7. eslint + vitest + `next build --webpack`; test thủ công với 9router đang chạy trên :20128.
