# Data Model: Harness Memory Ingest

**Feature**: 030-harness-memory-ingest-to-db | **Date**: 2026-12-13

Không tạo bảng mới. Dùng bảng `agentMemories` hiện có (đã có trong `HEAVY_TABLES` → Postgres/Supabase/SQLite).

## Entity: Harness memory entry (payload, không lưu DB)

| Field | Type | Bắt buộc | Mô tả |
|---|---|---|---|
| kind | `"memory_write"` \| `"scratchpad"` | ✓ | Loại thao tác |
| target | `"long_term"` \| `"daily"` | khi kind=memory_write | Đích ghi của pi-memory |
| action | `"add"` \| `"done"` \| `"undo"` \| `"clear_done"` | khi kind=scratchpad | Hành động scratchpad |
| content | string | ✓ | Nội dung ghi / item text |
| mode | `"append"` \| `"overwrite"` | không | Mode của memory_write long_term |
| date | `YYYY-MM-DD` | không | Ngày log với daily |
| toolCallId | string | không | ID tool call phía pi, dùng cho entryKey |

Entry được normalize thành:

| Field | Type | Mô tả |
|---|---|---|
| entryKey | string (16 hex) | sha256(sessionId + toolCallId + index + kind), chống trùng |
| type | `semantic` \| `episodic` \| `working` | Từ ENTRY_TYPE_MAP |
| content | string ≤ 8000 | Đã redact |
| metadata | object | Xem bảng dưới |

## Mapping kind → AgentMemory

| Entry | type | metadata chính |
|---|---|---|
| memory_write long_term | `semantic` | `{ source:"harness", kind, target:"long_term", mode, status:"approved" }` |
| memory_write daily | `episodic` | `{ source:"harness", kind, target:"daily", date, status:"approved" }` |
| scratchpad | `working` | `{ source:"harness", kind, action, text, status:"approved" }` |
| Jev evaluator (fileMemory) | `episodic` | `{ source:"jev", status:"candidate" \| "approved", ...scores }` |

Metadata luôn có thêm: `sessionId`, `harness`, `entryKey`; và `truncated: true` nếu content bị cắt.

## Row trong `agentMemories` (không đổi schema)

| Cột | Giá trị harness entry |
|---|---|
| id | uuid do `createMemory` sinh |
| ownerType | `agent` |
| ownerId | `harness:pi` |
| type | theo mapping trên |
| content | entry đã redact |
| metadata | JSON (TEXT ở SQLite, jsonb/JSON ở Postgres/Supabase) |
| embedding | null (v1) |
| confidence | 1.0 (default) |
| importance | 0.5 |
| version | 1 |
| createdAt/updatedAt/lastAccessedAt | now ISO |
| expiresAt | null |

## Quan hệ & lifecycle

- Không có foreign key tới `requestDetails`; liên kết lỏng qua `metadata.sessionId`.
- Row harness approved hiển thị mặc định trong `GET /api/memory`; row Jev candidate chỉ hiện ở `status=candidate`.
- `memory_forget` phía Pi không xoá row DB trong v1 (mirror một chiều, append-only).

## Validation rules

- `entries` array ≤ 50; entry thiếu `content` hoặc `kind` lạ → skip.
- `content` sau redact rỗng → skip.
- Trùng `entryKey` trong batch → chỉ giữ entry đầu tiên.
- Trùng `entryKey` với row đã có → unique index `idx_am_entry_key` / `idx_pg_am_entry_key` từ chối insert (bền qua restart). Route coi unique violation là skipped, không phải lỗi.
- `sessionId` bắt buộc ở cấp request (400 nếu thiếu).
