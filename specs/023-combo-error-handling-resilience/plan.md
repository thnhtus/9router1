# Implementation Plan: Combo Error Handling & Failover Resilience

**Branch**: `023-combo-error-handling-resilience` | **Date**: 2026-12-10 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/023-combo-error-handling-resilience/spec.md)

**Input**: Feature specification from `/specs/023-combo-error-handling-resilience/spec.md`

## Summary

Nâng cấp toàn diện cơ chế xử lý lỗi và failover của hệ thống Combo trong `open-sse/services/combo.js` theo 3 giai đoạn:
1. **Phase 1 (P1 - Core & Fusion/Orchestrate Failover)**: Vá các lỗ hổng single-point-of-failure ở `handleFusionChat` (judge fallback) và `handleOrchestrateChat` (planner fallback & synthesis), sửa các edge-case trong `handleComboChat` (lỗi `peekComboResponse` trả 200 rỗng, sleep 5s trước khi chuyển model khác, `requestScoped` làm bẩn `fairnessOrdered`, lệch `lastStatus`/`lastError`).
2. **Phase 2 (P2 - Timeouts & Hedged Requests)**: Thêm `attemptTimeoutMs` (kèm `AbortSignal` truyền xuống `handleSingleModel`) và `hedgeDelayMs` (speculative retry song song giảm tail latency).
3. **Phase 3 (P3 - Mid-stream Recovery & Client Abort Guard)**: Tôn trọng `clientSignal` khi client hủy request và hỗ trợ nối tiếp/báo lỗi sạch nếu stream đứt giữa chừng sau bước peek.

## Technical Context

**Language/Version**: JavaScript (ES Modules, Node.js >= 20 / Next.js 16)  
**Primary Dependencies**: `open-sse/services/combo.js`, `open-sse/services/accountFallback.js`, `open-sse/services/emptyFailover.js`, `open-sse/services/lengthContinuation.js`, `open-sse/services/comboTrace.js`, `src/sse/handlers/chat.js`  
**Storage**: SQLite / KV store qua `combosRepo.js` & `kvStore.js` (không cần thay đổi schema DB; các config mới nằm trong `settings.comboStrategies[name]`)  
**Testing**: Vitest (`npx vitest run tests/unit/combo-*.test.js`)  
**Target Platform**: Node.js / Bun server (9Router proxy & web dashboard)  
**Project Type**: Full-stack Next.js + `open-sse` proxy engine  
**Performance Goals**: Giảm failover latency khi gặp `502`/`503`/`504` từ `<= 5000ms` xuống `< 50ms`; không để request treo vô hạn khi upstream stall.  
**Constraints**: Backward-compatible 100% với các combo hiện có; không thay đổi behavior mặc định gây tốn token ngoài ý muốn (hedging tắt mặc định nếu `hedgeDelayMs === 0`).  
**Scale/Scope**: Tập trung vào `open-sse/services/combo.js`, `src/sse/handlers/chat.js`, `open-sse/services/lengthContinuation.js` (nếu tái sử dụng cho mid-stream) và bộ unit tests `tests/unit/combo-*.test.js`.

## Constitution Check

*GATE: Must pass before implementation.*

- **I. Provider-Agnostic Engine**: Mọi logic failover, timeout, hedging và mid-stream recovery đều nằm ở tầng `open-sse/services/combo.js`, không hardcode logic riêng cho provider cụ thể. → **PASS**
- **II. Format Fidelity Through Translators**: Không tự chế response format sai chuẩn; dùng translator / `unavailableResponse` / `continueOnLength` hiện có. → **PASS**
- **III. Fail-Open, Degrade Gracefully**: Mục tiêu chính của feature là fail-open sang model dự phòng khi judge/planner/peek/stream lỗi, và degrade về lỗi chuẩn khi mọi model đều fail. → **PASS**
- **IV. Config-Driven, Never Hardcoded**: `attemptTimeoutMs`, `hedgeDelayMs`, `midStreamRecovery` đọc từ `comboStrategies[name]` / options với fallback mặc định an toàn. → **PASS**
- **V. Evidence-Verified Change (NON-NEGOTIABLE)**: Mọi thay đổi đều phải có unit test mới trong `tests/unit/` và chạy pass toàn bộ `tests/unit/combo-*.test.js`. → **PASS**

## Project Structure

### Documentation (this feature)

```text
specs/023-combo-error-handling-resilience/
├── spec.md              # Feature specification (US1-US4, FR-001..FR-009)
└── plan.md              # This implementation plan
```

