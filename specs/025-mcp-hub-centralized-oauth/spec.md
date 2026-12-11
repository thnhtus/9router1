# Feature Specification: Tập trung OAuth cho MCP trên Hub 9router1

**Feature Branch**: `[025-mcp-hub-centralized-oauth]`

**Created**: 2026-12-11

**Status**: Draft

**Input**: Mô tả từ người dùng: "Nâng cấp cơ chế OAuth thẳng trên 9router1 rồi pi chỉ cần gọi qua được (pi không cần tự làm OAuth/reauth cho các MCP tool)."

> Ghi chú: các tiêu đề mục giữ nguyên tiếng Anh để công cụ Spec Kit (plan/tasks) phân tích ổn định; nội dung đã dịch sang tiếng Việt.

## Clarifications

### Session 2026-12-11

- Q: Phạm vi áp dụng OAuth? → A: Hub tự dò (probe 401 hoặc metadata OAuth của upstream) và tự gắn chế độ hub-lo-OAuth cho server HTTP/SSE cần OAuth.
- Q: Luồng OAuth dùng cho server HTTP/SSE? → A: Authorization code + PKCE + state; hub là redirect endpoint nhận callback.
- Q: Số kết nối OAuth mỗi server? → A: Một kết nối OAuth dùng chung cho mỗi MCP server (toàn hub).
- Q: Provider không hỗ trợ đăng ký client tự động? → A: Ưu tiên đăng ký tự động, có fallback nhập clientId/clientSecret thủ công.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Hub lo OAuth, Pi chỉ gọi tool (Priority: P1)

Người dùng đăng ký một MCP server cần OAuth. Sau khi hoàn tất cấp quyền OAuth **một lần** trên 9router1, Pi có thể gọi các tool của MCP server đó thông qua MCP hub của 9router1 mà không cần thực hiện thêm bất kỳ bước OAuth nào ở phía Pi.

**Why this priority**: Đây là điểm ma sát lớn nhất hiện nay (mỗi client phải tự chạy OAuth/reauth). Loại bỏ nó giúp dùng tool ổn định và giảm hỗ trợ vận hành.

**Independent Test**: Kiểm thử độc lập bằng cách (1) khởi tạo OAuth cho một MCP server trên hub 9router1, sau đó (2) gọi tool của server đó từ Pi và xác nhận không phát sinh thêm bước OAuth nào ở Pi.

**Acceptance Scenarios**:

1. **Given** một MCP server đã đăng ký trong 9router1 và yêu cầu OAuth, **When** người dùng hoàn tất cấp quyền OAuth qua hub, **Then** các lần gọi tool tiếp theo từ Pi thành công mà Pi không khởi tạo hay yêu cầu OAuth.
2. **Given** Pi đã được cấu hình truy cập MCP hub, **When** Pi gọi một tool thuộc server cần OAuth, **Then** hub dùng credential OAuth đã lưu và trả kết quả tool thành công (hoặc thông báo rõ "cần kết nối lại" nếu thiếu credential).

---

### User Story 2 - Token hết hạn thì hub báo connect lại rõ ràng (Priority: P2)

Khi token OAuth hết hạn hoặc bị thu hồi, hub phát hiện và hướng dẫn người dùng kết nối lại OAuth trên 9router1; phía Pi nhận được lỗi có thể hành động ngay.

**Why this priority**: Tránh lỗi im lặng và rút ngắn thời gian khắc phục.

**Independent Test**: Mô phỏng một phiên OAuth hết hạn/bị thu hồi, sau đó xác nhận Pi nhận được lỗi "cần kết nối lại OAuth" rõ ràng.

**Acceptance Scenarios**:

1. **Given** credential OAuth của server không còn hợp lệ (hết hạn/thu hồi), **When** Pi gọi một tool được bảo vệ, **Then** hub trả lỗi nêu rõ cần xác thực lại OAuth.
2. **Given** người dùng đã kết nối lại OAuth trên 9router1, **When** Pi gọi lại cùng tool đó, **Then** lệnh gọi thành công.

