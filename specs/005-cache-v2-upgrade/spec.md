# Feature Specification: Cache v2 Upgrade (Prompt Cache Optimization & Response Cache v2)

**Feature Branch**: `005-cache-v2-upgrade`  
**Created**: 2026-12-07  
**Status**: Clarified — Ready for Implementation  
**Input**: User request: "dùng speckit.clarify để lên plan cho cả 2 gói đi" (Gói A: tối ưu Prompt Cache Tokens cho coding agents & đa provider; Gói B: nâng cấp Response Cache lên v2 với Streaming Replay, SQLite L2 persistence, Singleflight, header điều khiển và đo Tokens/Cost Saved).

## Clarifications

### Session 2026-12-07

- Q1 (Streaming Replay Cache — Gói B): Khi Response Cache bật và client gửi request `stream: true` không có tools, xử lý thế nào? → A: **Cache & Replay đầy đủ cho `stream: true` non-tool** — khi miss vẫn stream bình thường tới client và gom bản hoàn chỉnh vào cache nếu kết thúc 2xx sạch không có tool call; khi hit thì phát lại dưới dạng SSE chunks chuẩn khớp định dạng nguồn của client (kèm `x-9router-cache: hit`), fail-open nếu stream bị ngắt giữa chừng.
- Q2 (L2 Persistence & Privacy — Gói B): Lưu bền Response Cache qua restart như thế nào? → A: **Hybrid L1 (RAM) + L2 (bảng `responseCache` trong `data.sqlite`)** — mặc định bật L2 khi Response Cache bật (có thể tắt riêng), giới hạn dung lượng đĩa (mặc định `50 MiB`, clamped `[1 MiB, 512 MiB]`) + TTL + LRU, cô lập theo tenant/credential hash, và `DELETE /api/response-cache` xóa cả L1 & L2.
- Q3 (Anti-Cache-Busting cho Token Savers & Context Budget — Gói A): Chống phá KV prefix cache như thế nào? → A: Giữ byte-stable phần system prefix đã gắn `cache_control` bằng cách chèn phần động (Caveman/Ponytail/CustomPrompt/Skills) **sau** breakpoint `cache_control` cuối cùng (không splice vào trước breakpoint), ổn định trạng thái Caveman trong cùng session để không đảo qua lại giữa các lượt, và nâng cấp `contextBudget` từ cửa sổ trượt từng lượt sang **epoch/watermark batch folding** (chỉ gập theo lô khi chạm trần rồi giữ nguyên prefix qua nhiều lượt tiếp theo).
- Q4 (Provider Prompt Cache Extensions — Gói A): Mở rộng Prompt Cache cho các provider nào? → A: (1) Tự động bơm `prompt_cache_key` ổn định theo session cho OpenAI / Responses / provider tương thích và giữ nguyên trường này qua translator khi đích hỗ trợ; (2) Tự gắn `cache_control` cho model Claude/Gemini qua OpenRouter và các luồng non-passthrough đích Claude; (3) Map đầy đủ trường cache usage cho `commandcode`. (Gemini Explicit `cachedContents` API hoãn sang spec sau.)
- Q5 (Request Controls, Key Normalization, Singleflight & Savings Telemetry — Gói B): Các tính năng vận hành & đo lường cho Lớp 2? → A: Chuẩn hóa key khớp chính xác với danh sách trường biến động cấu hình bỏ qua (`user`, `metadata`, `prompt_cache_key` bên cạnh `stream`/`stream_options`), hỗ trợ header bypass theo request (`Cache-Control: no-cache`, `x-9router-cache-bypass: 1`), trả header quan sát (`x-9router-cache`, `x-9router-cache-layer`, `x-9router-cache-age`), gộp đồng thời bằng **Singleflight** cho các request trùng key đang in-flight, và lưu `usage` + `savedCost` trong cache entry để thống kê `savedPromptTokens`, `savedCompletionTokens`, `savedCost` trên API và UI `ResponseCacheCard`. (Semantic/Embedding cache hoãn sang spec riêng.)

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Giữ ổn định KV Prompt Cache trước Token Savers & Context Budget (Priority: P1 — Gói A)

