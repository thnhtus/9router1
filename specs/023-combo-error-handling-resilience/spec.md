# Feature Specification: Combo Error Handling & Failover Resilience

**Feature Branch**: `023-combo-error-handling-resilience`  
**Created**: 2026-12-10  
**Status**: Draft  
**Input**: User description: "Nâng cấp cơ chế xử lý lỗi khi request gọi qua LLM trong Combo (handleComboChat, handleFusionChat, handleOrchestrateChat)"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Resilient Failover Across Fusion Judge & Orchestrate Planner (Priority: P1)

Khi người dùng gửi request vào combo chạy chế độ **Fusion** hoặc **Orchestrate**, nếu `judgeModel` (ở Fusion) hoặc `plannerModel` (ở Orchestrate) gặp lỗi (429/503, timeout, context overflow hoặc provider down), hệ thống tự động failover sang các model dự phòng khác trong combo thay vì làm hỏng toàn bộ request hoặc gọi lại chính model vừa lỗi.

**Why this priority**: Hiện tại `handleFusionChat` gọi thẳng `handleSingleModel(judgeBody, judge)` ở bước tổng hợp cuối và `handleOrchestrateChat` fallback về chính `planner` khi planner lỗi hoặc mọi worker đều fail — đây là single point of failure làm mất toàn bộ giá trị của combo.

**Independent Test**: Có thể test độc lập bằng unit test giả lập `judgeModel` / `plannerModel` trả về 503 hoặc 400 context overflow trong khi một model khác trong panel/workers trả 200 OK; request vẫn thành công và trả về câu trả lời hợp lệ.

**Acceptance Scenarios**:

1. **Given** một Fusion combo có panel `[A, B, C]` và `judge = A`, **When** `A` và `B` trả câu trả lời panel thành công nhưng `A` trả `503` hoặc `429` ở bước judge, **Then** hệ thống tự động fallback sang `B` hoặc `C` để làm judge và trả kết quả 200 OK cho client.
2. **Given** một Fusion combo mà `judge` bị lỗi `400` context overflow do `judgeBody` gộp nhiều câu trả lời panel quá dài, **When** fallback sang judge khác vẫn không đủ context, **Then** hệ thống tự động rút gọn/cắt bớt các câu trả lời panel (tránh vượt context) hoặc fallback về câu trả lời tốt nhất sẵn có.
3. **Given** một Fusion combo mà mọi model trong panel đều fail (`answers.length === 0`), **When** tất cả đã được thử, **Then** response lỗi trả về giữ nguyên thông tin `earliestRetryAfter` (nếu có) hoặc lỗi `requestScoped` đại diện thay vì luôn nuốt thành `"All fusion panel models failed"` chung chung.
4. **Given** một Orchestrate combo có `planner = A` và `workers = [B, C]`, **When** `askPlanner` fail hoặc tất cả worker fail, **Then** hệ thống fallback qua `handleComboChat` với thứ tự `[planner, ...workers]` (hoặc bỏ qua `planner` nếu `planner` vừa lỗi ở lượt đó) thay vì gọi lại thẳng `handleSingleModel(body, planner)`.
5. **Given** một Orchestrate combo hoàn thành bước worker và chuyển sang bước synthesis cuối, **When** `planner` lỗi ở bước synthesis, **Then** hệ thống tự động failover sang worker khả dụng trong combo để hoàn tất synthesis.

---

### User Story 2 - Fix Core Failover Edge Cases in `handleComboChat` (Priority: P1)

Khi một model trong combo `fallback` / `round-robin` / `smart` gặp các lỗi biên (lỗi đọc stream khi peek, transient 502/503/504, lỗi `requestScoped` 4xx, hoặc tất cả model đều lỗi), hệ thống xử lý nhất quán, không trả về stream rỗng giả tạo, không ngủ vô ích trước khi chuyển sang provider khác, và không làm méo điểm fairness của model khỏe.

**Why this priority**: Các bug/edge-case này đang trực tiếp làm giảm độ tin cậy và tăng độ trễ (TTFT) ở đường dẫn chính `handleComboChat`.

**Independent Test**: Có thể test độc lập bằng unit test cho `handleComboChat` với mock `handleSingleModel` cho từng case: `peekComboResponse` throw, 503 khi còn model sau, 400 `requestScoped`, và all-models-failed với các status khác nhau.

**Acceptance Scenarios**:

