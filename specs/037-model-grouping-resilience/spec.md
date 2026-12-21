# Feature Specification: Model Grouping for Routing Resilience

**Feature Branch**: `037-model-grouping-resilience`  
**Created**: 2026-12-18  
**Status**: Draft  
**Input**: User description: "gom nhóm models có cùng chức năng, độ chính xác, context windows lại với nhau để giảm lỗi/timeout khi dùng qua combo"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Fallback đúng model tương đương khi lỗi/timeout (Priority: P1)

Khi một model trong combo bị timeout, quota wall, hoặc lỗi tạm thời, hệ thống tự chọn model khác **tương đương** (cùng chức năng, cùng mức chất lượng, cùng ngưỡng context) để thử tiếp, thay vì nhảy sang model yếu hơn/khác khả năng gây trả lời hỏng hoặc lỗi context.

**Why this priority**: Đây là nguyên nhân trực tiếp gây fail khi chạy combo/plan-execute; fallback sai nhóm làm mất tool-call/reasoning hoặc vượt context.

**Independent Test**: Giả lập 1 model fail (timeout/quota) trong combo có >=2 model cùng nhóm; hệ thống chọn model khác cùng group key và hoàn thành request. Request không chọn model khác group key khi còn peer cùng nhóm.

**Acceptance Scenarios**:

1. **Given** combo có 2 model cùng nhóm `R|T::premium::200k-800k` và model đầu timeout, **When** router failover, **Then** model thứ hai cùng nhóm được chọn và request hoàn tất.
2. **Given** model fail nhưng không còn peer cùng nhóm, **When** failover, **Then** hệ thống mới xét nhóm gần nhất theo quy tắc hạ cấp rõ ràng (log lý do), không chọn ngẫu nhiên.

---

### User Story 2 - Gom nhóm tự động theo chức năng/độ chính xác/context (Priority: P1)

Operator cấu hình combo/pool chỉ cần biết nhóm; hệ thống tự gán mỗi model vào nhóm dựa trên: chức năng (reasoning, tool calling, vision, search, thinking…), mức chất lượng/độ chính xác (tier), và ngưỡng context window.

**Why this priority**: Không có nhóm rõ thì không thể routing/fallback ổn định; đây là nền cho P1.

**Independent Test**: Với danh sách model mẫu, hàm phân nhóm trả về cùng group key cho model có cùng capability+tier+context bucket và khác key khi khác một trong ba tiêu chí.

**Acceptance Scenarios**:

1. **Given** 2 model đều reasoning+tools, cùng tier premium, context 200k-800k, **When** tính fingerprint, **Then** cùng `groupKey`.
2. **Given** 2 model giống capability/tier nhưng một model context 128k và một model 1M, **When** tính fingerprint, **Then** khác `ctxBucket` và khác `groupKey`.
3. **Given** model có tool calling và model không có, **When** tính fingerprint, **Then** khác `capSig`.

---

### User Story 3 - Chọn model theo vai trò (planning/execute/tool-calling) (Priority: P2)

Hệ thống có thể lọc pool theo vai trò sử dụng: planning (cần reasoning mạnh, context lớn), execute/tool-calling (cần tools, ổn định), để combo ít lỗi khi đổi pha.

**Why this priority**: Giảm timeout/lỗi do dùng model yếu cho planning hoặc model không hỗ trợ tool cho execute.

**Independent Test**: Với pool hỗn hợp, bộ lọc trả về chỉ model thỏa vai trò; planner không chọn model không-reasoning khi có lựa chọn reasoning.

**Acceptance Scenarios**:

1. **Given** request cần planning, **When** chọn model, **Then** chỉ chọn model có `reasoning=true` và context >= ngưỡng planning.
2. **Given** request cần tool calling, **When** chọn model, **Then** chỉ chọn model có `tools=true`.

---

### Edge Cases

