# Feature Specification: Đồng bộ pi-memory vào DB thật (Harness Memory Ingest)

**Feature Branch**: `030-harness-memory-ingest-to-db`

**Created**: 2026-12-13

**Status**: Draft

**Input**: User description: "nâng cấp phần này để ghi vào db thật được không" → "làm theo hướng khuyến nghị đi, /speckit.specify lên plan chi tiết trước khi làm"

## Bối cảnh

Agent memory của Pi hiện là các file markdown (`~/.pi/agent/memory/`: `MEMORY.md`, `SCRATCHPAD.md`, `daily/*.md`) do package `pi-memory` quản lý, và chỉ mục tìm kiếm qmd (SQLite). 9router đã có hạ tầng DB thật cho memory (`agentMemories` → Postgres khi có `DATABASE_URL`, Supabase REST khi `JEV_SUPABASE_URL`, fallback SQLite) cùng API `/api/memory`. Tuy nhiên các lần ghi memory từ harness Pi hiện chỉ nằm trong `requestDetails` dưới dạng tool args, chưa được lưu thành memory row có cấu trúc.

Hướng khuyến nghị: **giữ markdown làm source of truth**, mirror các thao tác ghi của pi-memory xuống DB thật qua endpoint ingest hiện có. Không fork/patch package `pi-memory`.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Mirror memory_write long-term vào DB (Priority: P1)

Khi agent gọi `memory_write` với `target: long_term` (append hoặc overwrite), 9router lưu nội dung đó thành một row `agentMemories` (ownerType `agent`, ownerId `harness:pi`, type `semantic`), có metadata phân biệt harness và target, để dashboard/API memory đọc được.

**Why this priority**: Đây là dữ liệu bền vững quan trọng nhất (quyết định, preference, fact). Mất nó là mất giá trị cốt lõi của mirror.

**Independent Test**: Gọi `POST /api/v1/memory/ingest` với body `entries: [{ kind: "memory_write", target: "long_term", content: "...", mode: "append" }]` → response 200 có `memories: [{ id, status: "approved" }]` → `GET /api/memory?ownerId=harness:pi` trả về row vừa ghi.

**Acceptance Scenarios**:

1. **Given** 9router đang chạy và extension ingest được bật, **When** agent ghi MEMORY.md (append), **Then** một row `agentMemories` mới xuất hiện với `content` chứa nguyên văn entry (đã redact secrets) và `metadata.kind = "memory_write"`, `metadata.target = "long_term"`, `metadata.status = "approved"`.
2. **Given** cùng một entry được retry (lỗi mạng), **When** extension gửi lại với cùng `entryKey`, **Then** không tạo row trùng.
3. **Given** 9router tắt, **When** agent ghi MEMORY.md, **Then** pi-memory vẫn ghi file bình thường, extension không throw và không làm hỏng turn của agent.

---

### User Story 2 - Mirror daily log và scratchpad với đúng semantics (Priority: P2)

Các lần ghi `memory_write` với `target: daily` và các thao tác `scratchpad` (add/done/undo/clear_done) được mirror với type `episodic`/`working` và metadata mô tả hành động, để lịch sử làm việc theo ngày và checklist truy được từ DB.

**Why this priority**: Daily/scratchpad là dữ liệu tần suất cao, giá trị truy vấn thấp hơn long-term nhưng hoàn thiện bức tranh "agent đã làm gì".

**Independent Test**: Gửi `entries: [{ kind: "memory_write", target: "daily", content: "..." }, { kind: "scratchpad", action: "done", text: "..." }]` → hai row với type `episodic` và `working`, `metadata.status = "approved"`.

**Acceptance Scenarios**:

1. **Given** extension bật, **When** agent append daily log, **Then** row `episodic` với `metadata.date` = ngày log.
2. **Given** agent đánh dấu scratchpad item done, **When** extension gửi batch, **Then** row `working` với `metadata.action = "done"` và `metadata.text` = item đã match.
3. **Given** một batch gồm nhiều entry, **When** gửi tới ingest, **Then** tất cả entry hợp lệ được lưu (batch tối đa 50), entry lỗi bị bỏ qua mà không làm hỏng cả batch.

---

### User Story 3 - Candidate memory từ Jev evaluator ở trạng thái candidate (Priority: P3)

Memory do evaluator Jev tự đề xuất (fileMemory trong `evaluate.js`) đã được lưu với `metadata.status = "candidate"`. Bổ sung metadata nguồn để phân biệt với entry harness gửi trực tiếp (approved).

**Why this priority**: Đã có sẵn phần lớn; chỉ cần làm rõ phân biệt nguồn và trạng thái để dashboard review không nhầm.

**Independent Test**: Chạy `evaluateSession` (force) → row có `metadata.status = "candidate"`, `metadata.source = "jev"`; row từ ingest có `metadata.source = "harness"`.

**Acceptance Scenarios**:

1. **Given** Jev đề xuất memory, **When** lưu, **Then** `metadata.status = "candidate"` và xuất hiện trong `GET /api/memory?status=candidate`.
2. **Given** memory từ harness ingest, **When** list mặc định, **Then** nó hiển thị ở `status=approved` và không nằm trong queue review candidate.

---

### User Story 4 - Cấu hình bật/tắt và quan sát (Priority: P3)

Người vận hành có thể tắt mirror (setting trong 9router hoặc env trên máy Pi), và xem các memory đã mirror qua dashboard memory hiện có.

**Why this priority**: Tránh ghi DB ngoài ý muốn và cho phép debug khi extension lỗi.

**Independent Test**: Đặt setting `memoryHarnessIngest = false` → ingest trả `accepted: 0, skipped: n`; bật lại → ghi bình thường.

