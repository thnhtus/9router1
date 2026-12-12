# Feature Specification: Code Mode Performance Upgrades

**Feature Branch**: `028-code-mode-performance-upgrades`

**Created**: 2026-12-12

**Status**: Draft

**Input**: User description: "nâng cấp code mode (MCP Hub Code Mode) để xử lý nhanh hơn: cho các tool call bên trong sandbox chạy song song, tăng giới hạn chạy đồng thời, giảm chi phí round-trip khi chạy nhiều call"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Chạy nhiều call song song trong một lần run_code (Priority: P1)

Người dùng giao cho agent một việc cần nhiều lệnh gọi MCP (ví dụ đọc 5 nguồn dữ liệu rồi tổng hợp). Agent viết một đoạn code ngắn trong Code Mode gọi các tool này; các lệnh gọi độc lập với nhau được thực hiện đồng thời thay vì lần lượt, nên tổng thời gian gần với lệnh chậm nhất thay vì tổng của tất cả.

**Why this priority**: Đây là cải thiện tốc độ thực chất (hiện 5 call trong sandbox mất ~214ms nhưng là do gom round-trip; nếu serialize thì thời gian tăng tuyến tính theo số call). Đem lại giá trị ngay cho mọi tác vụ đa call.

**Independent Test**: Chạy một đoạn code gọi 5 lệnh độc lập (vd. `Promise.all`) tới các tool đang hoạt động và so sánh thời gian với việc gọi tuần tự cùng 5 lệnh đó.

**Acceptance Scenarios**:

1. **Given** Code Mode đang bật cho profile và có ≥2 tool hoạt động, **When** code gọi nhiều tool độc lập cùng lúc, **Then** các lệnh gọi chạy đồng thời và kết quả trả đủ cho từng lệnh.
2. **Given** một lệnh trong nhóm song song bị lỗi, **When** code chạy, **Then** lỗi của lệnh đó được trả về riêng, không làm mất kết quả của các lệnh khác đã hoàn tất.
3. **Given** code vượt quá giới hạn số call mỗi lần chạy, **When** chạy, **Then** hệ thống dừng đúng giới hạn và trả thông báo rõ ràng.

---

### User Story 2 - Nhiều phiên Code Mode chạy đồng thời không xếp hàng (Priority: P2)

Nhiều khách hàng/agent gọi Code Mode cùng lúc (hoặc một agent chạy song song nhiều subagent). Hiện chỉ một số ít run được chạy cùng lúc, phần còn lại xếp hàng chờ, làm tăng độ trễ cảm nhận.

**Why this priority**: Ảnh hưởng trực tiếp độ trễ khi dùng nhiều, nhưng không đổi khả năng của từng run.

**Independent Test**: Khởi tạo nhiều run đồng thời vượt mức song song hiện tại và đo độ trễ; sau khi nâng, số run chờ phải giảm.

**Acceptance Scenarios**:

1. **Given** số run đang chờ > 0, **When** xem trạng thái dung lượng sandbox, **Then** người vận hành thấy được số run đang chạy và đang chờ.
2. **Given** máy có đủ tài nguyên, **When** nâng giới hạn run song song, **Then** nhiều run được phục vụ đồng thời mà không lỗi hay hết bộ nhớ.

---

### User Story 3 - Giữ kết nối nóng để bớt chi phí round-trip (Priority: P3)

Mỗi lần gọi upstream tốn một khoảng round-trip (kết nối + session). Với chuỗi call liên tiếp tới cùng server, kết nối được tái sử dụng giữa các lần thay vì thiết lập lại từ đầu.

**Why this priority**: Tối ưu biên, giá trị tăng dần khi tần suất gọi cao; phức tạp hơn và ít tác động hơn hai mục trên.

**Independent Test**: Gọi 10 lệnh liên tiếp tới cùng một server và so sánh thời gian trung bình trước/sau khi bật tái sử dụng kết nối.

**Acceptance Scenarios**:

1. **Given** một server đã được kết nối, **When** các call tiếp theo tới cùng server, **Then** không phải thiết lập kết nối mới mỗi lần.
2. **Given** server ở trạng thái idle quá thời hạn, **When** hết hạn, **Then** kết nối được đóng để không giữ tài nguyên.

### Edge Cases