1. **Given** model 1 trả về 200 SSE nhưng `peekComboResponse` ném exception trong lúc đọc/tái tạo stream, **When** combo còn model dự phòng phía sau, **Then** hệ thống ghi nhận lỗi cho model 1, đánh dấu `trace.failed`, và **tiếp tục failover sang model 2** thay vì trả `200 data: [DONE]` rỗng. Chỉ trả rỗng/lỗi khi là model cuối cùng.
2. **Given** model 1 trả về `502`/`503`/`504` và combo vẫn còn model tiếp theo thuộc provider khác (hoặc model khác), **When** xử lý fallback, **Then** hệ thống chuyển ngay sang model kế tiếp mà **không block `setTimeout(cooldownMs)`** tới 5s; chỉ chờ cooldown nếu retry lại chính model đó hoặc ở model cuối cùng (khi cấu hình cho phép).
3. **Given** model 1 từ chối request với lỗi `requestScoped` (ví dụ 400 unsupported param / context overflow), **When** hệ thống chuyển sang model 2, **Then** model 1 **không bị tăng `fail` hay ghi `errSeq`** làm tụt hạng trong `fairnessOrdered` cho các request hoàn toàn khác sau này.
4. **Given** mọi model trong combo đều fail (không có `requestScopedResult`), **When** tổng hợp response lỗi cuối cùng, **Then** `status` và `error.message` trả về phải nhất quán từ cùng một failure đại diện (ưu tiên lỗi có ý nghĩa nhất hoặc lỗi của model đầu/cuối theo quy tắc thống nhất), và kèm thông tin tóm tắt các model đã thử trong log/trace.

---

### User Story 3 - Per-Attempt Timeout & Hedged (Speculative) Requests (Priority: P2)

Khi một provider bị treo kết nối hoặc phản hồi quá chậm (high tail latency), combo không bị kẹt vô hạn ở model đầu tiên mà tự động kích hoạt timeout theo từng lần thử hoặc bắn song song (hedged request) sang model dự phòng sau một ngưỡng chờ cấu hình được.

**Why this priority**: Giảm thiểu tail latency và tránh treo request vô hạn khi upstream giữ socket mở nhưng không stream dữ liệu.

**Independent Test**: Test với mock `handleSingleModel` có độ trễ lớn hơn `attemptTimeoutMs` hoặc `hedgeDelayMs`, xác minh model 2 được gọi đúng thời điểm và request nhanh hơn thắng cuộc, đồng thời request chậm hơn bị abort sạch sẽ.

**Acceptance Scenarios**:

1. **Given** combo được cấu hình `attemptTimeoutMs` (hoặc mặc định hợp lý cho non-stream / TTFT), **When** một model không phản hồi (không trả header hoặc không vượt qua `peekComboResponse`) trong thời gian quy định, **Then** attempt đó bị abort (`AbortController`), đánh dấu `504` timeout, và combo chuyển ngay sang model tiếp theo.
2. **Given** combo bật `hedgeDelayMs > 0` và còn ít nhất 2 model khả dụng, **When** model 1 chưa trả về `content` hợp lệ sau `hedgeDelayMs`, **Then** hệ thống giữ model 1 chạy tiếp và bắn thêm request song song sang model 2; bên nào trả về `content` hợp lệ trước sẽ được chọn và bên còn lại bị abort.
3. **Given** cả hai request hedged đều fail, **When** thu thập kết quả, **Then** vòng lặp combo tiếp tục thử các model còn lại từ vị trí kế tiếp mà không bỏ sót hoặc gọi trùng model.

---

### User Story 4 - Mid-Stream Failure Recovery (Priority: P3)

Sau khi model đã qua bước `peekComboResponse` (đã bắt đầu stream content cho client ở HTTP 200), nếu upstream bị đứt kết nối giữa chừng hoặc phát sự kiện lỗi trước khi kết thúc tự nhiên (`[DONE]` / `finish_reason`), hệ thống cố gắng nối tiếp phần nội dung còn dở bằng model dự phòng (nếu cấu hình bật) hoặc phát chunk thông báo lỗi sạch sẽ theo đúng format SSE của client.

**Why this priority**: Dù ít gặp hơn lỗi trước-first-token, nhưng khi xảy ra trên các câu trả lời dài sẽ khiến client nhận câu trả lời bị cắt cụt im lặng.

**Independent Test**: Test với mock SSE stream phát 2 chunk text hợp lệ rồi throw error trước `[DONE]`, kiểm tra cơ chế continuation/recovery nối tiếp từ model 2 hoặc emit SSE error event chuẩn.

**Acceptance Scenarios**:

1. **Given** một request streaming đã nhận được một phần text hợp lệ từ model 1 rồi stream bị ngắt bất ngờ (không có `finish_reason` hợp lệ / gặp error event), **When** `midStreamRecovery` được bật và combo còn model dự phòng, **Then** hệ thống gửi yêu cầu nối tiếp (tương tự `continueOnLength`) sang model 2 kèm phần nội dung đã stream để hoàn thiện câu trả lời.
2. **Given** model 2 cũng fail hoặc `midStreamRecovery` tắt, **When** stream lỗi giữa chừng, **Then** hệ thống kết thúc stream sạch sẽ (phát SSE error/finish hợp lệ theo translator format) và ghi nhận health/trace thất bại cho model 1.

---

### Edge Cases

