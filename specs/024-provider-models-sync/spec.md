# Feature Specification: Provider Models Auto-Sync

**Feature Branch**: `024-provider-models-sync`

**Created**: 2026-12-10

**Status**: Draft

**Input**: User description: "thêm button tự sync models list cho các providers đi"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - One-Click Model List Refresh (Priority: P1)

Trên trang chi tiết của từng provider, người dùng thấy nút **"Sync models"** cạnh danh sách model. Bấm nút này sẽ tự động lấy danh sách model mới nhất từ nguồn của provider và cập nhật lại danh sách đang hiển thị, để người dùng không phải tự thêm từng model khi provider ra mắt hoặc gỡ bỏ model.

**Why this priority**: Danh sách model hiện tại là dữ liệu tĩnh/cũ, nên khi provider thay đổi model người dùng phải thêm tay hoặc chờ chu kỳ đồng bộ nền. Một nút sync chủ động giải quyết trực tiếp pain point này và là giá trị cốt lõi của feature.

**Independent Test**: Mở trang chi tiết một provider đã có kết nối, bấm "Sync models", quan sát trạng thái đang tải, rồi xác nhận danh sách model được cập nhật theo dữ liệu mới nhất từ provider mà không mất các model/alias người dùng đã tuỳ chỉnh.

**Acceptance Scenarios**:

1. **Given** một provider có kết nối hợp lệ và danh sách model đang hiển thị, **When** người dùng bấm "Sync models", **Then** nút chuyển sang trạng thái đang đồng bộ, danh sách model được làm mới từ nguồn của provider, và thông báo thành công xuất hiện khi hoàn tất.
2. **Given** người dùng đã thêm custom model / alias / tắt bớt model trước đó, **When** sync hoàn tất, **Then** toàn bộ tuỳ chỉnh của người dùng vẫn được giữ nguyên và chỉ phần model đến từ provider được cập nhật.
3. **Given** sync thất bại (provider không phản hồi, lỗi xác thực, hoặc trả dữ liệu không hợp lệ), **When** lỗi xảy ra, **Then** hệ thống hiển thị thông báo lỗi rõ ràng, danh sách model hiện tại không bị xoá hay hỏng, và người dùng có thể thử lại.

---

### User Story 2 - Safe Sync Without Data Loss (Priority: P1)

Khi đồng bộ, hệ thống chỉ cập nhật phần model lấy từ provider và tuyệt đối không làm mất dữ liệu người dùng đã tạo: custom model, alias, model bị tắt, và các override (giá, giới hạn, metadata). Nếu nguồn provider trả về danh sách rỗng hoặc lỗi một phần, danh sách cũ được giữ nguyên thay vì bị xoá trắng.

**Why this priority**: Mất dữ liệu tuỳ chỉnh khi sync là rủi ro nghiêm trọng nhất của feature; nếu không đảm bảo an toàn thì người dùng sẽ không dám dùng nút sync.

**Independent Test**: Tạo sẵn custom model, alias, model bị tắt cho một provider, chạy sync với dữ liệu nguồn thay đổi (thêm model mới, bớt model cũ, trả rỗng), rồi kiểm tra lại toàn bộ tuỳ chỉnh và hành vi giữ nguyên danh sách khi nguồn rỗng/lỗi.

**Acceptance Scenarios**:

1. **Given** provider trả về danh sách model rỗng hoặc không đọc được, **When** sync chạy, **Then** hệ thống báo không có thay đổi và giữ nguyên danh sách hiện tại, không xoá model nào.
2. **Given** provider trả về một số model lỗi định dạng trong khi các model khác hợp lệ, **When** sync chạy, **Then** chỉ các model hợp lệ được thêm/cập nhật và model lỗi bị bỏ qua kèm ghi nhận, không làm hỏng toàn bộ lần sync.
3. **Given** một model từng có trong danh sách nhưng không còn xuất hiện ở nguồn provider, **When** sync chạy, **Then** model đó không bị xoá khỏi cấu hình người dùng mà chỉ được đánh dấu/ẩn theo lựa chọn của người dùng.

---

### User Story 3 - Concurrent & Unsupported Provider Handling (Priority: P2)

Người dùng không thể kích hoạt nhiều lần sync đồng thời cho cùng một provider; nếu bấm lần nữa khi đang chạy, hệ thống thông báo đang đồng bộ. Với provider không hỗ trợ liệt kê model, nút sync không xuất hiện hoặc bị vô hiệu kèm giải thích.

**Why this priority**: Tránh request trùng lặp/race condition làm hỏng dữ liệu, đồng thời giữ trải nghiệm rõ ràng với provider không hỗ trợ.

**Independent Test**: Bấm sync liên tiếp nhiều lần và xác nhận chỉ một lần chạy; mở một provider không hỗ trợ liệt kê model và xác nhận nút sync bị ẩn/vô hiệu kèm lý do.

