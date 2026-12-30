# Feature Specification: Offload heavy SQLite data to Postgres/Supabase

**Feature Branch**: `049-postgres-storage-offload`

**Created**: 2026-12-29

**Status**: Draft

**Input**: User description: "scan dự án xem có phần nào có thể đưa xuống postgres để giảm tải cho sqlite được nữa không" → "lên spec đi"

## Bối cảnh

Sau khi agent memories đã được chuyển sang Supabase, DB SQLite live (`~/.9router-dev/db/data.sqlite`) vẫn nặng ~2.6GB (~1.6GB dữ liệu dùng thực, ~1.1GB freelist). Các bảng chiếm dung lượng lớn nhất còn lại gồm:

- `requestDetails`: 1.000 rows, ~391MB (payload trung bình ~410KB, tối đa ~6.4MB)
- `modelAgentRuns`: 69.135 rows, ~463MB (`requests` ~247MB + `prompt` ~124MB)
- `comboTraces`: 57.260 rows, ~242MB (lẽ ra chỉ giữ 100 rows mới nhất)
- `usageHistory` + 6 index: 613.851 rows, ~163MB bảng + ~152MB index
- `agentWorkflowTriggerEvents`: 26.482 rows, ~46MB
- `jevLogs`: 1.081 rows, ~18MB
- `kv`: 11.051 rows, ~16MB (9.574 rows `gemini_thought_signatures`, trong đó 9.524 rows đã hết hạn)

Trên Supabase hiện mới có một phần bảng; nhiều bảng đích chưa tồn tại nên các lệnh ghi REST trả 404 và rơi về SQLite (hoặc bị nuốt lỗi). Một số nhóm dữ liệu chỉ có đường ghi Postgres trực tiếp qua `DATABASE_URL` trong khi runtime đang không bật `DATABASE_URL`. Retention của `comboTraces` hỏng do schema legacy (`id` NULL) và kiểu `startedAt` lẫn lộn, khiến bảng tăng vô hạn. Vì vậy cần một spec thống nhất để tiếp tục offload các phần còn lại xuống Postgres/Supabase, kèm retention, migration an toàn và khả năng quan sát đúng backend thực tế.

Mục tiêu: giảm tải và dung lượng SQLite, giữ các bảng cấu hình/transactional nhỏ trên SQLite, đưa các bảng lịch sử/quan sát/thống kê khối lượng lớn sang Postgres/Supabase, không làm gián đoạn request và không mất dữ liệu.

## Clarifications

### Session 2026-12-29

- Q: Khi kho đích lỗi/không khả dụng, dữ liệu nên xử lý thế nào? → A: Phân tầng: usage/bộ đếm kế toán và dữ liệu nghiệp vụ quan trọng fallback SQLite có kiểm soát rồi đồng bộ bù; `requestDetails`/combo/observability nặng dùng hàng đợi bộ nhớ giới hạn (bỏ bản ghi cũ nhất khi đầy), không ghi thêm SQLite.
- Q: Đường ghi chính cho hot path/accounting là gì? → A: Hybrid: ưu tiên Postgres trực tiếp khi có `DATABASE_URL`; nếu chỉ có Supabase key thì dùng Supabase REST + RPC transaction/atomic cho accounting.
- Q: Cách cutover khi migration? → A: Batch copy idempotent + chuyển ghi có kiểm soát (cửa sổ ngắn/maintenance nếu cần), dual-read SQLite legacy trong giai đoạn chuyển, đối chiếu xác minh rồi mới prune/`VACUUM`; luôn giữ backup trước khi dọn.
- Q: Retention mặc định cho dữ liệu lịch sử? → A: `requestDetails` theo `observabilityMaxRecords`; `comboTraces` 100 row; workflow trigger events 14 ngày; `modelAgentRuns` đã kết thúc 30 ngày (giữ run active); `usageHistory` 90 ngày (usageDaily/aggregate giữ lâu dài); `jevLogs` 30 ngày; thought signatures TTL 7 ngày.
- Q: Tên bảng chuẩn và xử lý bảng Supabase trùng? → A: Chuẩn hóa `snake_case`; merge dữ liệu trùng (`agentMemories`→`agent_memories`, `jevHourly`→`jev_hourly`, `jevBreakerEvents`→`jev_breaker_events`), xác minh rồi archive/drop bảng cũ; phần `kv` còn lại sau prune giữ SQLite (không đưa lên Postgres trong phạm vi này).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Offload các bảng quan sát/lịch sử chạy nặng sang Postgres (Priority: P1)

