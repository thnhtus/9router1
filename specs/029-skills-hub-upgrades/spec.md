# Feature Specification: Skills Hub Upgrades

**Feature Branch**: `029-skills-hub-upgrades`

**Created**: 2026-12-12

**Status**: Draft

**Input**: User description: "phần skills hub này còn có thể nâng cấp thêm không" → "lên plan chi tiết cho các phần này đi" (danh sách nâng cấp đề xuất: update/versioning, merge duplicate, context budget, MCP adapter mở rộng, observability, trust level, E2E)

## Clarifications

### Session 2026-12-12

- Q: Mỗi skill giữ bao nhiêu phiên bản trước để rollback? → A: 5 phiên bản gần nhất mỗi skill (cấu hình được)
- Q: Khi hợp nhất, trạng thái bật/tắt của skill ở profile được xử lý thế nào? → A: Bật nếu bất kỳ bản nào đang bật ở profile đó (OR theo từng profile)
- Q: Có tự động kiểm tra bản mới ở nền không? → A: Không; chỉ kiểm tra khi người dùng yêu cầu, kết quả cache 10 phút
- Q: Trust level được lưu hay tính tại chỗ? → A: Tính tại chỗ từ nguồn gốc + resource, không lưu vào dữ liệu
- Q: Ngưỡng cảnh báo ngân sách context mặc định? → A: 32000 ký tự (4 × skillMaxChars mặc định 8000), cấu hình được

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Cập nhật skill đã cài khi nguồn thay đổi (Priority: P1)

Một skill được cài từ GitHub hoặc URL. Thời gian sau, nguồn gốc cập nhật nội dung. Người dùng muốn biết skill nào đã cũ, xem khác biệt trước khi cập nhật, cập nhật một hoặc nhiều skill, và quay lại phiên bản trước nếu bản mới hỏng.

**Why this priority**: Hiện skill cài từ ngoài "đứng yên" mãi mãi; đây là phần duy nhất của vòng đời skill (install → use → update) còn thiếu và ảnh hưởng trực tiếp chất lượng.

**Independent Test**: Cài một skill từ một nguồn có thể sửa được, đổi nội dung nguồn, chạy kiểm tra cập nhật, cập nhật skill, rồi rollback về bản trước và xác nhận nội dung trở lại nguyên vẹn.

**Acceptance Scenarios**:

1. **Given** skill cài từ GitHub/URL có nguồn đã thay đổi, **When** người dùng bấm kiểm tra cập nhật, **Then** skill đó được liệt kê là "có bản mới" kèm tóm tắt khác biệt (file nào đổi, số dòng thêm/xoá).
2. **Given** danh sách có bản mới, **When** người dùng cập nhật một skill, **Then** nội dung mới được ghi đè, metadata (checksum, thời điểm) được cập nhật, và bản cũ được lưu để rollback.
3. **Given** skill vừa cập nhật bị lỗi, **When** người dùng rollback, **Then** nội dung, metadata và liên kết tới các harness trở về đúng bản trước đó.
4. **Given** nguồn không truy cập được (mất mạng, 404, rate limit), **When** kiểm tra cập nhật, **Then** skill được đánh dấu "không kiểm tra được" kèm lý do, không bị coi là "đã mới nhất" và không bị sửa.
5. **Given** skill người dùng đã sửa tay sau khi cài, **When** kiểm tra/cập nhật, **Then** hệ thống cảnh báo sẽ ghi đè thay đổi thủ công và mặc định không ghi đè cho tới khi người dùng xác nhận.

---

### User Story 2 - Hợp nhất các skill trùng lặp (Priority: P1)

Store có nhiều skill gần như giống nhau (hiện đang phát hiện 5 cặp). Người dùng muốn xem hai bản cạnh nhau, chọn bản giữ lại, hợp nhất (giữ nội dung tốt nhất) và xoá bản còn lại mà không làm hỏng profile nào đang dùng.

**Why this priority**: Trùng lặp làm phình context budget và gây picker chọn nhầm bản; hiện chỉ "đánh dấu" chứ không hành động được.

**Independent Test**: Tạo hai skill trùng, chạy hợp nhất, xác nhận chỉ còn một skill, profile trước đây dùng bản bị xoá giờ trỏ tới bản giữ lại, và harness link không bị treo.

**Acceptance Scenarios**:

1. **Given** một cặp bị phát hiện trùng, **When** người dùng mở so sánh, **Then** thấy nội dung và metadata của cả hai bản cạnh nhau, kèm điểm tương đồng và các khác biệt chính.
2. **Given** người dùng chọn "giữ bản A", **When** hợp nhất, **Then** bản B bị xoá khỏi store và mọi profile đang tham chiếu B được chuyển sang A; skill bật ở bất kỳ profile nào vẫn bật.
3. **Given** bản B có resource (scripts/, references/) mà bản A không có, **When** hợp nhất, **Then** người dùng được cảnh báo và chọn giữ hay bỏ riêng từng resource trước khi xoá.
4. **Given** việc hợp nhất bị huỷ giữa chừng, **When** kiểm tra lại, **Then** cả hai skill vẫn nguyên vẹn (không trạng thái nửa vời).

---

### User Story 3 - Kiểm soát ngân sách context (Priority: P2)

Skills được nạp vào prompt của agent có giới hạn ký tự. Hiện store có ~2M ký tự skills. Người dùng muốn thấy mỗi profile tốn bao nhiêu, bị cảnh báo khi vượt ngưỡng, và giới hạn được profile nào nạp gì để không đốt token vô ích.

**Why this priority**: Ảnh hưởng trực tiếp chi phí và chất lượng câu trả lời của agent, nhưng không chặn các tính năng khác.

**Independent Test**: Tạo profile chứa nhiều skill vượt ngưỡng, xác nhận cảnh báo xuất hiện và có thể loại skill khỏi profile để quay về dưới ngưỡng.

**Acceptance Scenarios**:

1. **Given** một profile, **When** xem chi tiết profile, **Then** thấy tổng ký tự/token ước tính, số skill bật, và những skill tốn nhiều nhất.
2. **Given** profile vượt ngưỡng cấu hình, **When** lưu hoặc xem, **Then** có cảnh báo rõ ràng nhưng thao tác vẫn hoàn tất (không chặn).
3. **Given** một skill chưa bao giờ được chọn trong N ngày, **When** xem báo cáo, **Then** skill đó được liệt kê là "có thể tắt" kèm số liệu.

---

### User Story 4 - Agent tự quản lý skill qua MCP (Priority: P2)

Agent (qua MCP adapter) hiện chỉ đọc được skill. Người dùng muốn agent có thể tạo skill mới từ hội thoại, cập nhật một skill, hoặc yêu cầu hub chọn skill phù hợp với câu hỏi hiện tại.

**Why this priority**: Mở khoá workflow "học trong lúc làm việc" nhưng phụ thuộc vào hạ tầng đọc đã có.

**Independent Test**: Qua MCP, tạo một skill, đọc lại được, cập nhật mô tả, và gọi chọn skill với một câu hỏi để nhận danh sách phù hợp.

**Acceptance Scenarios**:

1. **Given** adapter bật, **When** agent gọi tạo skill với slug và nội dung hợp lệ, **Then** skill xuất hiện trong store và registry.
2. **Given** skill đã tồn tại, **When** agent gọi cập nhật, **Then** nội dung được thay và checksum/thời điểm được cập nhật; hành vi xoá skill bị từ chối.
3. **Given** agent gọi chọn skill với một câu hỏi, **Then** nhận danh sách skill phù hợp kèm lý do ngắn, không nạp toàn bộ catalog.

---

### User Story 5 - Nguồn gốc và độ tin cậy của skill (Priority: P3)

Người dùng muốn biết một skill đến từ đâu và có đáng tin không (nội dung trích dẫn nguồn, chứa script lạ, do AI tạo chưa kiểm duyệt) trước khi bật nó cho agent.

**Why this priority**: Là lớp an toàn quan trọng nhưng giá trị ngay thấp hơn các phần trên.

**Independent Test**: Cài skill từ URL bên ngoài, xác nhận mức tin cậy thấp hơn skill 9Router built-in và có cảnh báo nếu chứa script thực thi được.

**Acceptance Scenarios**:

1. **Given** một skill trong registry, **When** mở chi tiết, **Then** thấy nguồn (built-in/GitHub/URL/AI/local), mức tin cậy, và cảnh báo nếu có file thực thi.
2. **Given** skill từ nguồn ngoài chưa được duyệt, **When** bật cho profile, **Then** người dùng thấy cảnh báo xác nhận một lần.

---

### User Story 6 - Kiểm thử trình duyệt end-to-end cho Skills Hub (Priority: P3)

