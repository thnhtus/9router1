# Feature Specification: Complete Model Grouping Wiring Across All Combo Paths

**Feature Branch**: `040-grouping-fallback-completion`

**Created**: 2026-12-21

**Status**: Draft

**Input**: User description: "lên spec cho phần vá này" — hoàn thiện các đường còn thiếu của spec 037: timeout path chưa gọi injectGroupFallback và orchestrate combo chưa lọc role pool.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Failover khi member timeout/lỗi transport vẫn chọn peer tương đương (Priority: P1)

Người dùng chạy combo; model đầu tiên bị timeout hoặc lỗi mạng (không phải HTTP error). Hiện tại hệ thống chỉ `continue` sang member kế tiếp theo thứ tự gốc, bỏ qua logic grouping. Người dùng muốn mọi kiểu fail (HTTP error, timeout, exception) đều ưu tiên model cùng nhóm (cùng chức năng/tier/context) trước khi thử model khác nhóm.

**Why this priority**: Timeout là nguyên nhân fail phổ biến nhất; nếu nhánh này không grouping thì spec 037 mới chỉ hoạt động một nửa.

**Independent Test**: Cấu hình combo có model A (timeout) và peer B cùng groupKey, C khác group. Kích hoạt timeout ở A; kiểm tra B được chọn thử trước C và trace ghi `groupFallback`.

**Acceptance Scenarios**:

1. **Given** combo `[A, C, B]` với A timeout và B cùng group với A, **When** request chạy, **Then** model được thử ngay sau A là B (không phải C).
2. **Given** combo `[A, C]` với A timeout và C khác group, **When** request chạy, **Then** hệ thống vẫn thử C tiếp như cũ (không deadlock), và trace không ghi peer giả.
3. **Given** client abort khi A đang chạy, **When** request dừng, **Then** không inject peer, không thử tiếp, không đánh penalty (giữ hành vi hiện tại).
4. **Given** grouping đang bị tắt trong cấu hình, **When** A timeout, **Then** thứ tự combo gốc được giữ nguyên.

---

### User Story 2 - Orchestrate combo lọc planner/worker theo vai trò (Priority: P1)

Người dùng dùng combo strategy "orchestrate". Auto-planner và worker pool phải được lọc theo vai trò giống Plan & Execute: planner cần reasoning + context lớn, worker cần tools.

**Why this priority**: Spec 037 tuyên bố áp dụng cho cả plan-orchestrator, nhưng hiện chưa lọc planner/worker theo vai trò.

**Independent Test**: Pool có model các loại (reasoning+ctx lớn, tools không reasoning, model yếu không tools). Orchestrate tự chọn planner từ nhóm planning và worker từ nhóm execute.

**Acceptance Scenarios**:

1. **Given** combo có ít nhất 1 member reasoning + context ≥128k, **When** orchestrate chọn auto-planner (không có plannerModel chỉ định), **Then** planner là thành viên thuộc nhóm `planning`.
2. **Given** combo có ít nhất 1 member tools + context ≥64k, **When** orchestrate gán worker pool, **Then** worker pool chỉ gồm các member `execute` (không có model thiếu tools).
3. **Given** người dùng chỉ định plannerModel rõ ràng, **When** orchestrate chạy, **Then** không ghi đè lựa chọn của người dùng.
4. **Given** toàn bộ member không thỏa role filter (kết quả rỗng), **When** orchestrate chạy, **Then** fail-open dùng pool gốc như hiện tại.
5. **Given** planner đã chọn và còn worker khác, **When** gán worker pool, **Then** planner bị loại khỏi worker pool (như plan-execute).
6. **Given** orchestrate có ranker, **When** auto-planner được chọn, **Then** ranker chọn trong planning pool đã lọc; nếu ranker null/rỗng thì dùng phần tử đầu của planning pool.
7. **Given** trace được bật, **When** role filter áp dụng, **Then** trace có note `roleFilter` với role, inputCount, outputCount, excluded.