Người vận hành muốn `requestDetails`, `modelAgentRuns` và `comboTraces` được ghi và đọc chính từ kho Postgres/Supabase khi kho này được cấu hình, thay vì tiếp tục phình SQLite do bảng đích thiếu hoặc retention hỏng. Các bảng này phải có retention hoạt động đúng và không tạo vòng lặp ghi lỗi/fallback không cần thiết.

**Why this priority**: Đây là ba bảng chiếm phần lớn dung lượng SQLite (~1.1GB) và tăng liên tục theo mỗi request; xử lý chúng mang lại mức giảm lớn nhất và rõ ràng nhất.

**Independent Test**: Trên runtime đang chạy (port 20128), tạo một loạt request/run/combo trace mới, xác nhận các row xuất hiện trong kho đích, SQLite không tăng row cho các bảng này, và chạy quá retention để xác nhận dữ liệu cũ bị dọn đúng giới hạn.

**Acceptance Scenarios**:

1. **Given** kho đích đã có bảng và cấu hình hợp lệ, **When** 100 request mới được ghi nhận với observability bật, **Then** các row `requestDetails` tương ứng nằm trong kho đích và số row SQLite của `requestDetails` không tăng.
2. **Given** `comboTraces` có dữ liệu cũ lẫn định dạng timestamp cũ/mới, **When** retention chạy sau mỗi trace mới, **Then** chỉ còn tối đa 100 trace mới nhất theo thời gian thực và không còn row rác `id` NULL.
3. **Given** kho đích tạm thời không khả dụng, **When** một request đi qua, **Then** request vẫn thành công (fail-open); các nhóm kế toán/nghiệp vụ quan trọng fallback SQLite có kiểm soát để đồng bộ bù, còn nhóm observability nặng dùng hàng đợi bộ nhớ giới hạn (bỏ bản ghi cũ nhất khi đầy) và không ghi thêm SQLite; lỗi/fallback được ghi nhận rõ.
4. **Given** migration đã chạy, **When** người vận hành xem danh sách request details/model runs/combo traces trên dashboard, **Then** dữ liệu hiển thị đầy đủ như trước khi chuyển (không thiếu row mới nhất).

---

### User Story 2 - Offload thống kê sử dụng và bộ đếm hourly (Priority: P1)

Người vận hành muốn `usageHistory`, `usageDaily`, bộ đếm tổng request và các bộ đếm hourly (`tokenSaverHourly`, `promptInstructionHourly`, `skillPickHourly`, `mcpCallHourly`, `jevHourly`/`jevBreakerEvents`) được lưu ngoài SQLite để các trang thống kê không còn phụ thuộc vào việc quét bảng/index SQLite hàng trăm MB.

**Why this priority**: `usageHistory` + index chiếm ~315MB, ghi mỗi request; các bộ đếm hourly hiện có bảng Supabase nhưng nhiều bảng/RPC đang thiếu nên stats bị rơi hoặc nằm lại SQLite.

**Independent Test**: Thực hiện N request có token/cost xác định; so sánh tổng request, token, cost, thống kê theo provider/model và theo giờ trước/sau khi chuyển; xác nhận không trùng, không thiếu, và SQLite không phát sinh row mới cho các bảng đã offload.

**Acceptance Scenarios**:

1. **Given** usage accounting đang bật, **When** một request hoàn tất, **Then** row `usageHistory` và aggregate `usageDaily` được ghi vào kho đích, bộ đếm tổng request tăng đúng 1, và tổng hiển thị trên dashboard khớp với trước khi chuyển.
2. **Given** cùng request được retry/ghi lại với cùng khóa nhận diện, **When** ghi usage, **Then** không tạo row trùng và không cộng đôi token/cost/tổng request.
3. **Given** một bộ đếm hourly được cập nhật nhiều lần trong cùng giờ, **When** đọc thống kê, **Then** giá trị là tổng cộng dồn atomic, không bị ghi đè bởi giá trị cuối cùng.
4. **Given** kho đích gặp lỗi tạm thời trong lúc ghi usage, **When** request kết thúc, **Then** request không bị fail; dữ liệu kế toán được giữ/fallback theo policy và khi kho đích phục hồi không phát sinh sai lệch hoặc đếm trùng.

