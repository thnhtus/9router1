# Research: Complete Model Grouping Wiring

## Decision 1 — Centralize group fallback in one helper, call on every fail path
- **Decision**: `injectGroupFallback(i, modelStr, rotatedModels, trace, log)` được gọi sau mỗi nhánh fail rơi xuống member kế tiếp trong `handleComboChat`:
  1. HTTP error response (nhánh hiện có, giữ nguyên)
  2. request-scoped 4xx (trước `continue`)
  3. timeout (`attemptTimedOut`) (trước `continue`)
  4. exception/transport catch (cuối catch, trước vòng lặp tiếp)
- **Rationale**: một helper duy nhất giữ hành vi nhất quán, tránh lệch logic giữa các nhánh; `rotatedModels` được mutate in-place nên index trace không đổi.
- **Alternatives**: gọi lặp lại `resolveFallback` ở từng nhánh — trùng code, dễ sót lại; wrapper bao toàn bộ loop — khó vì mỗi nhánh có `continue` khác nhau.

## Decision 2 — Group fallback không phụ thuộc trace
- **Decision**: bỏ guard `if (typeof trace?.note !== "function") return null;` trong `injectGroupFallback`; chỉ gọi `trace.note(...)` khi `trace?.note` là function.
- **Rationale**: FR-001 yêu cầu grouping fail-open hoạt động kể cả khi trace không khả dụng; FR-009 chỉ yêu cầu note khi trace hỗ trợ.
- **Alternatives**: giữ guard — nhánh không trace sẽ mất grouping, vi phạm FR-001.

## Decision 3 — Orchestrate auto-planner role filter
- **Decision**: trong `handleOrchestrateChat`, nếu `explicitPlanner` không có:
  1. `planningPool = await filterPoolForRole(workers, "planning")` (fail-open: dùng `workers` nếu rỗng/lỗi)
  2. `autoPlanner = pickPlanner?.(planningPool)` nếu ranker hỗ trợ; nếu null/rỗng → `planningPool[0]`; nếu vẫn không có → `workers[0]` như cũ.
- **Rationale**: giữ chất lượng ranking hiện có trong khi đảm bảo planner thỏa reasoning+context≥128k; fail-open.
- **Alternatives**: thay hẳn `pickPlanner` bằng `planningPool[0]` — bỏ ranking; lọc sau khi chọn planner — không đảm bảo role.

## Decision 4 — Orchestrate worker pool role filter + planner exclusion
- **Decision**:
  1. `workers` gốc = `models` (hành vi hiện tại)
  2. `nonPlanner = workers.filter(m => m !== planner)`; nếu rỗng → `[planner]`
  3. `executePool = await filterPoolForRole(nonPlanner, "execute")`; nếu rỗng/lỗi → `nonPlanner`
  4. `workerPool = executePool`
  5. dùng `workerPool` ở mọi nơi: planner prompt (`buildPlannerPrompt`), `assign`, fan-out, `nextWorker`/failover/retry, `comboFallbackModels`? (fallbackDirect giữ toàn bộ members như hiện tại — an toàn)
- **Rationale**: FR-006 yêu cầu filtered pool dùng xuyên suốt; planner excluded giống plan-execute (FR-006a).
- **Alternatives**: chỉ lọc fan-out — nextWorker/assign vẫn dùng model thiếu tools, phá yêu cầu.

## Decision 5 — Failed planner/fallback path không đổi
- **Decision**: `fallbackDirect` và nhánh `plan.failed` giữ nguyên; chúng gọi `handleComboChat` nên tự hưởng Decision 1–2.
- **Rationale**: tránh thay đổi hành vi ngoài scope; fail-open.

## Decision 6 — Trace cho role filter orchestrate
- **Decision**: sau khi tạo `trace` trong orchestrate, nếu có filter metadata (`role`, `inputCount`, `outputCount`, `excluded`), gọi `trace.note(0, { roleFilter: {...} })` best-effort (chỉ khi attempt 0 tồn tại).
- **Rationale**: `trace.note(i, record)` là API của comboTrace; attempt 0 luôn tồn tại khi fan-out ≥1 subtask.
- **Alternatives**: thay đổi contract trace — ngoài scope.

## Decision 7 — Role là tham số nội bộ tường minh; một đường lọc fail-open dùng chung; bỏ entry chết đọc `body.role`
- **Decision**:
  1. Role của mỗi pha (`planning`/`execute`/`tool-calling`) được truyền tường minh tại call site orchestration; KHÔNG đọc từ field `role` top-level của request body (kể cả giá trị client gửi lên). Field điều khiển nội bộ không được serialize lên upstream; tín hiệu nội bộ dùng kênh không serialize (Symbol như `SMART_SIGNAL`, hoặc options).
  2. `handlePlanExecuteChat` và `handleOrchestrateChat` dùng chung primitive fail-open `filterPoolForRole` (cùng quy tắc: lỗi/rỗng → giữ pool gốc); không tạo tên helper mới trừ khi cần một wrapper trace mỏng.
  3. Entry chết `raceSmartChoice(body, models)` trong `open-sse/services/systemoneRouter.js` (không caller production; đọc `body.role` không được producer gán) được refactor thành nhận role tường minh `(role, models, trace)` + caller thật, hoặc xóa; không để code chết/sai hợp đồng.
- **Rationale**: `body.role` không được gán ở production (role thật nằm trong `messages[].role`), nên đường lọc đó no-op với request thường; đọc field client-controlled vừa rủi ro điều khiển routing vừa có nguy cơ serialize/forward field lạ lên provider (một số upstream trả 400). Plan-execute đã tự gọi `filterPoolForRole`, orchestrate thêm mới, smartAutoPool/systemoneRouter có nhánh role riêng chết — gom về một đường dùng chung + role tường minh theo pha giữ fail-open và single source, khớp FR-011/FR-012.
- **Alternatives**:
  - Tiếp tục đọc/gán `body.role` ở internal sub-request rồi strip ở translator: rủi ro rò rỉ/400, cần dọn ở mọi executor; từ chối.
  - Nối `raceSmartChoice(body,models)` vào combo smart race: sai seam (local `raceSmartChoice(promise,onLate,waitMs)` là timeout racer; smart chat thường không có pha role), vẫn chết; từ chối.
  - Bỏ lọc role cho orchestrate: không đúng scope spec 037/Clarifications (gồm plan-orchestrator) và log worker yếu/lỗi; từ chối.

## Open questions
None. All NEEDS CLARIFICATION resolved in spec (Clarifications 2026-12-21).