---

### User Story 3 - Bảo mật: Pi không bao giờ nhận raw token (Priority: P3)

Token OAuth (access/refresh) chỉ được xử lý và lưu trên 9router1. Pi chỉ nhận kết quả tool hoặc thông điệp chẩn đoán đã được che (redacted), không nhận credential gốc.

**Why this priority**: Credential không được rò rỉ qua ranh giới tin cậy.

**Independent Test**: Soát log/chẩn đoán của hub để đảm bảo không có token, và kiểm tra phản hồi/lỗi phía Pi không chứa token gốc.

**Acceptance Scenarios**:

1. **Given** một lần gọi tool được bảo vệ sinh ra chẩn đoán hoặc lỗi, **When** Pi nhận phản hồi, **Then** không có token OAuth (access/refresh) nào xuất hiện trong dữ liệu Pi thấy.
2. **Given** hub đang lưu credential OAuth, **When** trạng thái kết nối OAuth được xem qua công cụ của hub, **Then** các giá trị nhạy cảm được che/mask khi hiển thị.

---

### Edge Cases

- Người dùng huỷ giữa bước cấp quyền OAuth → hub phải báo lý do thất bại rõ ràng và cho phép thử lại.
- Có lệnh gọi tool từ Pi đến đúng lúc hub đang trong tiến trình OAuth → hub phải hoặc chờ/thử lại, hoặc trả trạng thái "đang cần/đang kết nối OAuth" rõ ràng.
- Server bị cấu hình "hub lo OAuth" nhưng upstream vẫn đòi credential trực tiếp → hub trả lỗi cấu hình và đánh dấu server ở trạng thái cần xác thực.
- Nhiều lệnh gọi tool đồng thời khi token vừa hết hạn → chỉ được phát sinh **một** luồng refresh; các lệnh còn lại chờ kết quả refresh thay vì refresh song song.
- Tự dò OAuth cho một server HTTP/SSE bị sai (upstream trả 401 vì lý do khác, ví dụ API key hết hạn) → người dùng phải ghi đè được để tắt xử lý OAuth, và hub phải giữ nguyên hành vi dùng credential khai báo sẵn.
- Server không phải HTTP/SSE (ví dụ chạy cục bộ qua stdio) không thuộc phạm vi tự dò OAuth → vẫn dùng env/headers như trước, không bị đánh dấu cần OAuth.
- Callback OAuth bị gọi lại lần hai với cùng `state`/`code` (double-submit, refresh trang) → lần đầu thành công, các lần sau bị từ chối nhưng không được xoá credential đã lưu thành công.
- Provider không hỗ trợ PKCE → hệ thống báo không hỗ trợ an toàn thay vì âm thầm hạ cấp bảo mật.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Hệ thống PHẢI hỗ trợ MCP server cần OAuth theo hướng toàn bộ việc cấp quyền và làm mới credential OAuth do MCP hub của 9router1 đảm nhiệm; chế độ này là **mặc định tự động** cho mọi server HTTP/SSE cần OAuth, không phụ thuộc người dùng bật cờ thủ công.
- **FR-002**: Hệ thống PHẢI cho phép người dùng khởi tạo kết nối OAuth cho một MCP server ngay trong luồng của hub 9router1.
- **FR-003**: Hệ thống PHẢI lưu credential OAuth trên 9router1 và tự động dùng chúng cho các lệnh gọi tool do Pi khởi tạo.
- **FR-004**: Hệ thống PHẢI trả cho Pi lỗi rõ ràng, có thể hành động khi credential OAuth thiếu/hết hạn/bị thu hồi (ví dụ: "Kết nối lại OAuth trong MCP Hub").
- **FR-005**: Hệ thống PHẢI ngăn token OAuth gốc xuất hiện trong kết quả tool, payload lỗi, hoặc log chẩn đoán công khai.
- **FR-006**: Hệ thống PHẢI hỗ trợ xác thực lại: sau khi kết nối lại credential trên 9router1, lệnh gọi tool từ Pi PHẢI thành công mà Pi không phải làm OAuth.
- **FR-007**: Hệ thống PHẢI đảm bảo mọi lệnh gọi tool đều đi qua hub (không có đường tắt bỏ qua kiểm soát credential của hub).
- **FR-008**: Hệ thống PHẢI tự phát hiện server HTTP/SSE yêu cầu OAuth (dựa trên phản hồi 401 hoặc metadata OAuth công bố của upstream) và tự gán chế độ xử lý OAuth tại hub.
- **FR-009**: Hệ thống PHẢI cho phép người dùng ghi đè kết quả tự phát hiện (ép bật hoặc ép tắt xử lý OAuth tại hub) và PHẢI giữ nguyên hành vi cũ (dùng env/headers khai báo sẵn) cho server không phải HTTP/SSE.
- **FR-010**: Luồng cấp quyền PHẢI dùng authorization code kèm PKCE và tham số `state` chống CSRF; hub PHẢI là nơi nhận callback và hoàn tất trao đổi token.
- **FR-011**: Hệ thống PHẢI từ chối hoàn tất OAuth khi `state` không khớp, đã hết hạn, hoặc đã được dùng trước đó.
- **FR-012**: Mỗi MCP server PHẢI có đúng một kết nối OAuth dùng chung cho toàn hub; các lệnh gọi tool từ Pi dùng chung kết nối đó.
- **FR-013**: Hệ thống PHẢI ưu tiên đăng ký client OAuth tự động với provider; khi provider không hỗ trợ, PHẢI cho phép nhập `clientId`/`clientSecret` thủ công và dùng giá trị đó cho luồng cấp quyền.
- **FR-014**: Hệ thống PHẢI làm mới token theo cơ chế an toàn khi token hết hạn (không phát sinh refresh song song trùng lặp), và PHẢI đánh dấu server cần xác thực lại nếu refresh thất bại.

