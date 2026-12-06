# Feature Specification: Automatic Response Cache

**Feature Branch**: `003-auto-response-cache`  
**Created**: 2026-12-05  
**Status**: Clarified — Ready for Verification (core engine implemented in working tree; formal Vitest suite & `:20128` live smoke pending)  
**Input**: User description: "Nâng cấp cơ chế cache hiện có (đang track prompt-cache tokens từ provider) lên thành hệ thống tự động hóa cache response tự lưu: tự động lưu response hoàn chỉnh của LLM và trả lại response đã lưu khi có request giống hệt, không gọi provider. Hệ thống phải hoạt động an toàn (fail-open), có thể bật/tắt, có TTL, và không phá vỡ các luồng streaming/tool-calling/agentic."

## Clarifications

### Session 2026-12-06

- Q: How is the cache enabled/configured and when do config changes take effect? → A: Opt-in (`RESPONSE_CACHE_ENABLED=false` by default); policy env vars are read at process startup (restart applies changes; invalid values fail-open to defaults).
- Q: What are the default TTL, entry count, and payload size limits? → A: Default TTL `300000 ms` (5 min, clamped `[1s, 24h]`), default max entries `200` (`RESPONSE_CACHE_MAX_ENTRIES`, clamped `[1, 10000]`) with LRU touch + oldest-first eviction + lazy expiry on read, and per-entry max body size `2 MiB` (`RESPONSE_CACHE_MAX_BODY_BYTES`, clamped `[1 KiB, 50 MiB]`).
- Q: How should tenant/access identity isolation handle missing credentials? → A: Keys MUST include a non-secret access/connection identity (`connectionId`/`id`/`accountId`/`apiKeyId`/`name`, or credential hash if only raw key/token exists). Local single-user no-auth mode MAY use `"anon"`; authenticated multi-key traffic without a resolved identity MUST bypass (`no_identity`) rather than share an `"anon"` bucket across tenants.
- Q: Are multi-turn text conversations eligible, and how do sampling parameters affect hits? → A: Both single-turn and multi-turn text-only non-streaming conversations (without `tools`, `tool_choice !== "none"`, or tool role/blocks in request/response) are eligible because the full normalized message history and sampling parameters (`temperature`, `top_p`, `seed`, etc.) are hashed into the key.
- Q: What observable signals distinguish cache hit, miss, and bypass? → A: Cache hits return `x-9router-cache: hit`, log `CACHE HIT` / `[RESPONSE_CACHE]`, and record `200 CACHE_HIT` in request logs + `status: "cached"` in request detail. When enabled, misses/bypasses SHOULD emit `x-9router-cache: miss|bypass` (absent when disabled), and runtime counters are exposed via `getResponseCacheStats()`.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Trả lại kết quả lặp lại ngay lập tức (Priority: P1)

Là người vận hành/đồng thời là client gọi endpoint tương thích OpenAI, khi tôi gửi một yêu cầu hoàn chỉnh (cùng model, cùng provider, cùng nội dung request) đã được hệ thống trả lời trước đó và còn trong thời hạn cache, hệ thống trả lại đúng response đã lưu mà không gọi upstream provider.

**Why this priority**: Đây là giá trị cốt lõi của feature: giảm độ trễ và chi phí token khi request bị lặp (retry của client, đánh giá/regression lặp, gọi lại cùng prompt).

**Independent Test**: Gửi 1 request non-streaming giống hệt 2 lần; lần 2 trả về body tương đương lần 1 và hệ thống ghi nhận lần 2 là cache hit (không tạo thêm lượt gọi provider).

**Acceptance Scenarios**:

1. **Given** cache đang bật và chưa có bản ghi, **When** client gửi request chat completion non-streaming hợp lệ và provider trả về thành công, **Then** hệ thống trả response cho client và lưu một bản ghi cache gắn với khóa của request đó.
2. **Given** bản ghi cache còn hạn cho cùng một khóa request, **When** client gửi lại request y hệt, **Then** hệ thống trả về response đã lưu (nội dung tương đương) và KHÔNG gọi provider.
3. **Given** bản ghi cache đã hết hạn, **When** client gửi lại request y hệt, **Then** hệ thống gọi provider như bình thường và làm mới bản ghi cache.

---

### User Story 2 - Không làm hỏng luồng đặc biệt (Priority: P1)

