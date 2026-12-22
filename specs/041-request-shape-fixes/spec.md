# Feature Specification: Request-Shaping Fixes for Combo Failed Rate

**Feature Branch**: `041-request-shape-fixes`

**Created**: 2026-12-21

**Status**: Draft

**Input**: User description: "lên plan chỉnh sửa đi" — kế hoạch chỉnh sửa request shaping để giảm tỉ lệ failed cao của combo auto (đoạn dữ liệu: ~4061/6316 request hôm nay là FAILED, chủ yếu HTTP 400 request-scoped do request vi phạm constraint của model: `max_tokens` cap, tool schema không tương thích, prompt vượt prompt limit).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Chuẩn hóa request shape trước khi dispatch qua combo (Priority: P1)

Khi request đi qua combo (fallback/round-robin/smart), hệ thống phải chuẩn hóa request theo constraint của từng model trước khi dispatch, để request không bị gửi đến model từ chối do lệch request shape (max_tokens vượt cap, tools không được model hỗ trợ, prompt vượt prompt limit).

**Why this priority**: Đây là nguyên nhân chiếm phần lớn failed hôm nay (~79% là HTTP 400 request-scoped). Nếu request được làm hợp lệ trước dispatch thì các model "khỏe" không bị phạt health (request-scoped 4xx phải không đụng member health theo spec 023), và không còn wasted round-trip lên model từ chối.

**Independent Test**: Unit test với mock capability table (max_tokens cap, prompt limit, tools support) và mock handleSingleModel: request vi phạm constraint của model A phải không tạo attempt cho A.

**Acceptance Scenarios**:

1. **Given** model A có `max_tokens` cap = 1000 (từ catalog capability hoặc học từ 400 "max_tokens must be at most N"), **When** request có `max_tokens` = 4000, **Then** attempt cho A clamp `max_tokens` ≤ 1000 và request không nhận lỗi 400 do cap.
2. **Given** model B capability `tools` = false, **When** request chứa tools, **Then** attempt cho B không chứa tools (tools bị strip cho model B); B không bị skip/demote chỉ vì request chứa tools.
3. **Given** model C prompt limit = 12288 tokens, **When** request ước tính ~38000 tokens, **Then** C bị skip/demote trước dispatch (không tạo attempt cho C).
4. **Given** constraint của model chưa biết (không có catalog capability, chưa học từ 400), **When** request vi phạm, **Then** fail-open giữ request nguyên (không strip tools, không clamp max_tokens, không skip).
5. **Given** model A nhận request-scoped 4xx (validation/unsupported param/context overflow) và model B khỏe, **When** request dispatch qua combo, **Then** model A không tăng failStreak/errSeq/bench (không đụng member health); request failover sang B.

### User Story 2 - Học prompt limit từ 400 cho mọi combo lồng (Priority: P2)

Hệ thống phải học prompt limit từ các 400 của upstream ("prompt token count of X exceeds the limit of Y") và áp dụng cho mọi combo (bao gồm các combo lồng như `auto = [worker, brain, council]`), để request vượt limit không tạo attempt cho model có limit nhỏ hơn.

**Why this priority**: Spec 018 đã học prompt limit cho (provider, model); mở rộng để các free model nhận được, và đảm bảo việc học được dùng chung ở mọi combo.

**Independent Test**: Dispatch request lớn đến model không biết limit, mô phỏng upstream 400 có chứa limit, sau đó dispatch request lớn tiếp: model bị skip, không tạo attempt.

**Acceptance Scenarios**:

1. **Given** model (provider/model) nhận 400 "prompt token count of X exceeds the limit of Y", **When** xử lý lỗi, **Then** limit Y được lưu cho (provider, model).
2. **Given** model có limit đã học, **When** request ước tính tokens vượt limit, **Then** model bị skip trước dispatch (không tạo attempt).
3. **Given** model phục hồi (request thành công dưới limit), **When** cập nhật, **Then** limit đã học được giữ nguyên (không bị xóa).

### User Story 3 - Chia sẻ member health giữa combo lồng (Priority: P2)

Member health/bench state phải là key theo model (không theo comboName), để combo lồng (`auto` chứa `worker`/`brain`/`council`) cùng phản ứng với model bị bench/fail.

**Why this priority**: Hiện tại fairness/bench state được key theo comboName; một model bị bench ở combo con vẫn dẫn đầu trong combo cha, làm tăng failed attempts.

**Independent Test**: Mark model M bị bench qua combo "worker"; sau đó chạy combo "auto" với M và model khác khỏe; kiểm tra ordering của auto đẩy M sau model khỏe.

**Acceptance Scenarios**:

1. **Given** model M đang trong bench window (benchUntil trong tương lai) trong state theo model, **When** combo "auto" tính thứ tự, **Then** M được đẩy sau các model khỏe (bench ordering áp dụng).
2. **Given** model M nhận 2 lần lỗi (transient/quota) qua các combo khác, **When** combo "auto" tính thứ tự, **Then** M bị bench (COMBO_BENCH_MIN_FAILS = 2) và demoted.
3. **Given** model M phục hồi (ok) qua một combo, **When** combo "auto" tính thứ tự, **Then** M được đưa lên đầu (bỏ bench) nếu trong cửa sổ.

### User Story 4 - Ghi traceId cho mọi attempt của một request (Priority: P2)

Mọi attempt của một request (thành công hoặc failed) phải ghi cùng traceId, để dashboard phân biệt attempt failed khỏi request failed cuối cùng (theo spec 033: request count tính theo request thành công).