### Source Code (files touched)

```text
open-sse/
├── services/
│   ├── combo.js                 # Core: handleComboChat, handleFusionChat, handleOrchestrateChat
│   └── lengthContinuation.js    # (Phase 3) Reuse/extend cho mid-stream recovery nếu cần
src/
└── sse/
    └── handlers/
        └── chat.js              # Truyền AbortSignal & combo config (attemptTimeoutMs, hedgeDelayMs, midStreamRecovery)
tests/
└── unit/
    ├── combo-error-resilience.test.js   # Unit tests mới cho Phase 1, 2, 3
    └── combo-*.test.js                  # Regression suite hiện có
```

## Phased Implementation Plan

### Phase 1: Core Edge Cases & Fusion/Orchestrate Failover (P1)

1. **Fix `peekComboResponse` catch block (`handleComboChat`)**
   - Vị trí: `open-sse/services/combo.js` (~L993-L1004).
   - Thay đổi: Nếu `i < rotatedModels.length - 1`, không `return new Response("data: [DONE]\n\n")` ngay; ghi nhận `lastError`, `lastStatus = 502`, gọi `markComboMember(..., true, false, dropFails, ERROR_KIND.TRANSIENT, lastError)`, `trace.failed(i, 200, "empty-peek error")`, xóa sticky nếu trùng `activeStickyModel`, và `continue` sang model tiếp theo. Chỉ trả về empty SSE nếu đã là model cuối cùng.

2. **Remove cross-model `setTimeout` on 502/503/504 (`handleComboChat`)**
   - Vị trí: `open-sse/services/combo.js` (~L1215-L1219).
   - Thay đổi: Bỏ `await new Promise(r => setTimeout(r, cooldownMs))` trước khi `continue` sang model khác (vì model tiếp theo là model/provider khác, chờ 5s ở model lỗi chỉ làm chậm TTFT).

3. **Decouple `requestScoped` from fairness penalty (`handleComboChat`)**
   - Vị trí: `open-sse/services/combo.js` (~L1202-L1210).
   - Thay đổi: Với `requestScoped === true`, vẫn `trace.failed(...)` và lưu `requestScopedResult`, nhưng **không** gọi `markComboMember(comboName, modelStr, true, ...)` để không tăng `fail` và không ghi `errSeq` vào `comboFairness`.

4. **Consistent error status & message aggregation (`handleComboChat`)**
   - Vị trí: `open-sse/services/combo.js` (~L964-L970, L1222-L1224, L1264-L1283).
   - Thay đổi: Lưu mảng `attemptErrors = []` (`{ model, status, kind, error }`). Khi tất cả model fail, chọn 1 representative failure nhất quán (ưu tiên non-credential/non-503 hoặc failure đầu tiên có status/message đi cặp với nhau), đảm bảo `status` và `error.message` khớp nhau.

5. **Fusion Judge Failover (`handleFusionChat`)**
   - Vị trí: `open-sse/services/combo.js` (~L1580-L1596).
   - Thay đổi:
     - Khi `answers.length === 0`: Nếu có `requestScopedResult` hoặc `earliestRetryAfter` thu thập từ panel, trả về response tương ứng thay vì `"All fusion panel models failed"` cứng.
     - Khi `answers.length === 1`: Gọi `handleComboChat` với `[answers[0].model, ...panel.filter(m => m !== answers[0].model)]` phòng trường hợp `answers[0].model` vừa trả xong nhưng bị rate limit ở lượt stream tiếp theo.
     - Khi `answers.length >= 2`: Tạo danh sách `judgeCandidates = [judge, ...panel.filter(m => m !== judge)]` và gọi qua `handleComboChat` thay vì `handleSingleModel(judgeBody, judge)`. (Nếu lỗi context overflow 400 ở judge, có thể fallback sang `answers` rút gọn hoặc model có context lớn hơn trong `judgeCandidates`).