### Key Entities *(include if data involved)*

- **MCP Server**: Một endpoint MCP upstream đăng ký trong 9router1, kèm chính sách yêu cầu OAuth.
- **OAuth Connection State**: Bộ credential và metadata đi kèm mà hub 9router1 duy trì cho một MCP Server.
- **Pi Client Session**: Bên tiêu thụ phía sau (Pi) gọi tool qua 9router1 mà không tự xử lý OAuth.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Sau khi kết nối OAuth thành công trên 9router1, tối thiểu **95%** các lệnh gọi tool tiếp theo tới server được bảo vệ thành công mà không cần thêm bước OAuth nào ở Pi.
- **SC-002**: Khi credential OAuth không hợp lệ/hết hạn, Pi nhận được lỗi có thể hành động trong vòng **2 giây** (từ lúc gửi yêu cầu đến lúc nhận phản hồi), và thông điệp nêu rõ phải kết nối lại OAuth trên 9router1.
- **SC-003**: Trong các lệnh gọi tool được bảo vệ (thành công hay thất bại), phản hồi mà Pi thấy **không chứa** token OAuth gốc trên **100** lần gọi lấy mẫu.
- **SC-004**: Tối thiểu **90%** người dùng hoàn tất việc kết nối OAuth cho một MCP server ngay trong lần thử đầu tiên.

## Assumptions

- Người dùng có thể truy cập UI/luồng khởi tạo OAuth của hub 9router1 để hoàn tất cấp quyền một lần.
- Các OAuth provider hỗ trợ mẫu OAuth2 chuẩn, phù hợp với luồng do hub quản lý (authorization code + refresh token).
- 9router1 có thể lưu và làm mới credential OAuth an toàn cho từng MCP Server đã đăng ký.
- Pi tin rằng hub là nơi có thẩm quyền xử lý credential và không cần vật liệu token để hoạt động.
- Các MCP server dùng xác thực trực tiếp ở từng client (không qua hub) nằm ngoài phạm vi giá trị của tính năng này.