---

### User Story 3 - Offload lịch sử workflow/agent và raw JEV logs (Priority: P2)

Người vận hành muốn lịch sử thực thi workflow (`agentWorkflowTriggerEvents`, `agentWorkflowRuns`, `agentRuns`, `agentRunInterventions`, `delegationAlerts`) và raw logs `jevLogs` được lưu ngoài SQLite; các định nghĩa cấu hình workflow/automation vẫn giữ trên SQLite vì nhỏ và mang tính transactional.

**Why this priority**: `agentWorkflowTriggerEvents` ~46MB, `jevLogs` ~18MB; nhóm còn lại nhỏ hơn nhưng cùng bản chất lịch sử/append-only, nên xử lý cùng đợt để SQLite chỉ còn dữ liệu cấu hình.

**Independent Test**: Tạo workflow trigger/run và log JEV mới, xác nhận row nằm trong kho đích; xóa/sửa workflow config vẫn hoạt động trên SQLite; retention workflow dọn row quá hạn ở cả kho đích lẫn fallback.

**Acceptance Scenarios**:

1. **Given** workflow được trigger, **When** trigger event được ghi, **Then** row nằm trong kho đích và danh sách trigger events hiển thị đúng thứ tự thời gian.
2. **Given** JEV ghi raw log, **When** log hoàn tất, **Then** raw log nằm ngoài SQLite; aggregates `jev_hourly`/`jev_breaker_events` vẫn được đẩy/ghi đúng như hiện tại và không bị mất.
3. **Given** retention workflow kiểm tra event cũ hơn ngưỡng cấu hình, **When** prune chạy, **Then** row quá hạn bị dọn ở backend đang dùng và số row còn lại khớp số event trong ngưỡng.
4. **Given** người dùng tạo/sửa workflow, **When** lưu cấu hình, **Then** thao tác vẫn nhanh và nhất quán trên SQLite như trước, không phụ thuộc kho đích.

---

### User Story 4 - Migration dữ liệu an toàn, làm sạch legacy và thu hồi dung lượng (Priority: P2)

Người vận hành muốn di dời toàn bộ dữ liệu lịch sử hiện có từ SQLite sang kho đích theo cách idempotent, kiểm chứng được, có thể chạy lại khi lỗi, đồng thời dọn các điểm lỗi legacy (`comboTraces` id NULL/timestamp lẫn kiểu, thought signatures hết hạn) và thu hồi dung lượng SQLite sau khi xác minh.

**Why this priority**: Chuyển ghi mới là chưa đủ; dữ liệu cũ chiếm phần lớn dung lượng và đang có bug retention khiến tăng tiếp. Migration sai có thể mất lịch sử/kế toán.

**Independent Test**: Chạy migration trên bản copy/DB hiện tại; so sánh số row, khóa chính, nội dung/trường đại diện giữa nguồn và đích; chạy lại migration 3 lần không đổi kết quả; sau cleanup + thu hồi, dung lượng SQLite giảm rõ rệt và dashboard vẫn hiển thị đủ dữ liệu cũ đã chuyển.

**Acceptance Scenarios**:

1. **Given** SQLite có dữ liệu cũ và một phần row đã tồn tại ở kho đích, **When** migration chạy, **Then** row trùng được bỏ qua/cập nhật đúng, row thiếu được chuyển, không tạo bản ghi trùng và migration có thể chạy lại an toàn.
2. **Given** migration bị gián đoạn giữa chừng, **When** chạy lại, **Then** tiến trình tiếp tục từ trạng thái đã lưu, không nhân đôi dữ liệu và báo cáo tổng kết (đã chuyển/bỏ qua/lỗi).
3. **Given** dữ liệu `comboTraces` cũ có `id` NULL hoặc `startedAt` định dạng lẫn lộn, **When** migration/cleanup chạy, **Then** dữ liệu được chuẩn hóa hoặc giữ lại an toàn theo thứ tự thời gian thực, và retention sau đó giữ đúng 100 row mới nhất.
4. **Given** đã xác minh dữ liệu trên kho đích, **When** dọn row hết hạn trong `kv` (thought signatures) và thu hồi không gian SQLite, **Then** dung lượng SQLite giảm đáng kể (mục tiêu < 500MB), không mất dữ liệu chưa migrate và không làm gián đoạn runtime ngoài cửa sổ bảo trì cho phép.
5. **Given** Supabase có bảng trùng tên camelCase/snake_case hoặc bảng cũ, **When** migration hoàn tất, **Then** chỉ còn một bộ bảng chuẩn được ứng dụng ghi/đọc, không còn dual-write gây lẫn dữ liệu.