Là người dùng coding agent (Claude Code, Pi, Cursor, Codex, OpenCode) qua 9Router, tôi muốn các tính năng tiết kiệm token (Caveman, Ponytail, CustomPrompt, Context Budget) không làm thay đổi byte phần prefix tĩnh đã được cache ở lượt trước, để các lượt hội thoại liên tiếp giữ được tỷ lệ cache hit cao thay vì bị provider tính phí ghi cache lại từ đầu.

**Why this priority**: Trong thực tế vận hành, phần lớn chi phí token đến từ coding agent nhiều lượt với ngữ cảnh 50k–200k tokens. Chỉ một thay đổi nhỏ ở đầu `system` hoặc gập lịch sử từng lượt sẽ phá toàn bộ KV cache của provider.

**Independent Test**: Gửi chuỗi 5 lượt hội thoại tool-calling qua cùng session với Token Savers + Context Budget bật; xác minh byte prefix trước `cache_control` không đổi giữa các lượt, Caveman không bật/tắt xen kẽ phá prefix, và Context Budget chỉ gập lại khi vượt ngưỡng epoch mới.

**Acceptance Scenarios**:

1. **Given** request Claude có `system` array chứa `cache_control` breakpoint và bật CustomPrompt/Caveman/Ponytail, **When** 9Router chèn chỉ thị động vào request, **Then** chỉ thị động phải nằm **sau** `cache_control` breakpoint cuối cùng của prefix tĩnh (hoặc ở phần không làm đổi byte các block trước breakpoint).
2. **Given** một session đang chạy với Caveman đã kích hoạt ở lượt trước, **When** lượt kế tiếp trong cùng session có Jev level dao động khiến `lossySaverAllowed` thay đổi, **Then** prefix system của session vẫn giữ nhất quán theo trạng thái đã neo của session để không phá KV cache.
3. **Given** một hội thoại vượt ngưỡng `contextBudgetTokens`, **When** client gửi tiếp 3 lượt mới nhưng tổng token vẫn dưới ngưỡng epoch kế tiếp, **Then** phần lịch sử đã gập ở đầu hội thoại phải giữ nguyên byte-identical qua cả 3 lượt đó thay vì gập thêm từng lượt một.

---

### User Story 2 - Mở rộng Prompt Cache sang OpenAI/Responses, OpenRouter & `commandcode` (Priority: P1 — Gói A)

Là người vận hành đa provider, tôi muốn các request đi qua OpenAI Responses, OpenRouter (gọi model Claude/Gemini) và `commandcode` cũng được tối ưu định tuyến cache (`prompt_cache_key`, `cache_control`) và ghi nhận đầy đủ số liệu `cached_tokens` trên dashboard.

**Why this priority**: Hiện `prompt_cache_key` bị xóa khi đi qua translator Responses và `cache_control` chưa tự gắn cho OpenRouter/non-passthrough, khiến nhiều provider hỗ trợ prompt cache nhưng không đạt hit rate tối ưu.

**Independent Test**: Gửi request tới (a) translator OpenAI Responses có session ID, (b) OpenRouter với model `anthropic/claude-*`, (c) response usage từ `commandcode` có trường cache; xác nhận payload gửi đi giữ/bơm đúng metadata cache và usage lưu DB đúng `cached_tokens`.

**Acceptance Scenarios**:

1. **Given** request sử dụng OpenAI Responses hoặc OpenAI-compatible hỗ trợ `prompt_cache_key` và có session ID ổn định, **When** translator xử lý request, **Then** `prompt_cache_key` được giữ lại hoặc tự động bơm từ `sessionId` (không bị xóa nhầm).
2. **Given** request gọi model Claude/Gemini qua OpenRouter (hoặc luồng non-passthrough đích Claude), **When** request chuẩn bị gửi upstream, **Then** 9Router tự động gắn `cache_control` hợp lệ (tối đa 4 marker, bỏ qua `thinking` và `defer_loading: true`).
3. **Given** `commandcode` trả về số liệu cache token trong usage, **When** hệ thống trích xuất usage, **Then** `cached_tokens` (và `cache_creation_input_tokens` nếu có) được đọc, lưu DB và cộng vào thống kê Usage/Cache tab.

---

### User Story 3 - Streaming Replay Cache & Singleflight cho request đồng thời (Priority: P1 — Gói B)