**Why this priority**: Hiện tại usageHistory/requestDetails không gắn traceId cho các attempt, khiến không thể đo lường đúng tỉ lệ failed attempt vs request failed.

**Independent Test**: Request có attempt 429 rồi thành công: mọi attempt cùng traceId; dashboard hiển thị request thành công với 1 attempt failed.

**Acceptance Scenarios**:

1. **Given** request có traceId, **When** các attempt của request được ghi, **Then** mọi attempt cùng traceId.
2. **Given** request có attempt 429 rồi thành công, **When** đọc dashboard, **Then** request hiển thị thành công với 1 attempt failed (không phải request failed).
3. **Given** request tất cả attempt fail, **When** đọc dashboard, **Then** request hiển thị failed với các attempt detail.

### Edge Cases

- Constraint của model chưa biết: fail-open, giữ request nguyên (không strip tools, không clamp max_tokens, không skip).
- Nhiều constraint bị vi phạm của cùng model: model bị skip nếu bất kỳ constraint nào vi phạm (điều kiện skip là "bất kỳ" constraint vi phạm).
- Combo một model: không có skip ngoài điều kiện prompt limit vi phạm.
- Request có tools nhưng không có model nào capability tools = true: fail-open, request vẫn dispatch, mỗi model trả lời không dùng tools.
- Request-scoped 4xx (validation/unsupported param/context overflow) vẫn không đụng member health (giữ nguyên theo spec 023).
- max_tokens bị clamp cho model A: constraint này chỉ áp dụng cho attempt của A; request vẫn được gửi cho model khác với max_tokens gốc (nếu model khác không có cap).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST chuẩn hóa `max_tokens` cho mỗi model theo model `max_tokens` cap (từ catalog capability hoặc học từ 400 "max_tokens must be at most N") trước khi dispatch; `max_tokens` của attempt cho model phải không vượt cap.
- **FR-002**: System MUST lọc/strip tools cho attempt của model khi model capability (key theo (provider, model)) nói `tools` = false; khi capability không biết, fail-open giữ nguyên request (không strip, không skip model).
- **FR-003**: System MUST kiểm tra estimated tokens against model prompt limit và skip/demote model có prompt limit < estimated tokens trước dispatch (không tạo attempt cho model bị skip).
- **FR-004**: Hệ thống MUST học prompt limit từ 400 của upstream và lưu cho (provider, model); việc học được phải áp dụng cho mọi combo (shared qua model key).
- **FR-005**: Member health/bench state MUST được key theo model (không theo comboName) để combo lồng share trạng thái.
- **FR-006**: Mọi attempt của mọi request MUST ghi cùng traceId (usageHistory/requestDetails).
- **FR-007**: Request-scoped 4xx (validation/unsupported param/context overflow) MUST không đụng member health (không tăng failStreak/errSeq/bench) — giữ nguyên hành vi hiện tại theo spec 023.

### Key Entities

- **ModelShapeConstraint**: `maxTokensCap`, `promptTokenLimit`, `toolsSupported` (null = không biết); được key theo (provider, model).
- **MemberHealthState**: trạng thái health/bench theo model (shared qua model key).
- **UsageAttempt**: một attempt của request (traceId, model, status, error).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% request có request shape vi phạm constraint đã biết của model bị xử lý trước dispatch (không tạo attempt cho model bị skip/vi phạm).
- **SC-002**: ≥95% request-scoped 400 do request shape lệch (max_tokens > cap, tools unsupported, prompt > limit) giảm xuống 0 trong kiểm thử.
- **SC-003**: 0 request bị lỗi 400 vì request shape lệch (trong tập smoke).
- **SC-004**: Mọi attempt của một request cùng traceId.
- **SC-005**: Dashboard phân biệt attempt failed khỏi request failed cuối cùng (request thành công có k attempt failed hiển thị thành công).
- **SC-006**: Overhead của chuẩn hóa request shape (clamp max_tokens, strip tools, skip model vượt prompt limit) < 20ms p95 mỗi lần.

## Clarifications

### Session 2026-12-21

- Q: Request-scoped 4xx có đụng member health không? → A: Không — giữ nguyên hành vi hiện tại theo spec 023.
- Q: Constraint chưa biết (không catalog, chưa học) thì xử lý thế nào? → A: Fail-open — giữ request nguyên, không strip tools, không clamp max_tokens, không skip model.
- Q: Tool gating khi model không hỗ trợ tools? → A: Strip tools cho attempt của model đó; nếu model cuối cùng không hỗ trợ tools và request bắt buộc tools thì fail-open, request vẫn dispatch (model trả lời không dùng tools).
- Q: Khóa của ModelShapeConstraint là gì? → A: (provider, model).
- Q: Khi model capability tools = false và request chứa tools thì policy là gì? → A: Strip tools cho attempt của model đó (request vẫn dispatch, model đó được thử với tools bị loại bỏ).
- Q: Target overhead cho request normalization là gì? → A: < 20ms p95 mỗi lần.
- Q: traceId của attempt áp dụng cho request nào? → A: Mọi request (mọi attempt của một request).
- Q: Phạm vi có mở rộng sang fusion/orchestrate không? → A: Không (giữ ngoài phạm vi).

## Assumptions

- Constraint metadata có sẵn từ model catalog/registry; khi không biết thì fail-open (không suy đoán).
- Scope gồm các strategy của `handleComboChat`: fallback, round-robin, smart (fusion/orchestrate ngoài phạm vi).
- estimated tokens của request dùng cùng công thức hiện tại (applyContextLimitPrecheck).
- Không đổi hành vi request-scoped 4xx theo spec 023 (không thêm demote/bench cho 4xx).