---

### User Story 5 - Quan sát backend thực và chính sách fallback rõ ràng (Priority: P3)

Người vận hành muốn nhìn thấy chính xác từng nhóm dữ liệu đang ghi/đọc ở backend nào, có bao nhiêu row/byte còn lại trên SQLite, có lỗi/fallback gần đây không, và migration đã xong chưa — thay vì health endpoint chỉ báo theo biến môi trường.

**Why this priority**: Hiện `/api/health` báo `heavyTables: supabase` theo cấu hình nhưng nhiều repo thực tế vẫn ghi SQLite hoặc nuốt lỗi; không quan sát được thì không xác minh được hiệu quả giảm tải và dễ mất dữ liệu âm thầm.

**Independent Test**: Gọi endpoint health/trạng thái lưu trữ trên runtime đang chạy; kiểm tra từng nhóm dữ liệu báo đúng backend thực tế; cố ý làm hỏng/làm mất bảng đích và xác nhận health/log báo lỗi/fallback rõ ràng thay vì im lặng.

**Acceptance Scenarios**:

1. **Given** runtime đã cấu hình kho đích, **When** gọi health/storage status, **Then** mỗi nhóm dữ liệu báo backend đang hoạt động thực tế (kho đích hay SQLite), trạng thái kết nối và lỗi gần nhất (nếu có).
2. **Given** một bảng đích bị thiếu hoặc lỗi tạm thời, **When** hệ thống cố ghi, **Then** health/log ghi nhận lỗi và fallback rate, không im lặng bỏ qua; người vận hành phân biệt được "đã offload" với "đang fallback".
3. **Given** migration và cleanup đã hoàn tất, **When** xem trạng thái, **Then** báo cáo số row/byte SQLite còn lại theo nhóm, số row đã chuyển, thời điểm đồng bộ gần nhất và không còn nhóm P1/P2 nào ngoài kế hoạch.

---

### Edge Cases