---

### User Story 3 - Quan sát được quyết định grouping trên trace (Priority: P2)

Operator khi debug combo muốn thấy ngay vì sao một model được chọn thay cho model khác ở mọi nhánh failover (kể cả timeout) và khi orchestrator lọc pool.

**Why this priority**: SC-005 của spec 037 yêu cầu xác định được "fallback sang ai" trong ≤30s.

**Independent Test**: Chạy request lỗi/timeout qua combo, đọc trace thấy note `groupFallback`/`roleFilter` với đủ trường.

**Acceptance Scenarios**:

1. **Given** timeout xảy ra và peer được inject, **When** đọc trace, **Then** có note `groupFallback` gồm `from`, `to`, `reason`.
2. **Given** trace không khả dụng/không có `note`, **When** failover xảy ra, **Then** request vẫn hoạt động và peer vẫn được inject (không throw, không ghi trace).
3. **Given** member trả request-scoped 4xx và peer cùng nhóm chưa thử, **When** failover, **Then** peer cùng nhóm được inject như nhánh HTTP error/timeout.

---

### User Story 4 - Đường lọc vai trò tường minh, dùng chung cho plan-execute/orchestrate và không dựa trên field bị serialize (Priority: P2)

Role của mỗi pha do hệ thống quyết định nội bộ (`planning`/`execute`/`tool-calling`), được truyền tường minh theo pha; không đọc từ field `role` trên request body — field này không được producer nào gán, có thể bị client điều khiển và có nguy cơ bị serialize/forward lên nhà cung cấp. Hiện có một entry smart-routing nhận `(body, models)` đọc `body.role` nhưng không có caller production (code chết/sai hợp đồng); plan-execute đang tự lọc trực tiếp còn orchestrate lọc ở một chỗ khác. Cần gom về một helper/đường lọc fail-open dùng chung và sửa/xóa entry chết.

**Why this priority**: Tránh các triển khai lọc lệch giữa những đường orchestration, bỏ API chết gây hiểu nhầm, và đóng rủi ro field điều khiển nội bộ/client-controlled ảnh hưởng routing hoặc rò lên upstream.

**Independent Test**: Qua entry thật `handlePlanExecuteChat` và `handleOrchestrateChat` (leaf `handleSingleModel` + capabilities/catalog giả lập), pool hỗn hợp được lọc đúng vai trò và cả hai đường dùng chung helper fail-open; request lên leaf/provider không chứa top-level `role` nội bộ; entry `(body, models)` cũ không còn là đường lọc sống. Không kiểm thử chỉ bằng cách gọi trực tiếp hàm lọc/race.

**Acceptance Scenarios**:

1. **Given** pha plan-execute hoặc orchestrate, **When** lọc vai trò, **Then** role được truyền như tham số nội bộ rõ ràng theo pha, không đọc từ field `role` của request body; giá trị `role` client gửi lên không được dùng điều khiển routing.
2. **Given** request được chuyển tới nhà cung cấp, **When** combo/orchestrate chạy, **Then** không có field `role` top-level nội bộ nào bị serialize lên payload (tín hiệu nội bộ dùng kênh không serialize như Symbol/options).
3. **Given** plan-execute và orchestrate, **When** áp dụng lọc, **Then** cả hai dùng cùng một helper/đường lọc fail-open; hành vi giữ pool gốc khi lỗi/rỗng là nhất quán.
4. **Given** entry smart-routing `raceSmartChoice(body, models)` đọc `body.role` không caller production, **When** hoàn thiện, **Then** nó được sửa thành nhận role tường minh và có caller thật trong orchestration (plan-execute/orchestrate) hoặc bị loại bỏ; không để code chết/sai hợp đồng.

---

### Edge Cases