- Model thiếu metadata context/capability: gán bucket/tier `unknown`, không crash; chỉ dùng khi không còn peer đã biết rõ.
- Provider trả model alias trùng chức năng khác tên: fingerprint dựa trên capability thực tế + catalog match, không dựa tên thô.
- Nhóm chỉ có 1 model: vẫn hợp lệ, nhưng failover phải báo “no equivalent peer”.
- Catalog llm-stats thiếu/stale: vẫn nhóm được bằng capabilities+context; tier rơi về `unknown` và hệ thống không block request.
- Dữ liệu quota/stability chưa có: không dùng làm khóa nhóm bắt buộc ở v1; chỉ là tín hiệu ưu tiên khi có.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Hệ thống MUST tính được fingerprint cho mỗi model gồm: capability signature, accuracy/quality tier, context bucket, raw context.
- **FR-002**: Hệ thống MUST gán `groupKey = capSig::accTier::ctxBucket` và coi model cùng key là tương đương cho fallback.
- **FR-003**: Capability signature MUST phản ánh tối thiểu: vision, reasoning, tools/function-calling, pdf, audio/video input, search, thinking format/lock.
- **FR-004**: Context MUST được bucket hóa theo ngưỡng cố định (ví dụ <128k, 128k-200k, 200k-800k, 800k+) để tránh phân mảnh nhóm.
- **FR-005**: Accuracy tier MUST dùng tín hiệu chất lượng có sẵn (cost tier/benchmark fit) và degrade an toàn khi thiếu dữ liệu (`unknown`).
- **FR-006**: Failover trong combo/smart routing MUST ưu tiên peer cùng `groupKey` trước khi hạ cấp sang nhóm khác.
- **FR-007**: Khi hạ cấp khác nhóm, hệ thống MUST ghi rõ lý do (khác context/capability/tier) trong log/trace.
- **FR-008**: Hệ thống MUST hỗ trợ lọc theo vai trò tối thiểu: `planning`, `execute`, `tool-calling`.
- **FR-009**: Grouping MUST fail-open: lỗi đọc catalog/metadata không được chặn request; dùng dữ liệu cục bộ đã có.
- **FR-010**: Hệ thống MUST cung cấp danh sách nhóm và thành viên để dashboard/trace hiển thị (read-only ở v1).
- **FR-011**: Hệ thống MUST cung cấp trang dashboard settings (read-write) cho `modelGrouping`: bật/tắt, `fallbackStrategy`, `contextBuckets`, `capabilityWeights`, `maxGroupsPerCombo` (các key tùy chọn); đọc nhóm hiện tại từ catalog/custom models. Việc ghi settings không làm thay đổi grouping tính sẵn, chỉ điều khiển flag/strategy/buckets/weights áp dụng khi build groups.

### Key Entities

- **ModelFingerprint**: Định danh model + capSig + accTier + ctxBucket + ctxRaw + điểm fit (nếu có).
- **ModelGroup**: `groupKey`, fingerprint mẫu, danh sách model thành viên, số peer khả dụng.
- **RoutingDecision**: model đích, model được chọn, groupKey, lý do chọn/failover/hạ cấp.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% model đang serve có fingerprint/groupKey (kể cả khi thiếu catalog, với tier `unknown`).
- **SC-002**: Với các ca failover có peer cùng nhóm, >=95% lần retry chọn đúng peer cùng `groupKey`.
- **SC-003**: Số lỗi do lệch khả năng sau failover (thiếu tool/reasoning/context quá nhỏ) giảm >=50% so với baseline combo hiện tại (đo trên cùng bộ test).
- **SC-004**: Thời gian thêm cho quyết định grouping/fallback < 20ms mỗi request (p95, không tính network model).
- **SC-005**: Operator xác định được “model này thuộc nhóm nào, fallback sang ai” trong <= 30 giây qua dashboard/trace.

## Clarifications

### Session 2026-12-18
- Q: Scope apply — grouping fallback áp dụng cho combo type nào? → A: Toàn bộ: combo + plan-execute + plan-orchestrator + systemoneRouter smart routing

## Assumptions

- Dữ liệu capability hiện có (`getCapabilitiesForModel`) và catalog (`llmStats`) là nguồn sự thật ban đầu.
- Quota/stability theo thời gian thực chưa đủ chuẩn hóa; v1 chỉ dùng làm ưu tiên phụ (không khóa nhóm).
- Combo hiện có tiếp tục hoạt động; grouping là lớp chọn/fallback thêm vào, không phá contract API.
- Ngưỡng context bucket cố định đủ tốt cho v1; tinh chỉnh sau bằng dữ liệu thực tế.
- **Grouping áp dụng cho tất cả đường retry/routing: combo member failover, plan-execute (planner/worker/synthesizer), plan-orchestrator, và systemoneRouter smart pool selection.**

## Dependencies

- `open-sse/providers/capabilities.js` (capabilities + contextWindow).
- `src/lib/llmStats.js` (catalog, costTier/fitScore).
- Combo/smart routing hiện có (`open-sse/services/combo.js`, `open-sse/services/smartAutoPool.js`).
- Trace/quota telemetry hiện có để đo hiệu quả (không bắt buộc để chạy).