Là client hoặc service gọi API với `stream: true` (không dùng tools) hoặc bắn nhiều request giống hệt nhau cùng lúc, tôi muốn request đầu tiên stream bình thường rồi lưu kết quả, các request lặp lại (hoặc đến đồng thời) nhận SSE replay / kết quả dùng chung ngay lập tức mà không gọi upstream dư thừa.

**Why this priority**: Đa số SDK và UI chat mặc định đặt `stream: true`; nếu Lớp 2 bỏ qua streaming thì phần lớn lưu lượng không bao giờ chạm tới Response Cache.

**Independent Test**: Gửi 2 request `stream: true` non-tool giống hệt nhau nối tiếp (lần 1 miss, lần 2 hit nhận `x-9router-cache: hit` + SSE stream hợp lệ), và gửi 3 request giống hệt nhau đồng thời (upstream chỉ nhận 1 lời gọi duy nhất, cả 3 đều nhận cùng kết quả).

**Acceptance Scenarios**:

1. **Given** Response Cache và Streaming Replay đang bật, **When** client gửi request `stream: true` không có tool signals lần đầu, **Then** client vẫn nhận SSE stream real-time từ provider (`x-9router-cache: miss`), và khi stream kết thúc 2xx sạch không có tool call, response hoàn chỉnh được lưu vào cache.
2. **Given** bản ghi cache đã tồn tại và còn hạn cho khóa request đó, **When** client gửi lại request với `stream: true`, **Then** 9Router phát lại kết quả thành chuỗi SSE chunks hợp lệ theo đúng `sourceFormat` của client (`openai`, `claude`, `openai-responses`) kèm header `x-9router-cache: hit`, không gọi upstream.
3. **Given** stream upstream bị ngắt giữa chừng hoặc trả lỗi, **When** stream kết thúc bất thường, **Then** hệ thống không lưu vào cache (fail-open).
4. **Given** Singleflight đang bật và có N request trùng khóa đến đồng thời khi cache đang miss, **When** request đầu tiên đang chờ upstream, **Then** các request đến sau chờ kết quả của request đầu tiên (hoặc nhận cùng response) thay vì tạo N lời gọi upstream song song; chỉ số `singleflightJoined` được ghi nhận.

---

### User Story 4 - Bền vững L2 SQLite qua restart & Header điều khiển theo request (Priority: P2 — Gói B)

Là người vận hành 9Router, tôi muốn cache vẫn giữ lại được sau khi restart server nhờ tầng L2 SQLite có giới hạn dung lượng đĩa, đồng thời client có thể bỏ qua cache theo từng request bằng header chuẩn và tránh miss oan do các trường metadata không ảnh hưởng nội dung.

**Why this priority**: Cache RAM thuần bị mất hoàn toàn mỗi lần rebuild/restart standalone server; ngoài ra cần cơ chế `no-cache` để debug hoặc buộc sinh câu trả lời mới khi cần.

**Independent Test**: Lưu một response vào cache, khởi động lại tiến trình/xóa L1 RAM nhưng giữ L2 SQLite, gọi lại request → hit từ L2 (`x-9router-cache-layer: l2`); gọi kèm `Cache-Control: no-cache` → bypass (`x-9router-cache: bypass`).

**Acceptance Scenarios**:

1. **Given** L2 persistence đang bật và một bản ghi đã được lưu ở lần chạy trước, **When** server khởi động lại (L1 RAM trống) và nhận request trùng khóa còn trong TTL, **Then** hệ thống đọc từ bảng `responseCache` trong SQLite, nạp lại lên L1 và trả về với `x-9router-cache: hit` và `x-9router-cache-layer: l2`.
2. **Given** tổng dung lượng bản ghi L2 vượt quá `maxDiskBytes` (mặc định 50 MiB), **When** có bản ghi mới được ghi, **Then** các bản ghi hết hạn hoặc ít dùng gần đây nhất (LRU) bị dọn khỏi L2 để giữ dung lượng đĩa trong giới hạn.
3. **Given** client gửi header `Cache-Control: no-cache` hoặc `x-9router-cache-bypass: 1`, **When** Response Cache đang bật, **Then** hệ thống bỏ qua tra cứu cache, gọi thẳng upstream và trả header `x-9router-cache: bypass`.
4. **Given** hai request giống hệt nội dung hội thoại nhưng khác các trường biến động được cấu hình bỏ qua (`user`, `metadata`, `prompt_cache_key`), **When** tính cache key, **Then** hai request tạo ra cùng một khóa cache (nhưng vẫn cô lập tuyệt đối theo tenant/credential identity).
5. **Given** người vận hành bấm `Clear Cache` (`DELETE /api/response-cache`), **When** thao tác hoàn tất, **Then** cả L1 RAM và bảng L2 SQLite đều được xóa sạch.