Người dùng muốn chắc rằng luồng thật trên dashboard (import, tạo profile, sync harness, xoá) vẫn chạy sau mỗi thay đổi, không chỉ có unit test.

**Why this priority**: Bảo vệ các tính năng trên nhưng không tự nó tạo giá trị người dùng.

**Independent Test**: Chạy bộ kiểm thử trình duyệt trên instance đang chạy và xác nhận tất cả luồng chính đi qua thành công.

**Acceptance Scenarios**:

1. **Given** dashboard đang chạy, **When** chạy bộ kiểm thử, **Then** các luồng xem registry, import skill, tạo profile, sync harness đều qua.
2. **Given** một luồng bị hỏng, **When** chạy bộ kiểm thử, **Then** báo lỗi kèm bước nào thất bại, không báo "toàn bộ đỏ" mơ hồ.

---

### Edge Cases

- Nguồn cập nhật trả về nội dung rỗng hoặc chỉ là trang lỗi HTML → phải từ chối, không ghi đè skill.
- Skill đang được symlink ở harness nhưng bị người dùng xoá thủ công khỏi store → lần đồng bộ sau phải dọn link treo.
- Hợp nhất hai skill cùng slug ở hai profile khác nhau → không được tạo slug trùng hoặc mất profile.
- Update khi skill đang là mục tiêu của một cặp duplicate đã đánh dấu → dấu trùng phải được tính lại.
- Skill có file lớn hoặc nhiều resource → update/merge phải áp giới hạn kích thước như khi import.
- Người dùng đổi tên slug sau khi cài → liên kết tới nguồn cũ phải được giữ hoặc cảnh báo rõ.
- Rollback nhiều lần liên tiếp → mỗi lần lùi đúng một bước trong 5 phiên bản gần nhất, không mất bản gốc; khi vượt 5 bản, bản cũ nhất bị xoá theo thứ tự.

## Requirements *(mandatory)*

### Functional Requirements

**Update & versioning**

- **FR-001**: Hệ thống MUST lưu được nguồn gốc của skill đã cài (loại nguồn, địa chỉ, tham chiếu phiên bản/checksum tại thời điểm cài).
- **FR-002**: Người dùng MUST có thể kiểm tra bản mới cho toàn bộ hoặc từng skill cài từ nguồn ngoài.
- **FR-003**: Mỗi skill MUST hiển thị trạng thái: mới nhất / có bản mới / không kiểm tra được (kèm lý do) / đã sửa tay.
- **FR-004**: Người dùng MUST xem được khác biệt tóm tắt trước khi cập nhật.
- **FR-005**: Cập nhật MUST giữ lại 5 phiên bản gần nhất mỗi skill (giới hạn cấu hình được) để rollback nhiều bước, và rollback MUST khôi phục nội dung + metadata.
- **FR-006**: Update MUST không ghi đè khi nội dung tải về không hợp lệ (rỗng, không có frontmatter, quá lớn).
- **FR-007**: Nếu skill đã bị sửa tay sau khi cài, update MUST yêu cầu xác nhận tường minh.
- **FR-008**: Toàn bộ lỗi mạng/rate limit MUST được báo riêng và không làm thay đổi trạng thái skill.

**Merge duplicate**

- **FR-009**: Người dùng MUST có thể so sánh hai skill trùng cạnh nhau (nội dung, metadata, resource).
- **FR-010**: Người dùng MUST chọn được bản giữ lại và hợp nhất/xoá bản kia.
- **FR-011**: Hợp nhất MUST chuyển mọi tham chiếu từ profile của bản bị xoá sang bản giữ lại; ở mỗi profile, trạng thái bật/tắt của bản giữ lại là bật nếu một trong hai bản đang bật (OR theo từng profile).
- **FR-012**: Hợp nhất MUST cảnh báo khi hai bản có resource khác nhau và cho chọn giữ riêng từng resource.
- **FR-013**: Hợp nhất MUST là nguyên tử: lỗi giữa chừng để lại cả hai skill nguyên vẹn.
- **FR-014**: Sau hợp nhất, dấu trùng lặp MUST được tính lại.

**Context budget**

- **FR-015**: Mỗi profile MUST hiển thị tổng ký tự, token ước tính, số skill bật và danh sách skill tốn nhất.
- **FR-016**: Hệ thống MUST cảnh báo (không chặn) khi profile vượt ngưỡng cấu hình được; ngưỡng mặc định 32000 ký tự (4 × skillMaxChars mặc định 8000).
- **FR-017**: Hệ thống MUST báo cáo skill không được chọn trong N ngày (N cấu hình được) như gợi ý tắt.