**Acceptance Scenarios**:

1. **Given** mirror bị tắt, **When** extension gửi entries, **Then** endpoint trả 200 với `accepted: 0, skipped: n`, không ghi row nào.
2. **Given** mirror bật, **When** dashboard memory lọc `ownerId=harness:pi`, **Then** thấy các entry đã mirror kèm metadata target/kind.

### Edge Cases

- 9router không chạy → extension bỏ qua lặng lẽ (không retry, không queue) trong v1; hành vi này giống turn ingest hiện tại.
- Nội dung chứa secret (API key, token) → phải đi qua `redact()` trước khi lưu, như turn ingest hiện đã làm.
- Nội dung quá dài → giới hạn 8000 ký tự như `/api/memory` POST; phần vượt bị cắt và metadata ghi `truncated: true`.
- Entry trùng (retry cùng entryKey) → bỏ qua (idempotent), không tạo row thứ hai.
- Payload sai (thiếu sessionId hoặc entries không phải array) → 400, không đụng DB.
- DB backend không khả dụng (Postgres lỗi) → `createMemory` fail-open rơi về SQLite như hiện tại; ingest vẫn trả 200 nếu ít nhất xử lý xong.
- Hai process 9router cùng nhận entry trùng → unique index trên `metadata.entryKey` đảm bảo chỉ một row được tạo.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Extension Pi MUST hook sự kiện `tool_call` của pi (không chỉ `turn_end`) và nhận diện tool `memory_write` cùng `scratchpad` để thu thập thao tác ghi memory.
- **FR-002**: Extension Pi MUST gom các entry vào một batch gửi sau khi turn kết thúc (`turn_end`) qua cùng channel HTTP với turn ingest, không chặn agent.
- **FR-003**: Endpoint `POST /api/v1/memory/ingest` MUST chấp nhận field `entries` (array, tối đa 50) mà không phá vỡ payload turn cũ (backward compatible).
- **FR-004**: Mỗi entry MUST có `entryKey` (hash ổn định từ sessionId + toolCallId + index) để chống trùng khi retry.
- **FR-005**: Ingest MUST lưu mỗi entry thành row `agentMemories` qua `createMemory()` với `ownerType: "agent"`, `ownerId: "harness:<name>"`.
- **FR-006**: Mapping type MUST là: `memory_write` long_term → `semantic`; `memory_write` daily → `episodic`; `scratchpad` → `working`.
- **FR-007**: Ingest MUST lưu `metadata` gồm `source: "harness"`, `kind`, `target`/`action`, `sessionId`, `entryKey`, `status: "approved"` (ghi đè default), và `harness`.
- **FR-008**: Nội dung entry MUST được redact secrets và cắt tối đa 8000 ký tự trước khi lưu.
- **FR-009**: Ingest MUST bỏ qua entry đã tồn tại (cùng `entryKey`) một cách bền vững qua các lần restart process.
- **FR-010**: Mirror MUST bật/tắt được qua cấu hình (setting 9router `memoryHarnessIngest`, mặc định bật; env `NINEROUTER_MEMORY_INGEST=0` trên máy Pi để tắt từ client).
- **FR-011**: `fileMemory` của Jev evaluator MUST thêm `metadata.source = "jev"` và giữ `status: "candidate"` (hoặc `approved` khi auto-approve) như hiện tại.
- **FR-012**: Extension MUST fail-open: mọi lỗi HTTP/parse bị nuốt lặng lẽ, không ảnh hưởng turn hay tool result của agent.
- **FR-013**: Ingest MUST trả `{ ok, accepted, skipped, memories: [{ id, status, type }] }` để extension/dashboard debug được.

### Key Entities

- **Harness memory entry**: Một thao tác ghi memory của agent, gồm `entryKey`, `kind` (`memory_write` | `scratchpad`), `target` (`long_term` | `daily`), `action` (scratchpad), `content`, `sessionId`, `harness`.
- **AgentMemory row** (`agentMemories`): Row lưu memory với `ownerType`, `ownerId` (`harness:pi`), `type` (`semantic`/`episodic`/`working`), `content`, `metadata` (JSON chứa status, source, entryKey...).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% các lần `memory_write`/`scratchpad` thành công trong một session thử nghiệm xuất hiện đúng một row trong `agentMemories` (không trùng, không thiếu).
- **SC-002**: Khi 9router tắt hoặc trả 500, agent vẫn hoàn thành turn bình thường (không tăng latency > 5s, không lỗi hiển thị).
- **SC-003**: Retry cùng payload 3 lần không tạo quá 1 row cho mỗi entryKey.
- **SC-004**: Với `DATABASE_URL` được set, các row harness memory nằm trên Postgres (kiểm chứng qua `pgQuery`), không chỉ SQLite.
- **SC-005**: Không có secret dạng token/API key xuất hiện trong `content` của bất kỳ row nào (test với payload chứa Bearer token).

## Assumptions

- Giữ markdown làm source of truth; DB chỉ là mirror một chiều (Pi → 9router), không ghi ngược về file.
- Không tạo embedding cho row harness memory trong v1 (retrieval theo vector chỉ dành cho memory Jev); có thể bổ sung sau.
- Owner mặc định là `harness:pi` (theo `harness` field gửi lên), không gắn với API key người dùng.
- Extension nằm trong repo tại `extensions/pi/memory-ingest.ts` và được symlink vào `~/.pi/agent/extensions/`.
- Không thay đổi cột của bảng `agentMemories`; chỉ thêm unique index biểu thức trên `metadata->>'entryKey'` (migration mới + DDL Postgres).
- Session không có entries memory thì endpoint xử lý turn ingest như hiện tại.