---

### User Story 5 - Đo lường `Tokens Saved` & `$ Saved` của Response Cache (Priority: P2 — Gói B)

Là người vận hành, tôi muốn biết Response Cache đã tiết kiệm được bao nhiêu prompt tokens, completion tokens và bao nhiêu USD (cùng tỷ lệ hit L1/L2 và số lượt Singleflight) ngay trên API `/api/response-cache` và thẻ `ResponseCacheCard` trên UI.

**Why this priority**: Nhìn thấy số tokens và tiền tiết kiệm thực tế giúp đánh giá hiệu quả của Response Cache và tinh chỉnh TTL / giới hạn bộ nhớ hợp lý.

**Independent Test**: Ghi một bản ghi cache có kèm `usage` (1000 prompt, 200 completion) và `cost` ($0.01), thực hiện 2 lần cache hit → `GET /api/response-cache` và UI `ResponseCacheCard` hiển thị `savedPromptTokens = 2000`, `savedCompletionTokens = 400`, `savedCost = 0.02`.

**Acceptance Scenarios**:

1. **Given** một response miss có thông tin `usage` và `cost` được lưu vào cache, **When** các request sau hit vào bản ghi đó, **Then** bộ đếm `savedPromptTokens`, `savedCompletionTokens` và `savedCost` tăng tương ứng với mỗi lượt hit (kể cả qua L1 hoặc L2).
2. **Given** người vận hành mở tab `Cache` trên `/dashboard/usage` hoặc `/dashboard/token-saver`, **When** `ResponseCacheCard` tải dữ liệu, **Then** hiển thị rõ `Hits` (kèm chi tiết L1/L2), `Singleflight Joined`, `L2 Disk Usage`, `Tokens Saved` và `Est. $ Saved`, cùng các tùy chọn cấu hình mới (`Streaming Replay`, `Singleflight`, `SQLite L2`, `Max Disk MB`).

---

### Edge Cases