- Kho đích không khả dụng hoặc bảng/RPC đích bị thiếu: request/chat không được fail; dữ liệu kế toán/quan trọng fallback SQLite có kiểm soát và được đồng bộ bù, còn observability nặng dùng hàng đợi bộ nhớ có giới hạn (drop cũ nhất khi đầy) thay vì ghi thêm SQLite; lỗi không được nuốt âm thầm.
- Ghi đồng thời trong lúc migration: row mới phát sinh sau khi copy batch phải được ghi vào backend mới hoặc đối chiếu bù để không thiếu/không trùng.
- Migration chạy lại sau lỗi mạng giữa chừng: idempotent, có checkpoint/resume, không tạo bản ghi trùng.
- `requestDetails` payload rất lớn (có row tới ~6.4MB): truncate theo cấu hình hiện có, không làm treo/overflow khi ghi hàng loạt; batch write lỗi một phần phải xử lý được.
- `comboTraces` legacy có `id` NULL, `startedAt` lẫn chuỗi epoch/ISO, timestamp sai thứ tự: chuẩn hóa hoặc sắp xếp theo thời gian thực trước khi prune; không xoá nhầm trace mới.
- `modelAgentRuns` đang chạy (`queued`/`running`): retention không được xoá run đang hoạt động; chỉ dọn run đã kết thúc quá ngưỡng.
- Bộ đếm hourly ghi đồng thời nhiều request trong cùng giờ: phải cộng dồn atomic, không bị ghi đè.
- Trùng lặp do retry/fallback (usage, memory ingest, workflow event): khóa idempotency đảm bảo không nhân đôi.
- Supabase có nhiều bảng tên camelCase/snake_case (`agentMemories`/`agent_memories`, `jevHourly`/`jev_hourly`): xác định bảng chuẩn, tránh ghi/đọc lẫn hai nơi.
- Db đích lỗi giữa chừng khiến one-time write thất bại: giữ bản gốc SQLite đến khi xác minh thành công; không xoá/vacuum trước khi đối chiếu.
- Giá trị `NULL`/JSON lỗi trong dữ liệu cũ: migration bỏ qua/chuyển an toàn và báo cáo thay vì dừng cả batch.
- Quyền/secret: không ghi thêm secret vào log/health; payload `requestDetails` vẫn được redact như hiện tại.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Hệ thống MUST phân loại rõ nhóm dữ liệu nào dùng kho đích Postgres/Supabase và nhóm nào phải giữ SQLite (cấu hình/transactional nhỏ: settings, provider connections, combos, API keys, MCP servers/profiles/OAuth, skills config, chat sessions).
- **FR-002**: Khi kho đích được cấu hình và bảng đích tồn tại, hệ thống MUST ghi/đọc các nhóm sau từ kho đích thay vì SQLite: `requestDetails`, `modelAgentRuns`, `comboTraces`, `usageHistory`, `usageDaily`, bộ đếm tổng request, và các bộ đếm hourly (`tokenSaverHourly`, `promptInstructionHourly`, `skillPickHourly`, `mcpCallHourly`, `jevHourly`, `jevBreakerEvents`).
- **FR-003**: Hệ thống MUST offload lịch sử thực thi lên kho đích: `agentWorkflowTriggerEvents`, `agentWorkflowRuns`, `agentRuns`, `agentRunInterventions`, `delegationAlerts` và raw `jevLogs`; định nghĩa workflow/automation vẫn giữ SQLite.
- **FR-004**: Mọi bảng/RPC đích cần thiết MUST tồn tại trước khi bật ghi, với cột/khóa/index/retention tương đương ngữ nghĩa hiện tại; không chấp nhận vòng lặp ghi 404 rồi fallback SQLite mỗi lần.
- **FR-005**: Hệ thống MUST có retention hoạt động trên backend đang dùng với mặc định:
  - `requestDetails` theo `observabilityMaxRecords` cấu hình (mặc định hiện có), không vượt quá giới hạn.
  - `comboTraces` giữ tối đa 100 trace mới nhất theo thời gian thực.
  - `agentWorkflowTriggerEvents` giữ theo `eventRetentionDays` (mặc định 14 ngày).
  - `modelAgentRuns` chỉ dọn run đã kết thúc quá 30 ngày (cấu hình được), luôn giữ run đang `queued`/`running`.
  - `usageHistory` giữ 90 ngày (cấu hình được); `usageDaily` và aggregate dài hạn giữ lâu dài.
  - `jevLogs` giữ 30 ngày (cấu hình được).
  - Thought signatures trong `kv` bị dọn khi hết hạn TTL 7 ngày và giới hạn số bản ghi persist.