- Combo chỉ có 1 member: không có peer, hành vi giữ nguyên.
- Request-scoped 4xx ở member cuối: không inject peer (không còn slot kế tiếp), trả lỗi như cũ.
- Orchestrate chỉ có 1 worker duy nhất và worker đó cũng là planner: worker pool rỗng sau exclusion → fail-open giữ worker gốc.
- Orchestrate auto-planner pool sau role filter rỗng: giữ nguyên autoPlanner heuristic như hiện tại (fail-open).
- Danh sách combo có model trùng lặp: không inject trùng model đã thử/đang chờ.
- Timeout ở member cuối cùng: không inject peer (không còn slot kế tiếp), trả lỗi như cũ.
- Peer đã nằm trong danh sách chờ phía sau: không nhân bản, giữ thứ tự tối ưu.
- Grouping bị tắt: mọi nhánh hành xử như trước spec 037.
- Orchestrate có 1 worker duy nhất: worker pool không rỗng sau filter → dùng model đó; nếu filter rỗng → giữ pool gốc.
- Planner chỉ định tường minh nhưng không hợp role: vẫn tôn trọng lựa chọn tường minh.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Mọi kiểu fail của combo member (HTTP error response — kể cả request-scoped 4xx, timeout, lỗi transport/exception, trừ client abort) MUST kích hoạt cơ chế group-aware fallback trước khi thử member kế tiếp, khi grouping được bật; cơ chế này MUST chạy cả khi trace không khả dụng.
- **FR-002**: Cơ chế group-aware fallback MUST chọn peer cùng `groupKey` trước, rồi nhóm tương đồng, rồi bất kỳ model khả dụng (theo logic grouping hiện có).
- **FR-003**: Không được inject model đã thử hoặc đã có trong danh sách chờ phía sau; không được thay đổi độ dài danh sách member (giữ index trace hợp lệ).
- **FR-004**: Client abort MUST giữ nguyên hành vi hiện tại: dừng request, không inject peer, không penalty.
- **FR-005**: Orchestrate combo MUST lọc auto-planner pool theo role `planning` (reasoning + context ≥128k) khi người dùng không chỉ định planner rõ ràng.
- **FR-006**: Orchestrate combo MUST lọc worker pool theo role `execute` (tools + context ≥64k) khi filter trả về pool không rỗng; worker pool đã lọc MUST được dùng ở mọi bước orchestrate dùng workers (danh sách worker gửi planner, phân công subtask, fan-out, failover/retry, fallback list và tóm tắt tool result).
- **FR-006a**: Planner đã chọn MUST bị loại khỏi worker pool khi còn worker khác; nếu worker pool sau exclusion rỗng thì fail-open về pool gốc.
- **FR-006b**: Auto-planner MUST được chọn bằng ranker trong planning pool đã lọc; nếu ranker null hoặc pool rỗng thì dùng phần tử đầu của planning pool (fail-open).
- **FR-007**: Lựa chọn planner/worker tường minh của người dùng MUST NOT bị ghi đè bởi role filtering.
- **FR-008**: Role filtering và group fallback MUST fail-open: lỗi hoặc pool kết quả rỗng thì dùng danh sách gốc, request không bị chặn.
- **FR-009**: Quyết định group fallback (kể cả timeout) MUST ghi trace note `groupFallback` với `from`, `to`, `reason` khi trace hỗ trợ (không có trace thì vẫn inject, chỉ bỏ qua note); role filter MUST ghi trace note `roleFilter` với `role`, `inputCount`, `outputCount`, `excluded` khi trace hỗ trợ.
- **FR-010**: Khi grouping bị tắt trong cấu hình, toàn bộ hành vi combo/orchestrate MUST giữ nguyên như trước khi có grouping.
- **FR-011**: Role cho lọc pha MUST được truyền tường minh như giá trị nội bộ theo pha (`planning`/`execute`/`tool-calling`); hệ thống MUST NOT đọc role điều khiển từ field `role` top-level của request body (kể cả giá trị client gửi lên), và MUST NOT serialize field điều khiển nội bộ đó lên payload nhà cung cấp — tín hiệu nội bộ dùng kênh không serialize (Symbol/options).
- **FR-012**: Plan-execute và orchestrate MUST dùng cùng một helper/đường lọc role fail-open; entry smart-routing `raceSmartChoice(body, models)` đọc `body.role` hiện không caller production MUST được sửa thành nhận role tường minh và có caller thật trong các đường orchestration, hoặc bị loại bỏ; không để code chết/sai hợp đồng.