- **Stream replay bị client ngắt kết nối hoặc lỗi format:** Nếu tái tạo SSE chunk thất bại khi hit, hệ thống MUST fail-open bằng cách chuyển sang gọi upstream bình thường hoặc đóng stream an toàn mà không làm treo request.
- **Singleflight khi leader thất bại hoặc trả 4xx/5xx/tool_calls:** Nếu request leader gặp lỗi upstream hoặc trả về tool call (không cache được), các waiter phải nhận được lỗi/kết quả an toàn hoặc tự fallback gọi upstream độc lập (fail-open), không được treo vô hạn.
- **Singleflight timeout / leak:** Mọi slot in-flight phải tự dọn trong `finally` để không bao giờ kẹt key sau khi leader kết thúc.
- **SQLite L2 lỗi đọc/ghi hoặc bị khóa:** Mọi lỗi từ L2 store MUST fail-open về L1 RAM và log cảnh báo, không bao giờ làm hỏng request API.
- **Cô lập bảo mật L2:** Khóa cache lưu trong L2 SQLite đã được băm SHA-256 kèm `tenantId` (connection/API key hash); không lưu raw API key hay bearer token vào bảng `responseCache`.
- **Context Budget epoch state tăng vô hạn:** Bộ nhớ lưu watermark/epoch của từng session phải có giới hạn số session (LRU bounded map) để không rò rỉ bộ nhớ khi chạy lâu dài.
- **Tương thích ngược cài đặt cũ:** Người dùng nâng cấp từ v1 chưa cấu hình các trường v2 phải nhận giá trị mặc định an toàn; mọi test hiện có của `003-auto-response-cache` phải tiếp tục pass.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001 (Gói A — Post-breakpoint Injection):** Hệ thống MUST chèn các chỉ thị prompt động (Caveman, Ponytail, CustomPrompt, Skills) **sau** `cache_control` breakpoint tĩnh cuối cùng của `system` (hoặc ở vị trí không làm thay đổi byte prefix đã gắn `cache_control`).
- **FR-002 (Gói A — Session-stable Caveman):** Hệ thống MUST giữ nhất quán việc có/không áp dụng Caveman trong suốt vòng đời một session để tránh bật/tắt xen kẽ làm mất KV cache prefix.
- **FR-003 (Gói A — Epoch/Watermark Context Budget):** `contextBudget` MUST hỗ trợ chế độ gập theo lô/epoch (chỉ nén thêm khi vượt ngưỡng trần với vùng trễ hysteresis, giữ nguyên prefix đã gập ở các lượt giữa hai epoch) trong khi vẫn đảm bảo giữ nguyên cặp `tool_use`/`tool_result`.
- **FR-004 (Gói A — `prompt_cache_key` Propagation):** Hệ thống MUST bảo toàn `prompt_cache_key` qua translator OpenAI Responses và tự động bơm `prompt_cache_key` ổn định theo `sessionId` cho các provider/endpoint tương thích hỗ trợ trường này.
- **FR-005 (Gói A — OpenRouter & Non-passthrough `cache_control`):** Hệ thống MUST hỗ trợ tự động gắn/bảo toàn `cache_control` (tối đa 4 marker, bỏ qua `thinking` và `defer_loading: true`) cho model Claude/Gemini qua OpenRouter và các luồng non-passthrough đích Claude.
- **FR-006 (Gói A — `commandcode` Usage Mapping):** Trình trích xuất usage của `commandcode` MUST đọc và chuẩn hóa đầy đủ các trường cache token (`cached_tokens`, `cache_creation_input_tokens` nếu provider trả về).
- **FR-007 (Gói B — Streaming Replay Cache):** Khi bật `streamEnabled`, với request `stream: true` không có tool signals, hệ thống MUST hỗ trợ tee/tap luồng SSE để lưu bản hoàn chỉnh khi kết thúc 2xx sạch (không có tool call, trong giới hạn `maxBodyBytes`) và phát lại thành chuỗi SSE chuẩn theo `sourceFormat` (`openai`, `claude`, `openai-responses`) khi hit.
- **FR-008 (Gói B — Singleflight Deduplication):** Khi bật `singleflightEnabled`, các request trùng khóa cache đến đồng thời trong lúc một request leader đang thực thi miss MUST chờ và dùng chung kết quả khi leader hoàn tất thành công, có cơ chế dọn slot an toàn và fallback nếu leader lỗi.
- **FR-009 (Gói B — Hybrid L1 + L2 SQLite Persistence):** Hệ thống MUST hỗ trợ tầng L2 SQLite (bảng `responseCache` trong `data.sqlite` thông qua migration và repo chuẩn của app, gắn vào `open-sse` qua adapter để không tạo phụ thuộc ngược). L1 hit phải ưu tiên trước L2; L2 hit phải nạp lại lên L1.
- **FR-010 (Gói B — L2 Quota & Purge):** L2 MUST thực thi TTL và giới hạn tổng dung lượng đĩa (`maxDiskBytes`, mặc định `50 MiB`, clamped `[1 MiB, 512 MiB]`), tự dọn bản ghi hết hạn/LRU khi vượt trần; `clearResponseCache()` / `DELETE /api/response-cache` MUST xóa cả L1 và L2.
- **FR-011 (Gói B — Request Bypass & Observability Headers):** Hệ thống MUST nhận diện `Cache-Control: no-cache` và `x-9router-cache-bypass: 1` để bypass tra cứu (vẫn có thể làm mới nếu hợp lệ hoặc bỏ qua hoàn toàn), và trả về các header `x-9router-cache: hit|miss|bypass`, `x-9router-cache-layer: l1|l2` (khi hit), `x-9router-cache-age` (số giây đã lưu khi hit).
- **FR-012 (Gói B — Extended Key Normalization):** Chuẩn hóa body khi tạo cache key MUST hỗ trợ loại bỏ các trường biến động không làm đổi ngữ nghĩa cấu hình được (`user`, `metadata`, `prompt_cache_key` bên cạnh `stream`, `stream_options`) trong khi luôn giữ nguyên cách ly theo tenant identity.
- **FR-013 (Gói B — Token & Cost Savings Telemetry):** Mỗi cache entry MUST lưu kèm `usage` (`prompt_tokens`, `completion_tokens`) và `savedCost` của lần gọi gốc; mọi lượt L1/L2 hit MUST cộng dồn vào `savedPromptTokens`, `savedCompletionTokens`, `savedCost` và `l1Hits`/`l2Hits`/`singleflightJoined`.
- **FR-014 (Gói B — API & UI Controls):** `GET`/`PATCH /api/response-cache` và `ResponseCacheCard` MUST hiển thị các chỉ số mới (L1/L2 hits, singleflight, L2 bytes/entries, tokens & cost saved) và cho phép cấu hình bật/tắt `streamEnabled`, `singleflightEnabled`, `l2Enabled`, `maxDiskBytes`, `ignoreFields`.
- **FR-015 (Fail-Open Invariant):** Mọi lỗi ở bất kỳ lớp tối ưu cache nào (Gói A lẫn Gói B: L2 SQLite, streaming tap, SSE replay, singleflight, epoch map) MUST fail-open để request gốc luôn hoàn thành bình thường.