- **FR-006**: Hệ thống MUST sửa lỗi legacy của `comboTraces`: không tạo row `id` NULL, chuẩn hóa/đọc đúng `startedAt` (không lẫn kiểu epoch/ISO) và đảm bảo prune xoá được cả dữ liệu cũ lẫn mới.
- **FR-007**: Hệ thống MUST giữ các bảo đảm fail-open của hiến pháp theo policy phân tầng: khi kho đích lỗi/không khả dụng, request/chat/API không được fail vì lý do lưu trữ phụ; dữ liệu kế toán/nghiệp vụ quan trọng trong phạm vi feature (`usageHistory`/`usageDaily`/tổng request, workflow/agent history, hourly counters, delegation alerts) fallback SQLite có kiểm soát để đồng bộ bù; dữ liệu observability nặng (`requestDetails`, `comboTraces`, `modelAgentRuns`, raw `jevLogs`) dùng hàng đợi bộ nhớ có giới hạn cố định (bỏ bản ghi cũ nhất khi đầy), không ghi thêm SQLite; mọi lỗi ghi log kèm backend/bảng.
- **FR-008**: Dữ liệu kế toán (`usageHistory`, `usageDaily`, tổng request) MUST giữ ngữ nghĩa idempotent/không cộng trùng khi retry, fallback, hoặc migration; không mất usage khi kho đích lỗi tạm thời; đường ghi dùng Postgres trực tiếp nếu có `DATABASE_URL`, nếu không dùng Supabase REST với RPC transaction/atomic cho accounting.
- **FR-009**: Các bộ đếm hourly MUST cộng dồn atomic trên kho đích (kể cả MCP đang thiếu RPC `mcp_call_hourly_inc`); trạng thái thống kê không được bị drop âm thầm khi bảng/RPC thiếu.
- **FR-010**: Migration MUST chuyển dữ liệu lịch sử hiện có từ SQLite sang kho đích theo lô, idempotent, có checkpoint/resume, báo cáo số đã chuyển/bỏ qua/lỗi, và đối chiếu sau khi chạy (số row, khóa chính, nội dung/trường đại diện); cutover thực hiện bằng batch copy + chuyển ghi có kiểm soát (cửa sổ ngắn/maintenance nếu cần) và dual-read SQLite legacy trong giai đoạn chuyển.
- **FR-011**: Migration/cleanup MUST xử lý được dữ liệu legacy bất thường (`id` NULL, timestamp lẫn định dạng, JSON lỗi, payload lớn) mà không làm hỏng batch và không xoá dữ liệu chưa xác minh; giữ bản SQLite cũ làm backup đến khi xác minh xong.
- **FR-012**: Hệ thống MUST chuẩn hóa tên bảng đích theo `snake_case`; merge dữ liệu bảng trùng (`agentMemories`→`agent_memories`, `jevHourly`→`jev_hourly`, `jevBreakerEvents`→`jev_breaker_events`), xác minh rồi archive/drop bảng cũ; không dual-write giữa camelCase/snake_case; ghi tài liệu/script migration schema (DDL) rõ ràng.
- **FR-013**: Endpoint health/storage status MUST báo backend thực tế đang dùng cho từng nhóm dữ liệu, trạng thái kết nối, lỗi/fallback gần nhất, và tiến độ/trạng thái migration — không chỉ suy ra từ biến môi trường.
- **FR-014**: Sau khi migration được xác minh, hệ thống MUST dọn các row đã chuyển và dữ liệu hết hạn khỏi SQLite rồi thu hồi dung lượng (`VACUUM` an toàn) để giảm file hiện tại; luôn giữ backup trước khi dọn; phần `kv` còn lại sau prune tiếp tục ở SQLite (không đưa lên Postgres trong phạm vi này).
- **FR-015**: Hệ thống MUST có kiểm thử tự động cho routing backend, retention, fallback/khôi phục lỗi, atomic counters, migration idempotent/dữ liệu legacy, và kiểm chứng live trên đúng port đang chạy (20128) trước khi coi là hoàn tất.

### Key Entities