- Lệnh gọi song song đụng giới hạn `maxCallsPerRun`: số call đã phát sinh được đếm đúng, không vượt.
- Timeout của run xảy ra khi một số lệnh song song còn đang chạy: run kết thúc đúng hạn, output đã có được giữ lại, ghi rõ phần bị huỷ.
- Upstream trả lỗi OAuth cần kết nối lại: thông báo lỗi rõ ràng, các lệnh khác vẫn chạy.
- Nhiều run đồng thời cùng gọi tới một server dùng chung: không rò rỉ credential giữa các phiên.
- Code gọi tool không tồn tại hoặc sai tham số: lỗi đúng tool đó, không làm sập cả run.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Hệ thống PHẢI cho phép các lệnh gọi tool bên trong một lần chạy Code Mode thực hiện đồng thời khi code yêu cầu (vd. qua cơ chế bất đồng bộ tiêu chuẩn).
- **FR-002**: Hệ thống PHẢI đếm và giới hạn số call phát sinh trong một run, áp dụng cho cả call song song (không vượt `maxCallsPerRun`).
- **FR-003**: Hệ thống PHẢI giữ kết quả/lỗi của từng lệnh riêng biệt khi nhiều lệnh chạy song song (một lệnh lỗi không xoá kết quả lệnh khác).
- **FR-004**: Hệ thống PHẢI áp dụng timeout của run cho cả nhóm call song song và trả output đã hoàn tất khi hết hạn.
- **FR-005**: Giới hạn số run Code Mode chạy đồng thời PHẢI cấu hình được (không cần sửa code) trong phạm vi an toàn của tài nguyên máy.
- **FR-006**: Giới hạn tần suất run (số run/phút) PHẢI cấu hình được.
- **FR-007**: Hệ thống PHẢI tái sử dụng kết nối tới upstream giữa các call liên tiếp cùng server trong vòng đời hợp lệ, và đóng khi idle quá thời hạn.
- **FR-008**: Hệ thống PHẢI không rò rỉ credential/token giữa các run song song hoặc vào output của sandbox.
- **FR-009**: Hệ thống PHẢI báo lỗi rõ ràng, có thể hành động, khi sandbox không khả dụng hoặc khi một tool cần xác thực lại.
- **FR-010**: Mọi tối ưu PHẢI fail-open: khi cơ chế tối ưu lỗi, run vẫn chạy đúng như hành vi hiện tại thay vì thất bại.

### Key Entities

- **Code Mode Run**: Một lần thực thi code trong sandbox, gắn với profile, có trạng thái, thời lượng, số call, output/lỗi.
- **Sandbox Capacity**: Mức song song hiện tại (đang chạy, đang chờ, tối đa).
- **Upstream Connection**: Kết nối tới một MCP server, dùng chung hoặc theo credential, có thời gian idle.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Với 5 lệnh gọi độc lập tới các tool đã kết nối, thời gian run khi gọi song song giảm ít nhất 50% so với 5 lệnh tuần tự.
- **SC-002**: Không có run nào vượt quá giới hạn số call đã cấu hình (0 vi phạm trên 100 run mẫu).
- **SC-003**: Nâng giới hạn run đồng thời làm giảm số run phải chờ trong hàng ở điều kiện tải thử nghiệm, mà không phát sinh lỗi hết bộ nhớ.
- **SC-004**: Chuỗi 10 lệnh liên tiếp tới cùng server có thời gian trung bình mỗi lệnh thấp hơn ít nhất 20% khi bật tái sử dụng kết nối.
- **SC-005**: 100% output/lỗi của run không chứa token gốc (kiểm tra trên mẫu run có xác thực).

## Assumptions

- Người dùng đã có MCP Hub chạy và Code Mode bật cho profile cần dùng.
- Upstream MCP server hỗ trợ nhiều request đồng thời trên cùng kết nối hoặc chấp nhận nhiều kết nối.
- Máy chủ hub có đủ tài nguyên cho mức song song tăng thêm; giới hạn vẫn có trần an toàn.
- Các server cần OAuth phải được kết nối trên hub trước khi tool của chúng dùng được; việc kết nối nằm ngoài phạm vi tính năng này.
- Không thay đổi giao diện MCP chuẩn mà client thấy; chỉ nâng cấp bên trong Code Mode và cấu hình.
- Backend `docker` cho sandbox vẫn nằm ngoài phạm vi (được ghi nhận là việc chưa triển khai).