**MCP adapter mở rộng**

- **FR-018**: Adapter MUST cung cấp thao tác tạo skill mới với kiểm tra slug và giới hạn kích thước.
- **FR-019**: Adapter MUST cung cấp thao tác cập nhật skill đã có; xoá skill MUST bị từ chối qua adapter.
- **FR-020**: Adapter MUST cung cấp thao tác chọn skill phù hợp với một câu hỏi, trả danh sách ngắn kèm lý do, không trả toàn bộ catalog.
- **FR-021**: Mọi thao tác ghi qua adapter MUST đi qua cùng kiểm tra an toàn đường dẫn như các thao tác ghi hiện có.

**Trust & provenance**

- **FR-022**: Mỗi skill MUST hiển thị nguồn gốc và mức tin cậy (built-in > local > GitHub > URL > AI chưa duyệt); mức tin cậy được tính tại chỗ từ nguồn gốc và resource, không lưu vào dữ liệu.
- **FR-023**: Hệ thống MUST cảnh báo khi skill chứa file thực thi được (script) và khi bật skill từ nguồn chưa duyệt lần đầu.

**E2E**

- **FR-024**: Bộ kiểm thử trình duyệt MUST bao phủ các luồng chính: xem registry, import, tạo profile, sync harness, xoá skill.
- **FR-025**: Báo cáo kiểm thử MUST chỉ ra bước thất bại cụ thể, không chỉ pass/fail toàn bộ.

### Key Entities *(include if feature involves data)*

- **Skill**: một thư mục skill trong store, có slug, nội dung SKILL.md, resource, nguồn gốc, checksum, điểm chất lượng, trạng thái bật/tắt.
- **Skill Source**: thông tin nguồn của skill (loại, địa chỉ, tham chiếu phiên bản), dùng để kiểm tra bản mới.
- **Skill Version**: ảnh chụp nội dung tại một thời điểm, dùng cho diff và rollback.
- **Profile**: nhóm skill với trạng thái bật/tắt từng skill, dùng để kiểm soát ngân sách context.
- **Duplicate Pair**: cặp skill bị coi là trùng, kèm điểm tương đồng và trạng thái xử lý.
- **Trust Level**: mức tin cậy gắn với nguồn gốc và nội dung của skill.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Người dùng xác định được skill nào có bản mới trong một thao tác, với kết quả cho toàn bộ skill cài từ nguồn ngoài dưới 30 giây (khi mạng bình thường).
- **SC-002**: 100% lần cập nhật đều rollback được về bản ngay trước đó, khôi phục đúng nội dung.
- **SC-003**: Sau khi hợp nhất, không còn profile nào tham chiếu tới skill đã xoá và không còn link treo ở harness.
- **SC-004**: Người dùng thấy được ngân sách context của từng profile và có thể đưa profile vượt ngưỡng về dưới ngưỡng chỉ bằng thao tác trên giao diện.
- **SC-005**: Agent tạo/cập nhật được skill qua MCP mà không cần thao tác tay trên dashboard.
- **SC-006**: Bộ E2E bao phủ ít nhất 5 luồng chính và chạy xanh trên instance hiện tại.
- **SC-007**: Không có test hiện có nào của Skills Hub bị hỏng (10 file / 38 test hiện đang xanh).

## Assumptions

- Store chuẩn vẫn là `~/.agents/skills` và các harness tiếp tục dùng symlink; không đổi mô hình phân phối trong phạm vi này.
- Chỉ skill cài từ nguồn ngoài (GitHub/URL/built-in) mới được kiểm tra cập nhật; skill local do người dùng tạo không có upstream.
- Mỗi skill giữ 5 phiên bản gần nhất (cấu hình được); không có cơ chế tự động kiểm tra bản mới ở nền — chỉ kiểm tra khi người dùng yêu cầu, kết quả cache 10 phút.
- Ngưỡng budget mặc định lấy từ cấu hình hiện có (`skillMaxChars`, mặc định 8000) và có thể chỉnh.
- Trust level là đánh giá dựa trên nguồn gốc và nội dung tĩnh, không phải quét bảo mật toàn diện.
- E2E chạy trên instance đang hoạt động, không mở port mới.
- Phase 1 (update + merge) làm trước; các phase sau độc lập và có thể dừng giữa chừng mà vẫn có giá trị.