Là client dùng streaming hoặc tool-calling/agentic, tôi muốn hệ thống không bao giờ trả nhầm một response cache cho một luồng không an toàn để cache, và không làm thay đổi hành vi hiện có của các luồng đó.

**Why this priority**: Sai sót ở đây làm hỏng chức năng (mất tool call, stream bị cắt, agent loop sai). An toàn hành vi quan trọng ngang với lợi ích cache.

**Independent Test**: Gửi (a) request streaming, (b) request có tool/agentic; xác nhận hệ thống bỏ qua cache (không hit, không ghi) và response giống hành vi trước khi có feature.

**Acceptance Scenarios**:

1. **Given** cache đang bật, **When** client gửi request yêu cầu streaming, **Then** hệ thống bỏ qua cache hoàn toàn (không đọc, không ghi) và stream từ provider như hiện tại.
2. **Given** cache đang bật, **When** request thuộc luồng tool-calling/agentic (response có tool calls hoặc luồng nhiều bước phụ thuộc trạng thái), **Then** hệ thống không dùng cache response để trả lời và không lưu response đó làm bản ghi tái dùng.
3. **Given** cache đang bật, **When** provider trả về lỗi hoặc response không hợp lệ, **Then** hệ thống không lưu bản ghi cache cho kết quả đó.

---

### User Story 3 - Kiểm soát và quan sát được (Priority: P2)

Là người vận hành 9router, tôi muốn bật/tắt cache, đặt thời hạn (TTL) và thấy được cache có đang hoạt động (hit/miss, số bản ghi) để tự tin vận hành và gỡ rủi ro.

**Why this priority**: Không có công tắc và khả năng quan sát thì feature khó vận hành và khó rollback khi có sự cố.

**Independent Test**: Tắt cache → mọi request đều đi provider; bật lại với TTL cấu hình → bản ghi hết hạn đúng thời gian; trang/thông tin trạng thái hiển thị được hit/miss.

**Acceptance Scenarios**:

1. **Given** cache bị tắt, **When** client gửi request lặp lại, **Then** hệ thống luôn gọi provider và không đọc/ghi cache.
2. **Given** người vận hành đặt TTL, **When** thời gian vượt quá TTL, **Then** bản ghi không còn được dùng để trả lời.
3. **Given** hệ thống đã phục vụ một số request, **When** người vận hành xem trạng thái/usage, **Then** thấy được chỉ số tối thiểu: số hit, số miss, và dấu hiệu response đến từ cache.

---

### Edge Cases

- Request "gần giống" nhưng khác một trường có ý nghĩa (model, nội dung message, tool definition, temperature/tham số sinh) MUST NOT cho cache hit.
- Request giống nội dung nhưng khác định danh truy cập (API key/account/combo binding) MUST NOT dùng chung bản ghi (tránh rò rỉ chéo tài khoản).
- Cache đầy bộ nhớ hoặc bản ghi quá lớn: hệ thống phải bỏ qua lưu (fail-open), request vẫn trả về bình thường.
- Hai request giống hệt đến đồng thời khi chưa có bản ghi: hệ thống được phép gọi provider một lần mỗi request (không bắt buộc dedupe in-flight ở phiên bản đầu) nhưng KHÔNG được trả về response sai/pha trộn.
- Khi thành phần cache gặp lỗi nội bộ (đọc/ghi/serialize), hệ thống MUST fail-open: bỏ qua cache và tiếp tục luồng gọi provider bình thường, có log lỗi.
- Response có nội dung nhạy cảm theo ngữ cảnh tài khoản: bản ghi cache phải được cô lập theo danh tính truy cập để không phục vụ nhầm chủ thể.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Hệ thống MUST cung cấp một lớp cache response tự động cho các request hoàn chỉnh, có thể bật/tắt mà không cần sửa code.
- **FR-002**: Hệ thống MUST tạo khóa cache xác định (deterministic) từ các yếu tố làm thay đổi kết quả: định danh truy cập (key/account), provider, model đích, định dạng nguồn/đích, và toàn bộ body request đã chuẩn hóa gửi upstream.
- **FR-003**: Khi cache bật và có bản ghi còn hạn khớp khóa, hệ thống MUST trả về response đã lưu và MUST NOT gọi upstream provider.
- **FR-004**: Khi cache bật và không có bản ghi khớp (miss) hoặc bản ghi hết hạn, hệ thống MUST gọi provider bình thường và, nếu response thành công và thuộc loại được phép cache, MUST lưu bản ghi mới.
- **FR-005**: Hệ thống MUST chỉ cache response thành công; MUST NOT cache response lỗi, response rỗng/không hợp lệ.
- **FR-006**: Hệ thống MUST bỏ qua cache (đọc lẫn ghi) cho các luồng không an toàn: request streaming, và request/response thuộc luồng tool-calling hoặc agentic nhiều bước.
- **FR-007**: Hệ thống MUST hỗ trợ TTL cấu hình cho bản ghi cache; bản ghi hết hạn MUST bị coi như miss.
- **FR-008**: Hệ thống MUST giới hạn mức dùng bộ nhớ (giới hạn số bản ghi hoặc dung lượng) và có cơ chế loại bỏ bản ghi hết hạn/cũ để không tăng trưởng vô hạn.
- **FR-009**: Mọi lỗi nội bộ của lớp cache MUST fail-open (không làm thất bại request gốc).
- **FR-010**: Hệ thống MUST cô lập bản ghi cache theo danh tính truy cập để ngăn rò rỉ chéo tài khoản/API key.
- **FR-011**: Hệ thống MUST ghi nhận được tín hiệu hit/miss (qua log, usage record, hoặc chỉ số trạng thái) để người vận hành xác minh feature hoạt động.
- **FR-012**: Hệ thống MUST giữ nguyên hành vi hiện có của cơ chế prompt-cache provider (theo dõi cached tokens) đã triển khai; feature này là lớp bổ sung, không thay thế.