**Acceptance Scenarios**:

1. **Given** một sync đang chạy cho provider X, **When** người dùng bấm "Sync models" lần nữa, **Then** hệ thống không khởi tạo sync thứ hai và hiển thị trạng thái đang đồng bộ.
2. **Given** provider không hỗ trợ lấy danh sách model từ nguồn, **When** người dùng mở trang provider đó, **Then** nút "Sync models" bị ẩn hoặc vô hiệu kèm thông báo lý do.
3. **Given** provider cần xác thực nhưng kết nối đã hết hạn, **When** người dùng bấm "Sync models", **Then** hệ thống báo lỗi xác thực và hướng dẫn kết nối lại thay vì thất bại im lặng.

---

### Edge Cases

- Provider tạm thời không khả dụng hoặc phản hồi quá chậm (timeout).
- Provider áp giới hạn tần suất (rate limit) khi sync.
- Nguồn trả về danh sách rỗng, trùng lặp, hoặc model có ID không hợp lệ.
- Người dùng rời trang hoặc đóng tab khi sync đang chạy.
- Provider trả về model mới nhưng thiếu thông tin hiển thị (tên, mô tả, khả năng).
- Hai tab cùng mở một provider và cùng bấm sync.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Hệ thống MUST hiển thị nút "Sync models" trên trang chi tiết của mỗi provider có hỗ trợ lấy danh sách model.
- **FR-002**: Khi người dùng bấm nút, hệ thống MUST tự động lấy danh sách model mới nhất từ nguồn của provider và cập nhật danh sách đang hiển thị.
- **FR-003**: Hệ thống MUST hiển thị trạng thái đang đồng bộ trên nút và vô hiệu hoá nút trong suốt quá trình sync.
- **FR-004**: Hệ thống MUST hiển thị kết quả sau khi sync xong: thành công (kèm số model thêm/cập nhật) hoặc lỗi (kèm lý do và gợi ý khắc phục).
- **FR-005**: Hệ thống MUST giữ nguyên toàn bộ tuỳ chỉnh của người dùng (custom model, alias, model bị tắt, override) trong mọi lần sync.
- **FR-006**: Hệ thống MUST không xoá danh sách model hiện tại khi nguồn trả về rỗng, lỗi, hoặc dữ liệu không hợp lệ.
- **FR-007**: Hệ thống MUST ngăn nhiều sync đồng thời cho cùng một provider và thông báo khi người dùng cố kích hoạt lần nữa.
- **FR-008**: Hệ thống MUST ẩn hoặc vô hiệu hoá nút sync cho provider không hỗ trợ liệt kê model, kèm giải thích cho người dùng.
- **FR-009**: Hệ thống MUST xử lý lỗi xác thực/kết nối hết hạn với thông báo rõ ràng và hướng dẫn kết nối lại.

### Key Entities *(include if feature involves data)*

- **Provider**: Dịch vụ cung cấp model (ví dụ: OpenAI, Anthropic, Gemini), có kết nối và nguồn danh sách model riêng.
- **Model**: Một model cụ thể do provider cung cấp, gồm ID, tên hiển thị và các thuộc tính (khả năng, giới hạn, giá).
- **Model List**: Danh sách model hiện hành của provider trong hệ thống, bao gồm model lấy từ nguồn và model người dùng tự thêm.
- **User Customization**: Các thay đổi do người dùng tạo trên danh sách model (alias, tắt/bật, override, custom model) phải được bảo toàn qua sync.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Người dùng thấy phản hồi khi bấm "Sync models" trong vòng dưới 1 giây (trạng thái đang đồng bộ).
- **SC-002**: 95% lần sync với provider còn hoạt động hoàn tất thành công và danh sách model được cập nhật.
- **SC-003**: 100% lần sync giữ nguyên tuỳ chỉnh của người dùng (custom model, alias, model bị tắt, override).
- **SC-004**: 100% trường hợp lỗi (nguồn rỗng, lỗi mạng, lỗi xác thực) không làm mất hay hỏng danh sách model hiện có.
- **SC-005**: Người dùng hoàn thành việc làm mới danh sách model trong dưới 10 giây với provider phản hồi bình thường.

## Assumptions

- Mỗi provider có một nguồn danh sách model truy vấn được khi kết nối còn hợp lệ; provider không có nguồn này sẽ không hiển thị nút sync.
- Tuỳ chỉnh của người dùng được lưu tách biệt với dữ liệu model lấy từ provider, nên có thể bảo toàn khi cập nhật.
- Hệ thống đã có sẵn thông báo (toast/notification) và trạng thái tải để tái sử dụng cho phản hồi sync.
- Việc sync được thực hiện theo yêu cầu người dùng, không thay thế cơ chế đồng bộ định kỳ hiện có.