- **Request Detail**: Bản ghi request/response quan sát của một lượt gọi, có payload request/response đã redact/truncate theo cấu hình.
- **Model Agent Run**: Lịch sử một run model (prompt, output, requests, token, status), gồm cả run chat tự động và run agent.
- **Combo Trace**: Vết các lần thử model trong một combo run, chỉ cần giữ N bản ghi gần nhất (100).
- **Usage History**: Từng bản ghi sử dụng token/cost theo provider/model/connection/apiKey/combo/traceId.
- **Usage Daily & Lifetime Counter**: Aggregate theo ngày và tổng số request tích lũy.
- **Hourly Statistics**: Các bộ đếm theo giờ cho token savers, prompt instructions, skill picks, MCP calls, JEV hourly/breaker.
- **Workflow/Agent Execution History**: Trigger event, workflow run, agent run, intervention, delegation alert.
- **JEV Raw Log**: Log chi tiết quyết định JEV cho từng request.
- **Thought Signature Cache Entry**: Entry lưu trong `kv` scope `gemini_thought_signatures` có TTL 7 ngày và giới hạn persist.
- **Storage Backend Status / Migration Record**: Trạng thái backend active theo nhóm dữ liệu, lỗi/fallback gần nhất, checkpoint/summary của migration.
- **Transactional Config**: Cấu hình nhỏ/transactional vẫn ở SQLite (settings, provider connections, combos, API keys, MCP servers/profiles/OAuth, skill profiles/hub, chat sessions, workflows definitions/automations).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Với một workload kiểm chứng gồm ít nhất 1.000 request/run/workflow trigger mới sau khi chuyển, 100% row của các nhóm đã offload xuất hiện ở kho đích và 0 row mới phát sinh ở SQLite cho các nhóm đó trong điều kiện backend bình thường.
- **SC-002**: Sau migration + cleanup + thu hồi, dung lượng SQLite giảm từ ~2.6GB xuống dưới 500MB, với 0 row lịch sử bị mất và dữ liệu hiển thị trên dashboard/API khớp 100% trước/sau chuyển.
- **SC-003**: Các thao tác đọc/ghi hiện có (chat, dashboard usage, memory, combo traces, agent runs, workflow history) giữ nguyên kết quả nghiệp vụ; khi kho đích bị cô lập tạm thời, ≥ 99,9% request chat vẫn thành công và không có lỗi 5xx do lưu trữ.
- **SC-004**: Migration chạy lại 3 lần liên tiếp cho cùng kết quả: không tăng row ngoài dữ liệu mới phát sinh, không trùng khóa, không lệch trường đại diện giữa SQLite nguồn và kho đích.
- **SC-005**: Retention được xác minh: `comboTraces` ≤ 100 row mới nhất, `requestDetails` ≤ giới hạn cấu hình, trigger events ≤ 14 ngày, `usageHistory` ≤ 90 ngày (aggregate dài hạn còn nguyên), `jevLogs` ≤ 30 ngày, `modelAgentRuns` đã kết thúc vượt 30 ngày bị dọn nhưng run đang chạy được giữ nguyên, và thought signatures hết hạn TTL 7 ngày được dọn.
- **SC-006**: Trong 24 giờ chạy thử, health/telemetry báo đúng backend thực tế cho mọi nhóm dữ liệu, 0 trường hợp lỗi ghi bị nuốt âm thầm và có thể truy vết được tỷ lệ fallback khi mô phỏng lỗi backend.
- **SC-007**: Các bộ đếm hourly và tổng request giữ đúng giá trị cộng dồn sau nhiều lần ghi đồng thời/retry/fallback, không có hiện tượng cộng đôi hoặc ghi đè mất số liệu trong 24 giờ thử nghiệm.

## Assumptions

- Kho đích là project Supabase Postgres hiện có, chuẩn hóa bảng theo `snake_case`; đường ghi hybrid: ưu tiên Postgres trực tiếp nếu có `DATABASE_URL` (transaction nhất quán cho usage/accounting), nếu chỉ có Supabase key thì dùng Supabase REST + RPC transaction/atomic. Không thêm hạ tầng mới.
- Giữ SQLite làm fallback/backup cục bộ và giữ các bảng cấu hình/transactional nhỏ trên SQLite; chỉ chuyển dữ liệu lịch sử/observability/statistics khối lượng lớn. Phần `kv` còn lại sau khi prune (chủ yếu thought signatures còn hạn) tiếp tục ở SQLite.
- Retention mặc định: `requestDetails` theo `observabilityMaxRecords`; `comboTraces` 100 row; `agentWorkflowTriggerEvents` 14 ngày; `modelAgentRuns` đã kết thúc 30 ngày (cấu hình được) và luôn giữ run đang chạy; `usageHistory` 90 ngày (cấu hình được) còn `usageDaily`/aggregate giữ lâu dài; `jevLogs` 30 ngày; thought signatures TTL 7 ngày.
- Migration dùng batch idempotent + cutover có kiểm soát, dual-read SQLite legacy trong giai đoạn chuyển; luôn tạo backup, đối chiếu trước khi dọn row/vacuum SQLite, và có thể dừng ghi ngắn/maintenance window nếu cần.
- Các payload `requestDetails` tiếp tục dùng cơ chế redact/truncate hiện có; không thay đổi API/dashboard contract cho người dùng cuối ngoài việc bổ sung thông tin storage status/migration cho vận hành.
- Việc dọn bảng Supabase trùng tên và bổ sung RPC/bảng còn thiếu nằm trong phạm vi triển khai; không thiết kế lại schema nghiệp vụ hay di chuyển credential/OAuth/config sang kho đích.