- **Client chủ động ngắt kết nối (`request.signal` aborted)**: Không được fallback sang model tiếp theo hay phạt điểm health/fairness của model đang chạy; dừng vòng lặp ngay lập tức.
- **Combo chỉ có 1 model**: Không kích hoạt hedged request; nếu `attemptTimeoutMs` xảy ra thì trả 504 rõ ràng.
- **Round-robin kết hợp `maxConcurrency > 0` và Hedged request**: Khi hedged request bắn model 2, semaphore slot phải được acquire/release đúng cho cả 2 nhánh (nhánh thua bị abort phải giải phóng slot ngay).
- **200 OK non-stream hoặc stream chứa tool_calls**: `midStreamRecovery` không được tự ý nối tiếp nếu đã phát `tool_calls` dở dang (tránh làm hỏng JSON arguments của tool call); chỉ nối tiếp hoặc báo lỗi sạch.
- **Tất cả model bị bench**: `benchOrdered` vẫn giữ các model bị bench ở cuối danh sách để luôn còn ứng viên thử khi toàn bộ model khỏe đều fail.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: `handleComboChat` MUST catch exceptions from `peekComboResponse` and continue failing over to the next candidate model (only returning an empty/error response on the final candidate).
- **FR-002**: `handleComboChat` MUST NOT sleep (`setTimeout`) on `502`/`503`/`504` before trying a *different* remaining model in the combo; optional short backoff sleep MAY only apply when retrying the same model or on explicit configuration.
- **FR-003**: `handleComboChat` MUST NOT increment `fail` or update `errSeq` in `markComboMember` for `requestScoped` (4xx request-caused) errors, preserving fairness ordering for unrelated requests.
- **FR-004**: When all models in `handleComboChat` fail, the returned HTTP status and `error.message` MUST originate from a consistent representative failure (and optionally include per-attempt summary in trace/logs).
- **FR-005**: `handleFusionChat` MUST execute the final judge step through combo failover (`judge` first, falling back to remaining panel/answer models) instead of a raw single-model call, and MUST surface `earliestRetryAfter` or `requestScoped` errors when `answers.length === 0`.
- **FR-006**: `handleOrchestrateChat` MUST execute planner fallback (when `askPlanner` fails or `results.length === 0`) and final synthesis through combo failover (`[planner, ...workers]`, excluding an already-failed `planner` when appropriate) instead of calling `handleSingleModel(..., planner)` without fallback.
- **FR-007**: `handleComboChat` MUST support configurable per-attempt timeout (`attemptTimeoutMs`) via `AbortSignal` so a hung upstream connection cannot stall the fallback loop indefinitely.
- **FR-008**: `handleComboChat` SHOULD support optional hedged/speculative retry (`hedgeDelayMs`, off by default or configurable per combo) with clean cancellation (`AbortController`) of the slower branch.
- **FR-009**: Combo streaming pipeline SHOULD support optional mid-stream failure recovery (for prose responses without partial tool calls) and MUST respect client `AbortSignal` without triggering failover or health penalties.

### Key Entities

- **ComboAttemptResult**: Kết quả chuẩn hóa của mỗi lần thử model trong combo (`status`, `kind`, `errorText`, `retryAfter`, `requestScoped`, `timedOut`).
- **ComboHealthState** (`comboFairness`): Trạng thái `ok`, `fail`, `failStreak`, `benchUntil`, `errSeq` của từng model trong combo; tách biệt lỗi của model/provider với lỗi `requestScoped`.
- **ComboStrategyConfig**: Cấu hình per-combo (`attemptTimeoutMs`, `hedgeDelayMs`, `midStreamRecovery`, `dropFails`, `maxConcurrency`) lưu trong settings của combo.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% các kịch bản lỗi `judge` (Fusion) và `planner` (Orchestrate) trong unit test đều tự động failover sang model dự phòng thành công khi còn ít nhất 1 model khỏe.
- **SC-002**: Thời gian chuyển đổi (failover latency) khi gặp `502`/`503`/`504` và còn model dự phòng khác giảm từ tối đa `5000ms` xuống `< 50ms` (không sleep giữa các model khác nhau).
- **SC-003**: Lỗi `requestScoped` (400) không làm thay đổi thứ tự `fairnessOrdered` của model cho các request hợp lệ kế tiếp (xác minh qua unit test).
- **SC-004**: Khi một model bị treo vô hạn, request vẫn hoàn thành qua model dự phòng trong khoảng `attemptTimeoutMs + thời gian model 2` thay vì treo vô hạn.
- **SC-005**: Toàn bộ unit test hiện có (`tests/unit/combo-*.test.js`) tiếp tục pass 100% không regression.

## Assumptions

- `handleSingleModel(body, modelStr, ...)` có thể nhận (hoặc truyền tiếp) `AbortSignal` để hủy request upstream khi timeout, hedge thua, hoặc client ngắt kết nối.
- Các cấu hình mới (`attemptTimeoutMs`, `hedgeDelayMs`, `midStreamRecovery`) đều có giá trị mặc định an toàn (backward-compatible) để không làm thay đổi hành vi ngoài ý muốn của các combo hiện tại.
- Giao diện Dashboard (Combo settings modal) chỉ cần expose các tùy chọn mới nếu người dùng cần tinh chỉnh; ở giai đoạn đầu có thể cấu hình qua `comboStrategies[name]` và mặc định hợp lý.