### Key Entities

- **ComboMemberAttempt**: một lần thử model trong combo (model, index, kết quả: success/HTTP error/timeout/exception/abort).
- **FallbackDecision**: `from`, `to`, `groupKey` nguồn/đích, `reason`.
- **RoleFilterResult**: `role`, danh sách đầu vào, danh sách sau lọc, danh sách bị loại.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% các kiểu fail (HTTP error, timeout, transport exception) trong combo kích hoạt xem xét peer cùng nhóm trước khi thử model khác nhóm (khi còn peer cùng nhóm chưa thử).
- **SC-002**: Khi combo có peer cùng nhóm và model đầu timeout, ≥95% lần failover chọn đúng peer cùng nhóm.
- **SC-003**: Orchestrate với auto-planner chọn được model reasoning + context ≥128k trong 100% trường hợp pool có ít nhất một model như vậy.
- **SC-004**: Orchestrate worker pool loại model thiếu tools trong 100% trường hợp pool có ít nhất một worker hợp role `execute`.
- **SC-005**: Không có thay đổi hành vi khi grouping bị tắt hoặc khi người dùng chỉ định planner tường minh (0 regression so với baseline).
- **SC-006**: Overhead quyết định grouping/filtering bổ sung < 20ms p95 mỗi lần fail hoặc một lần chọn pool orchestrate.

## Clarifications

### Session 2026-12-21

- Q: Group fallback có chạy khi không có trace hỗ trợ không? → A: Có — inject peer khi grouping bật bất kể trace; chỉ ghi trace note nếu trace hỗ trợ.
- Q: Nhánh request-scoped 4xx (validation/unsupported param/context overflow) có kích hoạt group fallback không? → A: Có — mọi fallthrough sang member kế tiếp đều xem xét peer cùng nhóm, kể cả request-scoped 4xx.
- Q: Worker pool đã lọc role trong orchestrate có thay thế mọi chỗ dùng workers (planner prompt, rank assignment, fan-out, failover/retry) không? → A: Có — dùng pool đã lọc ở mọi nơi; fail-open về pool gốc nếu rỗng.
- Q: Planner đã chọn có bị loại khỏi worker pool không (giống plan-execute)? → A: Có — loại planner khỏi worker pool khi còn worker khác; fail-open nếu pool rỗng.
- Q: Auto-planner trong orchestrate chọn như thế nào khi có role filter? → A: Lọc planning pool trước, sau đó ranker chọn trong pool đó; nếu ranker null/rỗng thì dùng phần tử đầu của planning pool (fail-open).

## Assumptions

- Kế thừa nguyên năng lực và dữ liệu phân nhóm của spec 037.
- Phạm vi combo gồm: fallback, round-robin, smart, plan-execute và orchestrate.
- Cấu hình grouping đã có trong dashboard (bật/tắt, chiến lược fallback, ngưỡng context, trọng số capability, số nhóm tối đa mỗi combo) được tái sử dụng, không thêm cấu hình mới.
- Trace hiện có chấp nhận note dạng text/record mà không cần thay đổi contract.
- Combo một member và trường hợp người dùng cấu hình planner tường minh nằm ngoài thay đổi hành vi.
- Ngưỡng role lấy theo spec 037: planning = reasoning + context ≥128000; execute = tools + context ≥64000.