6. **Orchestrate Planner & Synthesis Failover (`handleOrchestrateChat`)**
   - Vị trí: `open-sse/services/combo.js` (~L1835-L1842, L1904, L1926).
   - Thay đổi:
     - Tạo helper `fallbackDirect(excludeFailedPlanner)` dùng `handleComboChat` với danh sách `[...(excludeFailedPlanner ? [] : [planner]), ...workers, ...(excludeFailedPlanner ? [planner] : [])]` (loại bỏ trùng lặp).
     - Nếu `askPlanner` fail (`subtasks.length < 2` do lỗi planner) → gọi `fallbackDirect(true)` (ưu tiên các worker trước vì planner vừa lỗi).
     - Nếu `results.length === 0` → gọi `fallbackDirect(false)`.
     - Bước synthesis cuối ([L1926](file:///Users/thanhtu1/persona/9router1/open-sse/services/combo.js#L1926)) → gọi qua `handleComboChat` với `[planner, ...workers]` thay vì `handleSingleModel(..., planner)`.

---

### Phase 2: Per-Attempt Timeout & Hedged Requests (P2)

1. **Client `AbortSignal` propagation**
   - Truyền `signal` (từ `request.signal` ở `src/sse/handlers/chat.js`) vào `handleComboChat`.
   - Trước mỗi vòng lặp và trong `catch`, kiểm tra `if (signal?.aborted)` → thoát ngay, không đánh dấu health fail, không thử model tiếp theo.

2. **Per-Attempt Timeout (`attemptTimeoutMs`)**
   - Thêm tham số `attemptTimeoutMs = 0` (hoặc default an toàn từ `comboStrategies[name].attemptTimeoutMs`, ví dụ `45000` cho initial response/TTFT).
   - Tạo `attemptController = new AbortController()` (link với `signal` của client), truyền `attemptController.signal` vào `handleSingleModel(body, modelStr, attemptController.signal)`.
   - Đặt timer cho tới khi `handleSingleModel` + `peekComboResponse` hoàn tất; nếu quá hạn → `attemptController.abort(new Error("ATTEMPT_TIMEOUT"))`, đánh dấu `504` (`ERROR_KIND.TRANSIENT`), chuyển ngay model kế tiếp.

3. **Hedged / Speculative Requests (`hedgeDelayMs`)**
   - Thêm tham số `hedgeDelayMs = 0` (mặc định tắt `0`, bật khi cấu hình > 0, ví dụ `3000`–`5000ms`).
   - Khi `hedgeDelayMs > 0` và còn `i + 1 < rotatedModels.length`:
     - Chạy attempt `i` kèm timer `hedgeDelayMs`.
     - Nếu attempt `i` chưa trả về `content` (hoặc chưa fail) trước `hedgeDelayMs`, khởi chạy song song attempt `i + 1` với `AbortController` riêng.
     - Bên nào có kết quả hợp lệ (`peeked.outcome === "content"` hoặc non-SSE `ok`) trước sẽ thắng và `abort()` nhánh còn lại ngay lập tức.
     - Đảm bảo `maxConcurrency` semaphore release đúng cho nhánh bị abort.

---

### Phase 3: Mid-Stream Failure Recovery (P3)

1. **Stream Wrapper sau `peekComboResponse`**
   - Khi `midStreamRecovery = true` (opt-in qua `comboStrategies[name].midStreamRecovery`) và response là SSE text (không chứa `tool_calls`):
     - Theo dõi stream sau khi đã commit HTTP 200: tích lũy phần text đã gửi và phát hiện `finish_reason` hợp lệ hoặc `[DONE]`.
     - Nếu stream bị lỗi/đứt trước khi hoàn tất tự nhiên (và client chưa abort), tạo request continuation (tái sử dụng pattern từ `lengthContinuation.js`) gửi sang các model còn lại (`rotatedModels.slice(i + 1)`) để stream nối phần còn thiếu cho client.
     - Nếu không phục hồi được, đóng stream sạch sẽ (phát SSE error/done đúng chuẩn) và ghi nhận `markComboMember` thất bại cho model bị đứt.

## Verification Plan

1. **Unit Tests mới (`tests/unit/combo-error-resilience.test.js`)**:
   - Mock `handleSingleModel` để kiểm thử từng scenario:
     - `peekComboResponse` throw → failover sang model 2.
     - `503` ở model 1 → chuyển ngay model 2 không sleep 5s (kiểm tra elapsed time < 100ms).
     - `400 requestScoped` ở model 1 → `getComboFairness` không tăng `fail` / `errSeq`.
     - `handleFusionChat` judge 503 → failover sang model thứ 2 trong panel.
     - `handleOrchestrateChat` planner fail & synthesis fail → failover sang worker.
     - `attemptTimeoutMs` kích hoạt khi model 1 treo → abort & failover sang model 2.
     - `hedgeDelayMs` kích hoạt khi model 1 chậm → model 2 thắng và abort model 1.
     - `clientSignal.aborted` → dừng ngay, không failover, không phạt health.
2. **Regression Tests**:
   - Chạy `npx vitest run tests/unit/combo-*.test.js` đảm bảo toàn bộ test combo hiện có đều pass.