### Key Entities

- **Cache Entry**: Một bản ghi gồm khóa cache, response đã lưu (body + metadata cần thiết để trả lại), thời điểm tạo, thời điểm hết hạn, và kích thước ước lượng.
- **Cache Key**: Giá trị định danh duy nhất của một request có thể tái dùng, dẫn xuất từ định danh truy cập + đích định tuyến (provider/model/format) + nội dung request đã chuẩn hóa.
- **Cache Policy**: Tập cấu hình điều khiển hành vi (bật/tắt, TTL, giới hạn kích thước/số lượng, các loại request được phép cache).
- **Cache Stats**: Bộ đếm quan sát (hit, miss, bypass, store, evict/error-fallback) phục vụ vận hành.

## Assumptions

- Phiên bản đầu nhắm request non-streaming, thuần văn bản (single-turn hoặc multi-turn không có tool/agentic signals) trả về thành công 2xx JSON; streaming và tool/agentic được bypass an toàn.
- "Giống hệt" nghĩa là cùng kết quả sau chuẩn hóa request (cùng nội dung ngữ nghĩa của body gửi upstream), không phải so chuỗi thô bề mặt.
- Cache lưu trong bộ nhớ tiến trình (in-memory) là đủ cho phiên bản đầu; tính bền vững qua restart không bắt buộc.
- TTL và giới hạn mặc định sẽ chọn giá trị bảo thủ (an toàn cho bộ nhớ) và có thể điều chỉnh cấu hình; giá trị cụ thể được quyết định ở giai đoạn lập kế hoạch.
- Cơ chế prompt-cache của provider (cache_control/cachedTokens) vẫn giữ nguyên và tiếp tục được ghi nhận song song.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Với request non-streaming lặp lại y hệt trong TTL, 100% lần lặp được phục vụ từ cache (xác minh bằng chỉ số hit và không có lượt gọi provider mới).
- **SC-002**: Request cache-hit trả về nhanh hơn đường gọi provider (mục tiêu: giảm ít nhất 80% thời gian so với lần gọi provider đầu tiên cho cùng request, trong điều kiện thử nội bộ).
- **SC-003**: 0 lỗi hồi quy trên các luồng streaming và tool/agentic: hành vi trước/sau khi bật feature giống nhau (xác minh bằng bộ test hiện có liên quan + kiểm thử tay luồng streaming/tool).
- **SC-004**: Khi cố tình gây lỗi nội bộ lớp cache, 100% request vẫn nhận được response từ luồng provider bình thường (fail-open).
- **SC-005**: Người vận hành có thể bật/tắt feature và xác nhận trạng thái hit/miss mà không cần đọc mã nguồn.