### Key Entities

- **ResponseCacheEntryV2**: `{ key, tenantId, provider, model, sourceFormat, body, status, headers, usage, savedCost, bytes, createdAt, expiresAt, lastAccessedAt }`.
- **ResponseCachePolicyV2**: `{ enabled, ttlMs, maxEntries, maxBodyBytes, streamEnabled, singleflightEnabled, l2Enabled, maxDiskBytes, ignoreFields }`.
- **ResponseCacheStatsV2**: `{ hits, l1Hits, l2Hits, misses, bypasses, evictions, singleflightJoined, size, l2Size, totalBytes, l2Bytes, hitRate, savedPromptTokens, savedCompletionTokens, savedCost, enabled, ...policy }`.
- **ContextBudgetEpochState**: Trạng thái watermark theo session `{ sessionId, lastFoldedAtTokens, foldedPrefixHash, epoch, updatedAt }`.

## Assumptions

- Mọi nâng cấp đều tương thích ngược với cấu hình và dữ liệu hiện có của `003-auto-response-cache`.
- Streaming replay chỉ áp dụng cho luồng non-tool; mọi request/response có dấu hiệu tool vẫn bypass tuyệt đối để bảo toàn agentic loop.
- Trong mô hình triển khai đơn tiến trình (single-node standalone/dev), L1 RAM + L2 SQLite đáp ứng đầy đủ nhu cầu bền vững qua restart; đồng bộ đa node phân tán nằm ngoài phạm vi phiên bản này.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Với chuỗi hội thoại Claude/coding agent bật Token Savers + Context Budget (vượt ngưỡng ceiling), 100% các lượt nằm trong cùng một epoch giữ nguyên byte-identical phần prefix trước điểm neo cache.
- **SC-002**: Request OpenAI Responses giữ đúng `prompt_cache_key` theo session qua translator; model Claude trên OpenRouter nhận đầy đủ `cache_control` (<= 4 marker); usage từ `commandcode` ghi nhận đúng `cached_tokens > 0` khi provider trả về.
- **SC-003**: Request `stream: true` non-tool lặp lại lần 2 đạt **100% cache hit** với SSE stream hợp lệ theo đúng format client (`openai`, `claude`, `openai-responses`) và header `x-9router-cache: hit`.
- **SC-004**: Với N request giống hệt đến đồng thời khi cache đang miss (`singleflightEnabled=true`), upstream chỉ nhận **đúng 1 lời gọi** và 100% request đồng thời nhận cùng kết quả hợp lệ.
- **SC-005**: Sau khi xóa L1 RAM (mô phỏng restart tiến trình), request trùng khóa còn trong TTL vẫn đạt **100% cache hit** từ L2 SQLite với header `x-9router-cache-layer: l2`, và `DELETE /api/response-cache` đưa cả L1 lẫn L2 về 0 bản ghi.
- **SC-006**: Mỗi cache hit (L1 hoặc L2) cập nhật chính xác `savedPromptTokens`, `savedCompletionTokens`, `savedCost` trên `/api/response-cache` và `ResponseCacheCard`.
- **SC-007**: Bộ test đơn vị, test translator fixture và kiểm tra ESLint trên toàn bộ file thay đổi đạt 100% pass, không phát sinh regression trong `tests/__baseline__/`.
